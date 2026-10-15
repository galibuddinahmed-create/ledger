//+------------------------------------------------------------------+
//| TradeJournalBridge.mq5                                           |
//| Ledger trade journal bridge. Watches every position on this      |
//| account and writes each event as a small JSON file into MT5's    |
//| shared Common Files folder, where the Ledger app picks it up.    |
//|                                                                  |
//| It never places, modifies or closes trades.                      |
//| Attach it to ONE chart per terminal (any symbol, any timeframe). |
//+------------------------------------------------------------------+
#property copyright   "Ledger"
#property version     "1.00"
#property description "Ledger trade journal bridge. Sends every trade on this account to the Ledger app."
#property description "Read-only: it never opens, changes or closes trades. Attach to one chart per terminal."

input int InpTimerMs = 250;   // Tracking interval in milliseconds

#define EA_VERSION   "1.1"
#define ROOT         "TradeJournal\\"
#define MAX_TICKS    200000
#define CHUNK_MS     21600000   // read at most 6 hours of ticks per pass (long higher-timeframe trades)

//--- an open position being tracked
struct TPos
  {
   long     id;           // POSITION_IDENTIFIER
   string   symbol;
   int      dir;          // +1 long, -1 short
   double   entry;        // average entry price
   double   volume;
   double   slInit, tpInit;
   double   sl, tp;       // current
   double   mae, mfe;     // worst / best exit-side price seen
   long     lastTickMsc;  // last processed tick (server ms)
   long     openMsc;      // open time (server ms)
   double   riskMoney;
   double   balance;
   int      outDeals;     // partial closes already reported
   double   requested;
   long     missingSince; // GetTickCount when the position disappeared but history was not ready
  };

//--- after a manual exit: keep watching until the original stop or target would have been hit
struct TWatch
  {
   long     id;
   string   symbol;
   int      dir;
   double   entry, sl, tp;
   long     fromMsc, untilMsc;
   double   lastPrice;
   long     lastMsc;
  };

TPos     g_pos[];
TWatch   g_watch[];
long     g_login = 0;
string   g_server = "";
string   g_terminalId = "";
string   g_stateFile = "";
int      g_seq = 0;
double   g_heldLimitHours = 168.0;   // 7 days; set from the app
bool     g_dirty = false;
uint     g_lastSave = 0, g_lastHeartbeat = 0, g_lastConfig = 0, g_lastWatch = 0;
bool     g_owner = false;

//--- requested prices captured from trade requests / new orders (order ticket -> price)
ulong    g_reqOrder[];
double   g_reqPrice[];

//+------------------------------------------------------------------+
//| helpers                                                          |
//+------------------------------------------------------------------+
string JS(string s)
  {
   StringReplace(s, "\\", "\\\\");
   StringReplace(s, "\"", "\\\"");
   StringReplace(s, "\r", " ");
   StringReplace(s, "\n", " ");
   StringReplace(s, "\t", " ");
   return "\"" + s + "\"";
  }
string JD(double v, int digits)
  {
   if(!MathIsValidNumber(v)) return "null";
   return DoubleToString(v, digits);
  }
string JDZ(double v, int digits) { return (v == 0.0 ? "null" : JD(v, digits)); }
string JL(long v) { return IntegerToString(v); }

int ServerOffsetSec()
  {
   long d = (long)TimeTradeServer() - (long)TimeGMT();
   return (int)(MathRound(d / 900.0) * 900);   // nearest 15 minutes
  }
long ToUtcMs(long serverMsc) { return serverMsc - (long)ServerOffsetSec() * 1000; }
long NowUtcMs() { return (long)TimeGMT() * 1000; }

string Sanitize(string s)
  {
   string out = "";
   for(int i = 0; i < StringLen(s); i++)
     {
      ushort c = StringGetCharacter(s, i);
      if((c >= '0' && c <= '9') || (c >= 'A' && c <= 'Z') || (c >= 'a' && c <= 'z')) out += ShortToString(c);
      else out += "_";
     }
   return out;
  }

string TfName(ENUM_TIMEFRAMES tf)
  {
   string s = EnumToString(tf);
   StringReplace(s, "PERIOD_", "");
   return s;
  }

int TfMinutes(ENUM_TIMEFRAMES tf) { return PeriodSeconds(tf) / 60; }

string AccountJson()
  {
   string mode = "real";
   long tm = AccountInfoInteger(ACCOUNT_TRADE_MODE);
   if(tm == ACCOUNT_TRADE_MODE_DEMO) mode = "demo";
   else if(tm == ACCOUNT_TRADE_MODE_CONTEST) mode = "contest";
   return "{\"login\":" + JS(JL(g_login)) +
          ",\"server\":" + JS(g_server) +
          ",\"company\":" + JS(AccountInfoString(ACCOUNT_COMPANY)) +
          ",\"currency\":" + JS(AccountInfoString(ACCOUNT_CURRENCY)) +
          ",\"balance\":" + JD(AccountInfoDouble(ACCOUNT_BALANCE), 2) +
          ",\"equity\":" + JD(AccountInfoDouble(ACCOUNT_EQUITY), 2) +
          ",\"leverage\":" + JL(AccountInfoInteger(ACCOUNT_LEVERAGE)) +
          ",\"trade_mode\":" + JS(mode) +
          ",\"tz_offset_min\":" + IntegerToString(ServerOffsetSec() / 60) + "}";
  }

bool WriteFileAtomic(string folder, string name, string text)
  {
   string tmp = ROOT + folder + "\\" + name + ".tmp";
   string dst = ROOT + folder + "\\" + name;
   int h = FileOpen(tmp, FILE_WRITE | FILE_TXT | FILE_ANSI | FILE_COMMON, 0, CP_UTF8);
   if(h == INVALID_HANDLE) { PrintFormat("Ledger bridge: cannot write %s (error %d)", tmp, GetLastError()); return false; }
   FileWriteString(h, text);
   FileClose(h);
   if(!FileMove(tmp, FILE_COMMON, dst, FILE_COMMON | FILE_REWRITE))
     {
      PrintFormat("Ledger bridge: cannot move %s (error %d)", tmp, GetLastError());
      return false;
     }
   return true;
  }

void SendEvent(string type, string positionJson)
  {
   g_seq = (g_seq + 1) % 1000000;
   long now = NowUtcMs();
   string name = StringFormat("%I64d_%06d_%I64d.json", now, g_seq, g_login);
   string json = "{\"v\":1,\"type\":" + JS(type) + ",\"ea\":" + JS(EA_VERSION) + ",\"sent\":" + JL(now) +
                 ",\"terminal\":" + JS(g_terminalId) + ",\"account\":" + AccountJson() + ",\"position\":" + positionJson + "}";
   WriteFileAtomic("inbox", name, json);
  }

//--- symbol metadata shared by open/close events
string SymbolJson(string sym)
  {
   int digits = (int)SymbolInfoInteger(sym, SYMBOL_DIGITS);
   return "\"symbol\":" + JS(sym) +
          ",\"path\":" + JS(SymbolInfoString(sym, SYMBOL_PATH)) +
          ",\"digits\":" + IntegerToString(digits) +
          ",\"point\":" + JD(SymbolInfoDouble(sym, SYMBOL_POINT), 10) +
          ",\"tick_size\":" + JD(SymbolInfoDouble(sym, SYMBOL_TRADE_TICK_SIZE), 10) +
          ",\"tick_value\":" + JD(SymbolInfoDouble(sym, SYMBOL_TRADE_TICK_VALUE_LOSS), 8);
  }

//--- open charts of this symbol (M5 to monthly are the trader's entry timeframes; the lowest open one is the guess)
string ChartTimeframesJson(string sym, string &best)
  {
   string arr = "";
   int bestMin = 1000000;
   best = "";
   long id = ChartFirst();
   int guard = 0;
   while(id >= 0 && guard < 200)
     {
      if(ChartSymbol(id) == sym)
        {
         ENUM_TIMEFRAMES tf = ChartPeriod(id);
         string name = TfName(tf);
         if(StringFind(arr, "\"" + name + "\"") < 0) arr += (arr == "" ? "" : ",") + JS(name);
         int m = TfMinutes(tf);
         if(m >= 5 && m <= 43200 && m < bestMin) { bestMin = m; best = name; }
        }
      id = ChartNext(id);
      guard++;
     }
   return "[" + arr + "]";
  }

double RiskMoney(string sym, int dir, double volume, double entry, double sl)
  {
   if(sl <= 0 || entry <= 0 || volume <= 0) return 0;
   double profit = 0;
   if(!OrderCalcProfit(dir > 0 ? ORDER_TYPE_BUY : ORDER_TYPE_SELL, sym, volume, entry, sl, profit)) return 0;
   return MathAbs(profit);
  }

int FindPos(long id)   { for(int i = 0; i < ArraySize(g_pos); i++) if(g_pos[i].id == id) return i; return -1; }
int FindWatch(long id) { for(int i = 0; i < ArraySize(g_watch); i++) if(g_watch[i].id == id) return i; return -1; }

void RemovePos(int i)
  {
   int n = ArraySize(g_pos);
   for(int k = i; k < n - 1; k++) g_pos[k] = g_pos[k + 1];
   ArrayResize(g_pos, n - 1);
   g_dirty = true;
  }
void RemoveWatch(int i)
  {
   int n = ArraySize(g_watch);
   for(int k = i; k < n - 1; k++) g_watch[k] = g_watch[k + 1];
   ArrayResize(g_watch, n - 1);
   g_dirty = true;
  }

void RememberRequest(ulong order, double price)
  {
   if(order == 0 || price <= 0) return;
   int n = ArraySize(g_reqOrder);
   for(int i = 0; i < n; i++) if(g_reqOrder[i] == order) { g_reqPrice[i] = price; return; }
   if(n >= 200) { ArrayRemove(g_reqOrder, 0, 1); ArrayRemove(g_reqPrice, 0, 1); n--; }
   ArrayResize(g_reqOrder, n + 1); ArrayResize(g_reqPrice, n + 1);
   g_reqOrder[n] = order; g_reqPrice[n] = price;
  }
double RequestedFor(ulong order)
  {
   for(int i = 0; i < ArraySize(g_reqOrder); i++) if(g_reqOrder[i] == order) return g_reqPrice[i];
   return 0;
  }

//+------------------------------------------------------------------+
//| state persistence (survives terminal restarts)                   |
//+------------------------------------------------------------------+
void SaveState()
  {
   int h = FileOpen(g_stateFile, FILE_WRITE | FILE_TXT | FILE_ANSI | FILE_COMMON, 0, CP_UTF8);
   if(h == INVALID_HANDLE) return;
   FileWriteString(h, "V|1|" + JL(g_seq) + "\n");
   for(int i = 0; i < ArraySize(g_pos); i++)
     {
      TPos p = g_pos[i];
      FileWriteString(h, StringFormat("P|%I64d|%s|%d|%.10g|%.10g|%.10g|%.10g|%.10g|%.10g|%.10g|%.10g|%I64d|%I64d|%.10g|%.10g|%d|%.10g\n",
                      p.id, p.symbol, p.dir, p.entry, p.volume, p.slInit, p.tpInit, p.sl, p.tp, p.mae, p.mfe,
                      p.lastTickMsc, p.openMsc, p.riskMoney, p.balance, p.outDeals, p.requested));
     }
   for(int i = 0; i < ArraySize(g_watch); i++)
     {
      TWatch w = g_watch[i];
      FileWriteString(h, StringFormat("W|%I64d|%s|%d|%.10g|%.10g|%.10g|%I64d|%I64d|%.10g|%I64d\n",
                      w.id, w.symbol, w.dir, w.entry, w.sl, w.tp, w.fromMsc, w.untilMsc, w.lastPrice, w.lastMsc));
     }
   FileClose(h);
   g_dirty = false;
   g_lastSave = GetTickCount();
  }

void LoadState()
  {
   ArrayResize(g_pos, 0);
   ArrayResize(g_watch, 0);
   if(!FileIsExist(g_stateFile, FILE_COMMON)) return;
   int h = FileOpen(g_stateFile, FILE_READ | FILE_TXT | FILE_ANSI | FILE_COMMON, 0, CP_UTF8);
   if(h == INVALID_HANDLE) return;
   while(!FileIsEnding(h))
     {
      string line = FileReadString(h);
      string f[];
      int n = StringSplit(line, '|', f);
      if(n < 2) continue;
      if(f[0] == "V" && n >= 3) g_seq = (int)StringToInteger(f[2]);
      else if(f[0] == "P" && n >= 18)
        {
         TPos p;
         p.id = StringToInteger(f[1]); p.symbol = f[2]; p.dir = (int)StringToInteger(f[3]);
         p.entry = StringToDouble(f[4]); p.volume = StringToDouble(f[5]);
         p.slInit = StringToDouble(f[6]); p.tpInit = StringToDouble(f[7]);
         p.sl = StringToDouble(f[8]); p.tp = StringToDouble(f[9]);
         p.mae = StringToDouble(f[10]); p.mfe = StringToDouble(f[11]);
         p.lastTickMsc = StringToInteger(f[12]); p.openMsc = StringToInteger(f[13]);
         p.riskMoney = StringToDouble(f[14]); p.balance = StringToDouble(f[15]);
         p.outDeals = (int)StringToInteger(f[16]); p.requested = StringToDouble(f[17]);
         p.missingSince = 0;
         int k = ArraySize(g_pos); ArrayResize(g_pos, k + 1); g_pos[k] = p;
        }
      else if(f[0] == "W" && n >= 11)
        {
         TWatch w;
         w.id = StringToInteger(f[1]); w.symbol = f[2]; w.dir = (int)StringToInteger(f[3]);
         w.entry = StringToDouble(f[4]); w.sl = StringToDouble(f[5]); w.tp = StringToDouble(f[6]);
         w.fromMsc = StringToInteger(f[7]); w.untilMsc = StringToInteger(f[8]);
         w.lastPrice = StringToDouble(f[9]); w.lastMsc = StringToInteger(f[10]);
         int k = ArraySize(g_watch); ArrayResize(g_watch, k + 1); g_watch[k] = w;
        }
     }
   FileClose(h);
  }

//+------------------------------------------------------------------+
//| config written by the app                                        |
//+------------------------------------------------------------------+
void ReadConfig()
  {
   g_lastConfig = GetTickCount();
   string file = ROOT + "config.json";
   if(!FileIsExist(file, FILE_COMMON)) return;
   int h = FileOpen(file, FILE_READ | FILE_TXT | FILE_ANSI | FILE_COMMON, 0, CP_UTF8);
   if(h == INVALID_HANDLE) return;
   string text = "";
   while(!FileIsEnding(h)) text += FileReadString(h);
   FileClose(h);
   int k = StringFind(text, "\"heldLimitHours\":");
   if(k >= 0)
     {
      double v = StringToDouble(StringSubstr(text, k + 17, 12));
      if(v > 0 && v <= 24 * 90) g_heldLimitHours = v;
     }
  }

//+------------------------------------------------------------------+
//| MAE / MFE: scan every tick since the last check                  |
//+------------------------------------------------------------------+
// untilMsc (server time): a closed position passes its close time, so prices after the exit never count and the
// live-quote fallback is skipped. 0 = an open position, scanned up to now.
void UpdateExtremes(TPos &p, long untilMsc = 0)
  {
   MqlTick ticks[];
   long nowSrv = (long)TimeTradeServer() * 1000;
   long limit = (untilMsc > 0 ? untilMsc : nowSrv + 60000);
   long from = (p.lastTickMsc > 0 ? p.lastTickMsc + 1 : p.openMsc);
   if(from > limit) return;
   long to = (from + CHUNK_MS < limit ? from + CHUNK_MS : limit);   // catch up in chunks
   int n = CopyTicksRange(p.symbol, ticks, COPY_TICKS_INFO, (ulong)from, (ulong)to);
   if(n > MAX_TICKS) n = MAX_TICKS;
   // a gap with no ticks (weekend, holiday) is skipped; a sync error (-1) is retried next pass
   if(n == 0 && to < nowSrv) { p.lastTickMsc = to; g_dirty = true; }
   for(int i = 0; i < n; i++)
     {
      double px = (p.dir > 0 ? ticks[i].bid : ticks[i].ask);
      if(px <= 0) continue;
      if(p.mae <= 0 || (p.dir > 0 ? px < p.mae : px > p.mae)) { p.mae = px; g_dirty = true; }
      if(p.mfe <= 0 || (p.dir > 0 ? px > p.mfe : px < p.mfe)) { p.mfe = px; g_dirty = true; }
      p.lastTickMsc = ticks[i].time_msc;
     }
   if(untilMsc > 0) return;
   // the current quote as a fallback while tick history is still syncing
   MqlTick t;
   if(n <= 0 && SymbolInfoTick(p.symbol, t))
     {
      double px = (p.dir > 0 ? t.bid : t.ask);
      if(px > 0)
        {
         if(p.mae <= 0 || (p.dir > 0 ? px < p.mae : px > p.mae)) { p.mae = px; g_dirty = true; }
         if(p.mfe <= 0 || (p.dir > 0 ? px > p.mfe : px < p.mfe)) { p.mfe = px; g_dirty = true; }
        }
     }
  }

// A closed position's MAE / MFE up to its close time, in as many chunks as needed (the bridge may have been off
// for days). Stops early if tick history is not available yet.
void CatchUpTo(TPos &p, long closeMsc)
  {
   for(int guard = 0; guard < 1000 && p.lastTickMsc < closeMsc; guard++)
     {
      long before = p.lastTickMsc;
      UpdateExtremes(p, closeMsc);
      if(p.lastTickMsc == before) break;
     }
  }

// Server time (msc) of the last closing deal of a position, or 0 while its history is not complete.
long CloseTimeMsc(long id)
  {
   if(!HistorySelectByPosition(id)) return 0;
   double vin = 0, vout = 0;
   long last = 0;
   for(int i = HistoryDealsTotal() - 1; i >= 0; i--)
     {
      ulong t = HistoryDealGetTicket(i);
      long e = HistoryDealGetInteger(t, DEAL_ENTRY);
      double v = HistoryDealGetDouble(t, DEAL_VOLUME);
      if(e == DEAL_ENTRY_IN) vin += v;
      else if(e == DEAL_ENTRY_OUT || e == DEAL_ENTRY_OUT_BY || e == DEAL_ENTRY_INOUT)
        {
         vout += v;
         long tm = HistoryDealGetInteger(t, DEAL_TIME_MSC);
         if(tm > last) last = tm;
        }
     }
   return (vin > 0 && vout >= vin - 1e-8 ? last : 0);
  }

bool IsOpen(long id)
  {
   for(int i = PositionsTotal() - 1; i >= 0; i--)
      if(PositionGetTicket(i) != 0 && PositionGetInteger(POSITION_IDENTIFIER) == id) return true;
   return false;
  }

//+------------------------------------------------------------------+
//| events                                                           |
//+------------------------------------------------------------------+
string PositionCoreJson(TPos &p)
  {
   int d = (int)SymbolInfoInteger(p.symbol, SYMBOL_DIGITS);
   return "\"id\":" + JS(JL(p.id)) + "," + SymbolJson(p.symbol) +
          ",\"direction\":" + JS(p.dir > 0 ? "long" : "short") +
          ",\"volume\":" + JD(p.volume, 2) +
          ",\"open_time\":" + JL(ToUtcMs(p.openMsc)) +
          ",\"entry_price\":" + JD(p.entry, d) +
          ",\"requested_price\":" + JDZ(p.requested, d) +
          ",\"sl_initial\":" + JDZ(p.slInit, d) +
          ",\"tp_initial\":" + JDZ(p.tpInit, d) +
          ",\"sl\":" + JD(p.sl, d) + ",\"tp\":" + JD(p.tp, d) +
          ",\"risk_money\":" + JDZ(p.riskMoney, 2) +
          ",\"balance\":" + JD(p.balance, 2) +
          ",\"mae_price\":" + JDZ(p.mae, d) +
          ",\"mfe_price\":" + JDZ(p.mfe, d);
  }

void SendOpen(TPos &p, string comment, long magic)
  {
   string best;
   string tfs = ChartTimeframesJson(p.symbol, best);
   string json = "{" + PositionCoreJson(p) +
                 ",\"spread_points\":" + IntegerToString((int)SymbolInfoInteger(p.symbol, SYMBOL_SPREAD)) +
                 ",\"timeframe\":" + (best == "" ? "null" : JS(best)) +
                 ",\"chart_timeframes\":" + tfs +
                 ",\"comment\":" + JS(comment) + ",\"magic\":" + JL(magic) + "}";
   SendEvent("open", json);
  }

void SendUpdate(TPos &p, long timeMsc)
  {
   string json = "{" + PositionCoreJson(p) + ",\"time\":" + JL(ToUtcMs(timeMsc)) + "}";
   SendEvent("update", json);
  }

string DealReason(long r)
  {
   switch((int)r)
     {
      case DEAL_REASON_SL:     return "sl";
      case DEAL_REASON_TP:     return "tp";
      case DEAL_REASON_SO:     return "so";
      case DEAL_REASON_EXPERT: return "expert";
      case DEAL_REASON_MOBILE: return "mobile";
      case DEAL_REASON_WEB:    return "web";
      case DEAL_REASON_CLIENT: return "client";
     }
   return "other";
  }
string DealEntry(long e)
  {
   if(e == DEAL_ENTRY_IN) return "in";
   if(e == DEAL_ENTRY_OUT) return "out";
   if(e == DEAL_ENTRY_INOUT) return "inout";
   if(e == DEAL_ENTRY_OUT_BY) return "out_by";
   return "other";
  }

string DealJson(ulong t, int digits)
  {
   return "{\"ticket\":" + JS(JL((long)t)) +
          ",\"time\":" + JL(ToUtcMs(HistoryDealGetInteger(t, DEAL_TIME_MSC))) +
          ",\"entry\":" + JS(DealEntry(HistoryDealGetInteger(t, DEAL_ENTRY))) +
          ",\"volume\":" + JD(HistoryDealGetDouble(t, DEAL_VOLUME), 2) +
          ",\"price\":" + JD(HistoryDealGetDouble(t, DEAL_PRICE), digits) +
          ",\"profit\":" + JD(HistoryDealGetDouble(t, DEAL_PROFIT), 2) +
          ",\"commission\":" + JD(HistoryDealGetDouble(t, DEAL_COMMISSION), 2) +
          ",\"swap\":" + JD(HistoryDealGetDouble(t, DEAL_SWAP), 2) +
          ",\"fee\":" + JD(HistoryDealGetDouble(t, DEAL_FEE), 2) +
          ",\"reason\":" + JS(DealReason(HistoryDealGetInteger(t, DEAL_REASON))) + "}";
  }

// Report partial closes not yet sent. Returns the number of OUT deals in history.
int ReportPartials(TPos &p)
  {
   if(!HistorySelectByPosition(p.id)) return p.outDeals;
   int digits = (int)SymbolInfoInteger(p.symbol, SYMBOL_DIGITS);
   int outs = 0;
   int total = HistoryDealsTotal();
   for(int i = 0; i < total; i++)
     {
      ulong t = HistoryDealGetTicket(i);
      long e = HistoryDealGetInteger(t, DEAL_ENTRY);
      if(e != DEAL_ENTRY_OUT && e != DEAL_ENTRY_OUT_BY) continue;
      outs++;
      if(outs > p.outDeals)
         SendEvent("deal", "{\"id\":" + JS(JL(p.id)) + "," + SymbolJson(p.symbol) +
                   ",\"direction\":" + JS(p.dir > 0 ? "long" : "short") + ",\"deal\":" + DealJson(t, digits) + "}");
     }
   return outs;
  }

// Builds the close event from the full deal history of the position. Returns false if history is not complete yet.
bool TrySendClose(TPos &p)
  {
   if(!HistorySelectByPosition(p.id)) return false;
   int total = HistoryDealsTotal();
   if(total == 0) return false;
   int digits = (int)SymbolInfoInteger(p.symbol, SYMBOL_DIGITS);
   double vin = 0, vout = 0, pin = 0, pout = 0, gross = 0, comm = 0, swap = 0, fee = 0;
   long firstIn = 0, lastOut = 0, lastReason = -1;
   string deals = "";
   for(int i = 0; i < total; i++)
     {
      ulong t = HistoryDealGetTicket(i);
      long e = HistoryDealGetInteger(t, DEAL_ENTRY);
      double v = HistoryDealGetDouble(t, DEAL_VOLUME), px = HistoryDealGetDouble(t, DEAL_PRICE);
      long tm = HistoryDealGetInteger(t, DEAL_TIME_MSC);
      gross += HistoryDealGetDouble(t, DEAL_PROFIT);
      comm  += HistoryDealGetDouble(t, DEAL_COMMISSION);
      swap  += HistoryDealGetDouble(t, DEAL_SWAP);
      fee   += HistoryDealGetDouble(t, DEAL_FEE);
      if(e == DEAL_ENTRY_IN) { vin += v; pin += v * px; if(firstIn == 0 || tm < firstIn) firstIn = tm; }
      else if(e == DEAL_ENTRY_OUT || e == DEAL_ENTRY_OUT_BY || e == DEAL_ENTRY_INOUT)
        {
         vout += v; pout += v * px;
         if(tm >= lastOut) { lastOut = tm; lastReason = HistoryDealGetInteger(t, DEAL_REASON); }
        }
      deals += (deals == "" ? "" : ",") + DealJson(t, digits);
     }
   if(vin <= 0 || vout < vin - 1e-8) return false;   // not fully closed in history yet
   double exitPx = pout / vout;
   string reason = DealReason(lastReason);
   bool manual = (reason == "client" || reason == "mobile" || reason == "web" || reason == "expert");
   bool watch = manual && p.slInit > 0;
   string json = "{" + PositionCoreJson(p) +
                 ",\"volume_total\":" + JD(vin, 2) +
                 ",\"close_time\":" + JL(ToUtcMs(lastOut)) +
                 ",\"exit_price\":" + JD(exitPx, digits) +
                 ",\"gross_profit\":" + JD(gross, 2) +
                 ",\"commission\":" + JD(comm, 2) +
                 ",\"swap\":" + JD(swap, 2) +
                 ",\"fee\":" + JD(fee, 2) +
                 ",\"exit_reason\":" + JS(reason) +
                 ",\"held_tracking\":" + (watch ? "true" : "false") +
                 ",\"deals\":[" + deals + "]}";
   SendEvent("close", json);
   if(watch)
     {
      TWatch w;
      w.id = p.id; w.symbol = p.symbol; w.dir = p.dir; w.entry = p.entry; w.sl = p.slInit; w.tp = p.tpInit;
      w.fromMsc = lastOut + 1;
      w.untilMsc = lastOut + (long)(g_heldLimitHours * 3600000.0);
      w.lastPrice = exitPx; w.lastMsc = lastOut;
      int k = ArraySize(g_watch); ArrayResize(g_watch, k + 1); g_watch[k] = w;
     }
   g_dirty = true;
   return true;
  }

//+------------------------------------------------------------------+
//| reconcile tracked positions with the terminal                    |
//+------------------------------------------------------------------+
void StartTracking(ulong ticket, bool announce)
  {
   if(!PositionSelectByTicket(ticket)) return;
   TPos p;
   p.id = PositionGetInteger(POSITION_IDENTIFIER);
   p.symbol = PositionGetString(POSITION_SYMBOL);
   p.dir = (PositionGetInteger(POSITION_TYPE) == POSITION_TYPE_BUY ? 1 : -1);
   p.entry = PositionGetDouble(POSITION_PRICE_OPEN);
   p.volume = PositionGetDouble(POSITION_VOLUME);
   p.sl = PositionGetDouble(POSITION_SL);
   p.tp = PositionGetDouble(POSITION_TP);
   p.openMsc = PositionGetInteger(POSITION_TIME_MSC);
   p.slInit = p.sl; p.tpInit = p.tp;
   p.mae = 0; p.mfe = 0; p.lastTickMsc = 0; p.outDeals = 0; p.missingSince = 0;
   p.balance = AccountInfoDouble(ACCOUNT_BALANCE);
   p.requested = 0;
   string comment = PositionGetString(POSITION_COMMENT);
   long magic = PositionGetInteger(POSITION_MAGIC);
   // requested price: pending order price, else the captured request/quote for the opening order
   ulong order = (ulong)p.id;      // the position ID is the ticket of the order that opened it
   if(HistoryOrderSelect(order))
     {
      long ot = HistoryOrderGetInteger(order, ORDER_TYPE);
      if(ot != ORDER_TYPE_BUY && ot != ORDER_TYPE_SELL) p.requested = HistoryOrderGetDouble(order, ORDER_PRICE_OPEN);
      if(p.slInit <= 0) p.slInit = HistoryOrderGetDouble(order, ORDER_SL);
      if(p.tpInit <= 0) p.tpInit = HistoryOrderGetDouble(order, ORDER_TP);
     }
   if(p.requested <= 0) p.requested = RequestedFor(order);
   p.riskMoney = RiskMoney(p.symbol, p.dir, p.volume, p.entry, p.slInit);
   SymbolSelect(p.symbol, true);
   UpdateExtremes(p);
   int k = ArraySize(g_pos); ArrayResize(g_pos, k + 1); g_pos[k] = p;
   g_dirty = true;
   if(announce) SendOpen(g_pos[k], comment, magic);
  }

void Reconcile()
  {
   // 1) every open position is tracked
   int total = PositionsTotal();
   long openIds[];
   ArrayResize(openIds, total);
   for(int i = 0; i < total; i++)
     {
      ulong ticket = PositionGetTicket(i);
      if(ticket == 0) { openIds[i] = -1; continue; }
      long id = PositionGetInteger(POSITION_IDENTIFIER);
      openIds[i] = id;
      int k = FindPos(id);
      if(k < 0) { StartTracking(ticket, true); continue; }
      // 2) stop/target changes, scaling in and partial closes
      double sl = PositionGetDouble(POSITION_SL), tp = PositionGetDouble(POSITION_TP);
      double vol = PositionGetDouble(POSITION_VOLUME), entry = PositionGetDouble(POSITION_PRICE_OPEN);
      bool changed = false;
      if(MathAbs(sl - g_pos[k].sl) > 1e-10 || MathAbs(tp - g_pos[k].tp) > 1e-10)
        {
         g_pos[k].sl = sl; g_pos[k].tp = tp; changed = true;
         if(g_pos[k].slInit <= 0 && sl > 0)
           {
            g_pos[k].slInit = sl;
            g_pos[k].riskMoney = RiskMoney(g_pos[k].symbol, g_pos[k].dir, g_pos[k].volume, g_pos[k].entry, sl);
           }
         if(g_pos[k].tpInit <= 0 && tp > 0) g_pos[k].tpInit = tp;
        }
      if(vol > g_pos[k].volume + 1e-8) { g_pos[k].volume = vol; g_pos[k].entry = entry; changed = true; }
      else if(vol < g_pos[k].volume - 1e-8)
        {
         g_pos[k].volume = vol;
         g_pos[k].outDeals = ReportPartials(g_pos[k]);
         changed = true;
        }
      if(changed) { SendUpdate(g_pos[k], (long)TimeTradeServer() * 1000); g_dirty = true; }
     }
   // 3) tracked positions that are gone have closed
   for(int k = ArraySize(g_pos) - 1; k >= 0; k--)
     {
      bool open = false;
      for(int i = 0; i < total; i++) if(openIds[i] == g_pos[k].id) { open = true; break; }
      if(open) { g_pos[k].missingSince = 0; continue; }
      long closeMsc = CloseTimeMsc(g_pos[k].id);
      if(closeMsc > 0) CatchUpTo(g_pos[k], closeMsc);
      if(TrySendClose(g_pos[k])) { RemovePos(k); continue; }
      if(g_pos[k].missingSince == 0) g_pos[k].missingSince = (long)GetTickCount();
      else if((long)GetTickCount() - g_pos[k].missingSince > 120000)
        {
         PrintFormat("Ledger bridge: position %I64d left the terminal without a full close in history; it will not be reported.", g_pos[k].id);
         RemovePos(k);
        }
     }
  }

//+------------------------------------------------------------------+
//| held-to-plan after manual exits                                  |
//+------------------------------------------------------------------+
void ProcessWatches()
  {
   g_lastWatch = GetTickCount();
   long nowSrv = (long)TimeTradeServer() * 1000;
   for(int i = ArraySize(g_watch) - 1; i >= 0; i--)
     {
      TWatch w = g_watch[i];
      MqlTick ticks[];
      long to = (nowSrv + 60000 < w.untilMsc ? nowSrv + 60000 : w.untilMsc);
      if(w.fromMsc + CHUNK_MS < to) to = w.fromMsc + CHUNK_MS;                     // catch up in chunks
      int n = (w.fromMsc <= to ? CopyTicksRange(w.symbol, ticks, COPY_TICKS_INFO, (ulong)w.fromMsc, (ulong)to) : 0);
      string status = "";
      double price = 0;
      long when = 0;
      for(int k = 0; k < n && status == ""; k++)
        {
         double px = (w.dir > 0 ? ticks[k].bid : ticks[k].ask);
         if(px <= 0) continue;
         if(w.dir > 0)
           {
            if(px <= w.sl) { status = "sl"; price = w.sl; }
            else if(w.tp > 0 && px >= w.tp) { status = "tp"; price = w.tp; }
           }
         else
           {
            if(px >= w.sl) { status = "sl"; price = w.sl; }
            else if(w.tp > 0 && px <= w.tp) { status = "tp"; price = w.tp; }
           }
         when = ticks[k].time_msc;
         w.lastPrice = px; w.lastMsc = ticks[k].time_msc;
        }
      if(n > 0 && status == "") w.fromMsc = ticks[n - 1].time_msc + 1;
      else if(n == 0 && status == "" && to < nowSrv) w.fromMsc = to + 1;            // no ticks in this stretch
      // time limit reached only once every tick up to the limit has been checked
      if(status == "" && n >= 0 && to >= w.untilMsc && nowSrv >= w.untilMsc) { status = "timeout"; price = w.lastPrice; when = w.lastMsc; }
      if(status != "")
        {
         int d = (int)SymbolInfoInteger(w.symbol, SYMBOL_DIGITS);
         SendEvent("held", "{\"id\":" + JS(JL(w.id)) + ",\"symbol\":" + JS(w.symbol) + ",\"status\":" + JS(status) +
                   ",\"price\":" + JD(price, d) + ",\"time\":" + JL(ToUtcMs(when)) + "}");
         RemoveWatch(i);
        }
      else { g_watch[i] = w; g_dirty = true; }
     }
  }

//+------------------------------------------------------------------+
void WriteHeartbeat()
  {
   g_lastHeartbeat = GetTickCount();
   string json = "{\"v\":1,\"type\":\"heartbeat\",\"ea\":" + JS(EA_VERSION) + ",\"sent\":" + JL(NowUtcMs()) +
                 ",\"terminal\":" + JS(g_terminalId) +
                 ",\"terminal_path\":" + JS(TerminalInfoString(TERMINAL_PATH)) +
                 ",\"open_positions\":" + IntegerToString(ArraySize(g_pos)) +
                 ",\"account\":" + AccountJson() + "}";
   WriteFileAtomic("heartbeat", g_terminalId + ".json", json);
  }

//+------------------------------------------------------------------+
int OnInit()
  {
   g_login = AccountInfoInteger(ACCOUNT_LOGIN);
   if(g_login == 0) { Print("Ledger bridge: not logged in yet, waiting."); EventSetTimer(5); return INIT_SUCCEEDED; }
   g_server = AccountInfoString(ACCOUNT_SERVER);
   string dp = TerminalInfoString(TERMINAL_DATA_PATH);
   string parts[];
   int np = StringSplit(dp, '\\', parts);
   g_terminalId = (np > 0 ? parts[np - 1] : "terminal") + "_" + JL(g_login);

   // one bridge per terminal: a second copy on another chart would double-report every trade
   string gv = "LedgerBridge.owner." + JL(g_login);
   if(GlobalVariableCheck(gv))
     {
      long owner = (long)GlobalVariableGet(gv);
      if(owner != ChartID() && ChartSymbol(owner) != "")
        {
         Alert("Ledger bridge is already running on another chart in this terminal. This copy will be removed.");
         ExpertRemove();
         return INIT_SUCCEEDED;
        }
     }
   GlobalVariableSet(gv, (double)ChartID());
   g_owner = true;

   FolderCreate(ROOT + "inbox", FILE_COMMON);
   FolderCreate(ROOT + "heartbeat", FILE_COMMON);
   FolderCreate(ROOT + "state", FILE_COMMON);
   g_stateFile = ROOT + "state\\" + JL(g_login) + "_" + Sanitize(g_server) + ".txt";
   ReadConfig();
   LoadState();

   // Re-announce open positions (the app ignores duplicates) and catch closes that happened while MT5 was off.
   // Positions that closed meanwhile are brought up to their close time in Reconcile, never past it.
   for(int k = ArraySize(g_pos) - 1; k >= 0; k--) if(IsOpen(g_pos[k].id)) UpdateExtremes(g_pos[k]);
   int total = PositionsTotal();
   for(int i = 0; i < total; i++)
     {
      ulong ticket = PositionGetTicket(i);
      if(ticket == 0) continue;
      long id = PositionGetInteger(POSITION_IDENTIFIER);
      int k = FindPos(id);
      if(k < 0) StartTracking(ticket, true);
      else SendOpen(g_pos[k], PositionGetString(POSITION_COMMENT), PositionGetInteger(POSITION_MAGIC));
     }
   Reconcile();
   SaveState();
   WriteHeartbeat();
   EventSetMillisecondTimer(MathMax(50, InpTimerMs));
   PrintFormat("Ledger bridge %s running: account %I64d on %s, %d open position(s) tracked.", EA_VERSION, g_login, g_server, ArraySize(g_pos));
   return INIT_SUCCEEDED;
  }

void OnDeinit(const int reason)
  {
   EventKillTimer();
   if(g_login != 0 && g_owner)
     {
      SaveState();
      string gv = "LedgerBridge.owner." + JL(g_login);
      if(GlobalVariableCheck(gv) && (long)GlobalVariableGet(gv) == ChartID()) GlobalVariableDel(gv);
     }
  }

void OnTimer()
  {
   if(g_login == 0)
     {
      if(AccountInfoInteger(ACCOUNT_LOGIN) != 0) { EventKillTimer(); OnInit(); }
      return;
     }
   if(!g_owner) return;
   for(int k = 0; k < ArraySize(g_pos); k++) if(IsOpen(g_pos[k].id)) UpdateExtremes(g_pos[k]);
   Reconcile();
   uint now = GetTickCount();
   if(ArraySize(g_watch) > 0 && now - g_lastWatch >= 1000) ProcessWatches();
   if(now - g_lastHeartbeat >= 30000) WriteHeartbeat();
   if(now - g_lastConfig >= 60000) ReadConfig();
   if(g_dirty && now - g_lastSave >= 5000) SaveState();
  }

void OnTick() { }

// Requested prices for market orders: the request price, or the quote when the order reached the server.
void OnTradeTransaction(const MqlTradeTransaction &trans, const MqlTradeRequest &request, const MqlTradeResult &result)
  {
   if(trans.type == TRADE_TRANSACTION_REQUEST)
     {
      if(request.action == TRADE_ACTION_DEAL && request.position == 0 && request.price > 0) RememberRequest(result.order, request.price);
     }
   else if(trans.type == TRADE_TRANSACTION_ORDER_ADD)
     {
      if((trans.order_type == ORDER_TYPE_BUY || trans.order_type == ORDER_TYPE_SELL) && RequestedFor(trans.order) <= 0 && trans.position == 0)
        {
         MqlTick t;
         if(SymbolInfoTick(trans.symbol, t)) RememberRequest(trans.order, trans.order_type == ORDER_TYPE_BUY ? t.ask : t.bid);
        }
     }
   // react to new deals immediately rather than waiting for the next timer tick
   if(trans.type == TRADE_TRANSACTION_DEAL_ADD && g_owner && g_login != 0) Reconcile();
  }
//+------------------------------------------------------------------+
