//+------------------------------------------------------------------+
//| LedgerBridge.mq5                                                 |
//| Ledger trade journal bridge, as an MT5 service. Watches every    |
//| position on the logged-in account and writes each event as a     |
//| small JSON file into MT5's shared Common Files folder, where the |
//| Ledger app picks it up.                                          |
//|                                                                  |
//| It never places, modifies or closes trades.                      |
//| A service has no chart, so closing charts or applying templates  |
//| cannot remove it. Add it once per terminal (Navigator ->         |
//| Services -> right-click LedgerBridge -> Add service); MT5 starts |
//| it again by itself every time the terminal opens.                |
//|                                                                  |
//| 2.2: scanner alerts. Ledger lists SmaEngulfScanner alerts in     |
//| TradeJournal\alert_watch.csv; for those on this server the       |
//| bridge works out from tick history what each would have made     |
//| with Galib's stop rule (entry at the first tick after the alert, |
//| stop a few points past the alert candle) and reports the best    |
//| move before the stop as alert_track events.                      |
//+------------------------------------------------------------------+
#property service
#property copyright   "Ledger"
#property version     "2.32"
#property description "Ledger trade journal bridge. Sends every trade on this account to the Ledger app."
#property description "Read-only service: add it once under Navigator > Services; it starts with MT5."

#define EA_VERSION   "2.32"
#define ROOT         "TradeJournal\\"
#define TRACK_MS     250
#define MAX_TICKS    200000
#define CHUNK_MS     21600000   // read at most 6 hours of ticks per pass (long higher-timeframe trades)
#define GUARD_SEC    15         // another instance's guard older than this is treated as gone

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

//--- a scanner alert: what it would have made with Galib's stop rule (2.2)
struct TAlert
  {
   string   id;           // SmaEngulfScanner's alert_id
   string   symbol;
   int      dir;          // +1 BUY, -1 SELL
   double   low, high;    // the alert candle
   int      buffer;       // stop: extra points past the stop wick
   string   tf;           // alert timeframe (e.g. "M5") for N-candle swing stop (2.3)
   long     candleOpenMsc;// alert candle open time in server ms (2.3)
   int      stopBars;     // 1 = alert candle, 2 = 2-candle swing high/low (2.3)
   bool     addSpread;    // add instrument spread at entry tick to stop (2.3)
   long     fromMsc;      // next tick to read (server ms); the alert time at first
   long     untilMsc;     // tracking limit (server ms)
   double   entry, stop;  // 0 until the first tick after the alert
   long     entryMsc;
   double   mfe;          // best move in his favour before the stop, in stop distances
   long     mfeMsc;
   double   last;         // move at the last tick read, in stop distances
   long     lastMsc;
   double   sentMfe;      // mfe in the last event sent
   int      waitBars;     // runtime-only: passes waited for higher/alert timeframe bar sync
  };

TPos     g_pos[];
TWatch   g_watch[];
TAlert   g_alerts[];
string   g_alertsDone[];             // finished alert ids, kept while Ledger still lists them
uint     g_lastAlertFile = 0, g_lastAlertPass = 0;
long     g_login = 0;
string   g_server = "";
string   g_terminalId = "";
string   g_stateFile = "";
int      g_seq = 0;
double   g_heldLimitHours = 168.0;   // 7 days; set from the app
bool     g_dirty = false;
uint     g_lastSave = 0, g_lastHeartbeat = 0, g_lastConfig = 0, g_lastWatch = 0;
long     g_lastAlive = 0;            // server ms of the last pass, saved so a restart can find trades it missed
double   g_token = 0;                // this instance's id in the one-bridge-per-account guard
bool     g_quit = false;
bool     g_waitPrinted = false;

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
// n-th Sunday of a month, at 00:00 (server calendar)
datetime NthSunday(int year, int month, int n)
  {
   MqlDateTime d;
   ZeroMemory(d);
   d.year = year; d.mon = month; d.day = 1;
   datetime first = StructToTime(d);
   MqlDateTime f;
   TimeToStruct(first, f);
   return first + (datetime)(((7 - f.day_of_week) % 7 + 7 * (n - 1)) * 86400);
  }

// "New York close" servers (GMT+2 in winter, GMT+3 in summer) run at New York time + 7 h, so they change with
// US daylight saving: 02:00 New York = 09:00 server, from the 2nd Sunday of March to the 1st Sunday of November.
bool NyDstAt(datetime server)
  {
   MqlDateTime t;
   TimeToStruct(server, t);
   return server >= NthSunday(t.year, 3, 2) + 9 * 3600 && server < NthSunday(t.year, 11, 1) + 9 * 3600;
  }

// Server offset from UTC at a past moment. Today's offset is right only for times on the same side of a clock
// change, so when the server follows the New York close pattern, past times use that calendar instead.
int OffsetSecAt(long serverMsc)
  {
   int now = ServerOffsetSec();
   bool dstNow = NyDstAt(TimeTradeServer());
   if(now != (dstNow ? 3 : 2) * 3600) return now;              // another time-zone rule: today's offset
   return (NyDstAt((datetime)(serverMsc / 1000)) ? 3 : 2) * 3600;
  }

long ToUtcMs(long serverMsc) { return serverMsc - (long)OffsetSecAt(serverMsc) * 1000; }
// UTC -> server time, with the offset that applied then (the inverse of ToUtcMs; 2-step for DST boundary)
long FromUtcMs(long utcMsc)
  {
   long off1 = (long)OffsetSecAt(utcMsc + (long)ServerOffsetSec() * 1000) * 1000;
   long off2 = (long)OffsetSecAt(utcMsc + off1) * 1000;
   return utcMsc + off2;
  }
long NowUtcMs() { return (long)TimeGMT() * 1000; }
long NowServerMs() { return (long)TimeTradeServer() * 1000; }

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

//--- open charts of this symbol (M5 to monthly are the trader's entry timeframes; the lowest open one is the guess).
//--- The order comment (QuickLot writes e.g. "h4") takes priority in the app; this is the fallback.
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

// Requested price of a market order: the quote (ask to buy, bid to sell) when the order reached the server,
// from tick history, so it also works for trades found after a restart.
double QuoteAtOrder(ulong order, string sym, int dir)
  {
   if(!HistoryOrderSelect(order)) return 0;
   long setup = HistoryOrderGetInteger(order, ORDER_TIME_SETUP_MSC);
   if(setup <= 0) return 0;
   MqlTick ticks[];
   int n = CopyTicksRange(sym, ticks, COPY_TICKS_INFO, (ulong)(setup - 600000), (ulong)setup);
   if(n <= 0) return 0;
   double px = (dir > 0 ? ticks[n - 1].ask : ticks[n - 1].bid);
   return (px > 0 ? px : 0);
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
int FindAlert(string id) { for(int i = 0; i < ArraySize(g_alerts); i++) if(g_alerts[i].id == id) return i; return -1; }
bool AlertDone(string id) { for(int i = 0; i < ArraySize(g_alertsDone); i++) if(g_alertsDone[i] == id) return true; return false; }
void RemoveAlert(int i)
  {
   int n = ArraySize(g_alerts);
   for(int k = i; k < n - 1; k++) g_alerts[k] = g_alerts[k + 1];
   ArrayResize(g_alerts, n - 1);
   g_dirty = true;
  }

//+------------------------------------------------------------------+
//| one bridge per account                                           |
//+------------------------------------------------------------------+
// A service can be added more than once, and two copies would double-report every trade. Each copy writes its own
// token and a timestamp into terminal global variables every pass; a copy that finds another live token stops.
string GuardName() { return "LedgerBridge.svc." + JL(g_login); }

bool HoldGuard()
  {
   string gv = GuardName(), gt = gv + ".t";
   double now = (double)TimeGMT();
   if(GlobalVariableCheck(gv) && GlobalVariableGet(gv) != g_token &&
      GlobalVariableCheck(gt) && now - GlobalVariableGet(gt) < GUARD_SEC) return false;
   if(!GlobalVariableCheck(gv)) GlobalVariableTemp(gv);
   if(!GlobalVariableCheck(gt)) GlobalVariableTemp(gt);
   GlobalVariableSet(gv, g_token);
   GlobalVariableSet(gt, now);
   return true;
  }

void ReleaseGuard()
  {
   string gv = GuardName();
   if(GlobalVariableCheck(gv) && GlobalVariableGet(gv) == g_token)
     {
      GlobalVariableDel(gv);
      GlobalVariableDel(gv + ".t");
     }
  }

//+------------------------------------------------------------------+
//| state persistence (survives terminal restarts)                   |
//+------------------------------------------------------------------+
void SaveState()
  {
   int h = FileOpen(g_stateFile, FILE_WRITE | FILE_TXT | FILE_ANSI | FILE_COMMON, 0, CP_UTF8);
   if(h == INVALID_HANDLE) return;
   FileWriteString(h, "V|1|" + JL(g_seq) + "\n");
   FileWriteString(h, "L|" + JL(g_lastAlive) + "\n");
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
   for(int i = 0; i < ArraySize(g_alerts); i++)
     {
      TAlert a = g_alerts[i];
      FileWriteString(h, StringFormat("A|%s|%s|%d|%.10g|%.10g|%d|%I64d|%I64d|%.10g|%.10g|%I64d|%.10g|%I64d|%.10g|%I64d|%.10g|%s|%I64d|%d|%d\n",
                      a.id, a.symbol, a.dir, a.low, a.high, a.buffer, a.fromMsc, a.untilMsc, a.entry, a.stop, a.entryMsc,
                      a.mfe, a.mfeMsc, a.last, a.lastMsc, a.sentMfe,
                      a.tf, a.candleOpenMsc, a.stopBars, a.addSpread ? 1 : 0));
     }
   for(int i = 0; i < ArraySize(g_alertsDone); i++) FileWriteString(h, "D|" + g_alertsDone[i] + "\n");
   FileClose(h);
   g_dirty = false;
   g_lastSave = GetTickCount();
  }

void LoadState()
  {
   ArrayResize(g_pos, 0);
   ArrayResize(g_watch, 0);
   ArrayResize(g_alerts, 0);
   ArrayResize(g_alertsDone, 0);
   g_lastAlive = 0;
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
      else if(f[0] == "L") g_lastAlive = StringToInteger(f[1]);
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
      else if(f[0] == "A" && n >= 17)
        {
         TAlert a;
         a.id = f[1]; a.symbol = f[2]; a.dir = (int)StringToInteger(f[3]);
         a.low = StringToDouble(f[4]); a.high = StringToDouble(f[5]); a.buffer = (int)StringToInteger(f[6]);
         a.fromMsc = StringToInteger(f[7]); a.untilMsc = StringToInteger(f[8]);
         a.entry = StringToDouble(f[9]); a.stop = StringToDouble(f[10]); a.entryMsc = StringToInteger(f[11]);
         a.mfe = StringToDouble(f[12]); a.mfeMsc = StringToInteger(f[13]);
         a.last = StringToDouble(f[14]); a.lastMsc = StringToInteger(f[15]); a.sentMfe = StringToDouble(f[16]);
         a.tf = (n >= 18 ? f[17] : "");
         a.candleOpenMsc = (n >= 19 ? StringToInteger(f[18]) : 0);
         a.stopBars = (n >= 20 ? (int)MathMax(1, MathMin(5, StringToInteger(f[19]))) : 1);
         a.addSpread = (n >= 21 ? (StringToInteger(f[20]) != 0) : false);
         a.waitBars = 0;
         int k = ArraySize(g_alerts); ArrayResize(g_alerts, k + 1); g_alerts[k] = a;
        }
      else if(f[0] == "D")
        {
         int k = ArraySize(g_alertsDone); ArrayResize(g_alertsDone, k + 1); g_alertsDone[k] = f[1];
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
//| scanner alerts listed by the app (2.2)                           |
//+------------------------------------------------------------------+
// alert_watch.csv: alert_id,server,symbol,side,alert_utc_ms,low,high,buffer_points, one row per alert without a
// final result yet. Rows for another server belong to another terminal's bridge.
ENUM_TIMEFRAMES ParseTf(string tf)
  {
   StringToUpper(tf);
   if(tf == "M1")  return PERIOD_M1;
   if(tf == "M2")  return PERIOD_M2;
   if(tf == "M3")  return PERIOD_M3;
   if(tf == "M4")  return PERIOD_M4;
   if(tf == "M5")  return PERIOD_M5;
   if(tf == "M6")  return PERIOD_M6;
   if(tf == "M10") return PERIOD_M10;
   if(tf == "M12") return PERIOD_M12;
   if(tf == "M15") return PERIOD_M15;
   if(tf == "M20") return PERIOD_M20;
   if(tf == "M30") return PERIOD_M30;
   if(tf == "H1")  return PERIOD_H1;
   if(tf == "H2")  return PERIOD_H2;
   if(tf == "H3")  return PERIOD_H3;
   if(tf == "H4")  return PERIOD_H4;
   if(tf == "H6")  return PERIOD_H6;
   if(tf == "H8")  return PERIOD_H8;
   if(tf == "H12") return PERIOD_H12;
   if(tf == "D1")  return PERIOD_D1;
   if(tf == "W1")  return PERIOD_W1;
   if(tf == "MN1") return PERIOD_MN1;
   return PERIOD_CURRENT;
  }

void ReadAlertWatch()
  {
   g_lastAlertFile = GetTickCount();
   string file = ROOT + "alert_watch.csv";
   if(!FileIsExist(file, FILE_COMMON)) return;
   int h = FileOpen(file, FILE_READ | FILE_TXT | FILE_ANSI | FILE_COMMON | FILE_SHARE_READ | FILE_SHARE_WRITE);
   if(h == INVALID_HANDLE) return;
   string listed[];
   bool header = true;
   while(!FileIsEnding(h))
     {
      string line = FileReadString(h);
      if(header) { header = false; continue; }
      string f[];
      int nf = StringSplit(line, ',', f);
      if(nf < 8 || f[1] != g_server) continue;
      int nl = ArraySize(listed); ArrayResize(listed, nl + 1); listed[nl] = f[0];
      if(FindAlert(f[0]) >= 0 || AlertDone(f[0])) continue;
      TAlert a;
      a.id = f[0]; a.symbol = f[2]; a.dir = (f[3] == "BUY" ? 1 : -1);
      a.low = StringToDouble(f[5]); a.high = StringToDouble(f[6]); a.buffer = (int)StringToInteger(f[7]);
      a.tf = (nf >= 9 ? f[8] : "");
      long coUtc = (nf >= 10 ? StringToInteger(f[9]) : 0);
      a.candleOpenMsc = (coUtc > 0 ? FromUtcMs(coUtc) : 0);
      a.stopBars = (nf >= 11 ? (int)MathMax(1, MathMin(5, StringToInteger(f[10]))) : 1);
      a.addSpread = (nf >= 12 ? (StringToInteger(f[11]) != 0) : false);
      a.fromMsc = FromUtcMs(StringToInteger(f[4]));
      a.untilMsc = a.fromMsc + (long)(g_heldLimitHours * 3600000.0);
      a.entry = 0; a.stop = 0; a.entryMsc = 0; a.mfe = 0; a.mfeMsc = 0; a.last = 0; a.lastMsc = 0; a.sentMfe = 0; a.waitBars = 0;
      if(a.low <= 0 || a.high <= 0 || a.fromMsc <= 0) continue;
      SymbolSelect(a.symbol, true);
      int k = ArraySize(g_alerts); ArrayResize(g_alerts, k + 1); g_alerts[k] = a;
      g_dirty = true;
     }
   FileClose(h);
   // finished ids the app no longer lists can be forgotten
   int keep = 0;
   for(int i = 0; i < ArraySize(g_alertsDone); i++)
     {
      bool still = false;
      for(int j = 0; j < ArraySize(listed) && !still; j++) still = (listed[j] == g_alertsDone[i]);
      if(still) g_alertsDone[keep++] = g_alertsDone[i];
     }
   if(keep != ArraySize(g_alertsDone)) { ArrayResize(g_alertsDone, keep); g_dirty = true; }
  }

void SendAlertTrack(const TAlert &a, string status, long stoppedMsc, long untilMsc)
  {
   int d = (int)SymbolInfoInteger(a.symbol, SYMBOL_DIGITS);
   SendEvent("alert_track", "{\"id\":" + JS(a.id) + ",\"server\":" + JS(g_server) + ",\"symbol\":" + JS(a.symbol) +
             ",\"side\":" + JS(a.dir > 0 ? "BUY" : "SELL") + ",\"entry\":" + JD(a.entry, d) + ",\"stop\":" + JD(a.stop, d) +
             ",\"entry_time\":" + JL(a.entryMsc > 0 ? ToUtcMs(a.entryMsc) : 0) + ",\"mfe\":" + JD(a.mfe, 3) +
             ",\"mfe_time\":" + JL(a.mfeMsc > 0 ? ToUtcMs(a.mfeMsc) : 0) + ",\"last\":" + JD(a.last, 3) + ",\"status\":" + JS(status) +
             ",\"stopped_time\":" + JL(stoppedMsc > 0 ? ToUtcMs(stoppedMsc) : 0) + ",\"until\":" + JL(untilMsc > 0 ? ToUtcMs(untilMsc) : 0) + "}");
  }

// Each alert: entry at the first tick after it (ask for a BUY, bid for a SELL), stop past the alert candle, then every
// tick until the stop (bid for a BUY, ask for a SELL) or the time limit. Catches up on old alerts in chunks.
void ProcessAlerts()
  {
   g_lastAlertPass = GetTickCount();
   long nowSrv = NowServerMs();
   for(int i = ArraySize(g_alerts) - 1; i >= 0; i--)
     {
      TAlert a = g_alerts[i];
      long to = (nowSrv + 60000 < a.untilMsc ? nowSrv + 60000 : a.untilMsc);
      if(a.fromMsc + CHUNK_MS < to) to = a.fromMsc + CHUNK_MS;
      MqlTick ticks[];
      int n = (a.fromMsc <= to ? CopyTicksRange(a.symbol, ticks, COPY_TICKS_INFO, (ulong)a.fromMsc, (ulong)to) : 0);
      double point = SymbolInfoDouble(a.symbol, SYMBOL_POINT);
      string status = "";
      long stopped = 0;
      bool started = false;
      bool waitingBars = false;
      for(int k = 0; k < n && status == ""; k++)
        {
         double bid = ticks[k].bid, ask = ticks[k].ask;
         if(bid <= 0 || ask <= 0) continue;
         if(a.entry == 0)
           {
            double stopBase = (a.dir > 0 ? a.low : a.high);
            if(a.stopBars > 1 && a.candleOpenMsc > 0)
              {
               ENUM_TIMEFRAMES tfEnum = ParseTf(a.tf);
               if(tfEnum != PERIOD_CURRENT)
                 {
                  bool synced = (bool)SeriesInfoInteger(a.symbol, tfEnum, SERIES_SYNCHRONIZED);
                  int total = iBars(a.symbol, tfEnum);
                  if((!synced || total < a.stopBars) && a.waitBars < 6)
                    {
                     double warm[];
                     CopyLow(a.symbol, tfEnum, (datetime)(a.candleOpenMsc / 1000), a.stopBars, warm);
                     a.waitBars++;
                     waitingBars = true;
                     break;
                    }
                  int idx = iBarShift(a.symbol, tfEnum, (datetime)(a.candleOpenMsc / 1000), false);
                  if(idx >= 0 && idx + a.stopBars - 1 < total)
                    {
                     if(a.dir > 0)
                       {
                        int loIdx = iLowest(a.symbol, tfEnum, MODE_LOW, a.stopBars, idx);
                        if(loIdx >= 0) stopBase = MathMin(stopBase, iLow(a.symbol, tfEnum, loIdx));
                       }
                     else
                       {
                        int hiIdx = iHighest(a.symbol, tfEnum, MODE_HIGH, a.stopBars, idx);
                        if(hiIdx >= 0) stopBase = MathMax(stopBase, iHigh(a.symbol, tfEnum, hiIdx));
                       }
                    }
                 }
              }
            a.entry = (a.dir > 0 ? ask : bid);
            double spread = (a.addSpread ? MathMax(0.0, ask - bid) : 0.0);
            a.stop = (a.dir > 0 ? stopBase - spread - a.buffer * point : stopBase + spread + a.buffer * point);
            a.entryMsc = ticks[k].time_msc;
            if((a.dir > 0 ? a.entry - a.stop : a.stop - a.entry) <= 0) { status = "invalid"; break; }
            started = true;
            continue;
           }
         double risk = (a.dir > 0 ? a.entry - a.stop : a.stop - a.entry);
         double move = (a.dir > 0 ? bid - a.entry : a.entry - ask) / risk;
         a.last = move; a.lastMsc = ticks[k].time_msc;
         if(a.dir > 0 ? bid <= a.stop : ask >= a.stop) { status = "stop"; stopped = ticks[k].time_msc; break; }
         if(move > a.mfe) { a.mfe = move; a.mfeMsc = ticks[k].time_msc; }
        }
      if(!waitingBars && n > 0 && status == "") a.fromMsc = ticks[n - 1].time_msc + 1;
      else if(!waitingBars && n == 0 && status == "" && to < nowSrv) a.fromMsc = to + 1;               // no ticks in this stretch
      // the limit counts only once every tick up to it has been read
      if(!waitingBars && status == "" && n >= 0 && to >= a.untilMsc && nowSrv >= a.untilMsc) status = (a.entry > 0 ? "timeout" : "invalid");
      if(status != "")
        {
         SendAlertTrack(a, status, stopped, a.lastMsc > 0 ? a.lastMsc : a.entryMsc);
         int k = ArraySize(g_alertsDone); ArrayResize(g_alertsDone, k + 1); g_alertsDone[k] = a.id;
         RemoveAlert(i);
         continue;
        }
      if(started || (a.entry > 0 && a.mfe >= a.sentMfe + 0.25))
        {
         SendAlertTrack(a, "tracking", 0, a.lastMsc > 0 ? a.lastMsc : a.entryMsc);
         a.sentMfe = a.mfe;
        }
      g_alerts[i] = a;
      g_dirty = true;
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
   long nowSrv = NowServerMs();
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
      if(e != DEAL_ENTRY_OUT && e != DEAL_ENTRY_OUT_BY && e != DEAL_ENTRY_INOUT) continue;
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
   string deals = "", comment = "";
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
      if(e == DEAL_ENTRY_IN)
        {
         vin += v; pin += v * px;
         if(firstIn == 0 || tm < firstIn) { firstIn = tm; comment = HistoryDealGetString(t, DEAL_COMMENT); }
        }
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
                 ",\"comment\":" + JS(comment) +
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
   // requested price: pending order price, else the quote when the market order reached the server
   ulong order = (ulong)p.id;      // the position ID is the ticket of the order that opened it
   if(HistoryOrderSelect(order))
     {
      long ot = HistoryOrderGetInteger(order, ORDER_TYPE);
      if(ot != ORDER_TYPE_BUY && ot != ORDER_TYPE_SELL) p.requested = HistoryOrderGetDouble(order, ORDER_PRICE_OPEN);
      if(p.slInit <= 0) p.slInit = HistoryOrderGetDouble(order, ORDER_SL);
      if(p.tpInit <= 0) p.tpInit = HistoryOrderGetDouble(order, ORDER_TP);
     }
   SymbolSelect(p.symbol, true);
   if(p.requested <= 0) p.requested = QuoteAtOrder(order, p.symbol, p.dir);
   p.riskMoney = RiskMoney(p.symbol, p.dir, p.volume, p.entry, p.slInit);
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
      if(vol > g_pos[k].volume + 1e-8)
        {
         // Keep g_pos[k].riskMoney as the first fill's risk so Ledger's scaledRisk() on close
         // scales accurately across all IN deals without double-counting.
         g_pos[k].volume = vol; g_pos[k].entry = entry;
         changed = true;
        }
      else if(vol < g_pos[k].volume - 1e-8)
        {
         g_pos[k].volume = vol;
         g_pos[k].outDeals = ReportPartials(g_pos[k]);
         changed = true;
        }
      if(changed) { SendUpdate(g_pos[k], NowServerMs()); g_dirty = true; }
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
      if(g_pos[k].missingSince == 0) g_pos[k].missingSince = (long)GetTickCount64();   // 64-bit: no 49-day wrap
      else if((long)GetTickCount64() - g_pos[k].missingSince > 120000)
        {
         PrintFormat("Ledger bridge: position %I64d left the terminal without a full close in history; it will not be reported.", g_pos[k].id);
         RemovePos(k);
        }
     }
  }

//+------------------------------------------------------------------+
//| trades that opened and closed while the bridge was not running   |
//+------------------------------------------------------------------+
// Balance just after a deal at fromMsc: today's balance minus every deal booked after it (trades, swaps, deposits).
double BalanceAfter(long fromMsc)
  {
   double bal = AccountInfoDouble(ACCOUNT_BALANCE);
   if(!HistorySelect((datetime)(fromMsc / 1000), TimeTradeServer() + 86400)) return bal;
   for(int i = HistoryDealsTotal() - 1; i >= 0; i--)
     {
      ulong t = HistoryDealGetTicket(i);
      if(HistoryDealGetInteger(t, DEAL_TIME_MSC) <= fromMsc) continue;
      bal -= HistoryDealGetDouble(t, DEAL_PROFIT) + HistoryDealGetDouble(t, DEAL_COMMISSION) +
             HistoryDealGetDouble(t, DEAL_SWAP) + HistoryDealGetDouble(t, DEAL_FEE);
     }
   return bal;
  }

// A closed position rebuilt from history the way it looked at its first fill, as the bridge would have seen it then.
bool PosFromHistory(long id, TPos &p)
  {
   if(!HistorySelectByPosition(id)) return false;
   ulong first = 0;
   long firstMsc = 0;
   for(int i = 0; i < HistoryDealsTotal(); i++)
     {
      ulong t = HistoryDealGetTicket(i);
      if(HistoryDealGetInteger(t, DEAL_ENTRY) != DEAL_ENTRY_IN) continue;
      long tm = HistoryDealGetInteger(t, DEAL_TIME_MSC);
      if(first == 0 || tm < firstMsc) { first = t; firstMsc = tm; }
     }
   if(first == 0) return false;
   p.id = id;
   p.symbol = HistoryDealGetString(first, DEAL_SYMBOL);
   p.dir = (HistoryDealGetInteger(first, DEAL_TYPE) == DEAL_TYPE_BUY ? 1 : -1);
   p.entry = HistoryDealGetDouble(first, DEAL_PRICE);
   p.volume = HistoryDealGetDouble(first, DEAL_VOLUME);
   p.openMsc = firstMsc;
   p.slInit = 0; p.tpInit = 0; p.requested = 0;
   ulong order = (ulong)HistoryDealGetInteger(first, DEAL_ORDER);
   if(HistoryOrderSelect(order))
     {
      long ot = HistoryOrderGetInteger(order, ORDER_TYPE);
      if(ot != ORDER_TYPE_BUY && ot != ORDER_TYPE_SELL) p.requested = HistoryOrderGetDouble(order, ORDER_PRICE_OPEN);
      p.slInit = HistoryOrderGetDouble(order, ORDER_SL);
      p.tpInit = HistoryOrderGetDouble(order, ORDER_TP);
     }
   SymbolSelect(p.symbol, true);
   if(p.requested <= 0) p.requested = QuoteAtOrder(order, p.symbol, p.dir);
   p.sl = p.slInit; p.tp = p.tpInit;
   p.mae = 0; p.mfe = 0; p.lastTickMsc = 0; p.outDeals = 0; p.missingSince = 0;
   p.riskMoney = RiskMoney(p.symbol, p.dir, p.volume, p.entry, p.slInit);
   p.balance = BalanceAfter(firstMsc);
   return true;
  }

// E.g. a pending order that filled and hit its stop while MT5 was closed. Reported like a close the bridge had been
// waiting for; the app builds the trade from the close event.
void Backfill(long sinceMsc)
  {
   if(sinceMsc <= 0) return;
   long from = sinceMsc - 120000;
   if(!HistorySelect((datetime)(from / 1000), TimeTradeServer() + 86400)) return;
   long ids[];
   for(int i = 0; i < HistoryDealsTotal(); i++)
     {
      ulong t = HistoryDealGetTicket(i);
      if(HistoryDealGetInteger(t, DEAL_ENTRY) != DEAL_ENTRY_IN) continue;
      long type = HistoryDealGetInteger(t, DEAL_TYPE);
      if(type != DEAL_TYPE_BUY && type != DEAL_TYPE_SELL) continue;
      if(HistoryDealGetInteger(t, DEAL_TIME_MSC) < from) continue;
      long id = HistoryDealGetInteger(t, DEAL_POSITION_ID);
      bool seen = false;
      for(int k = 0; k < ArraySize(ids); k++) if(ids[k] == id) { seen = true; break; }
      if(!seen) { int n = ArraySize(ids); ArrayResize(ids, n + 1); ids[n] = id; }
     }
   int found = 0;
   for(int k = 0; k < ArraySize(ids); k++)
     {
      if(FindPos(ids[k]) >= 0 || IsOpen(ids[k])) continue;     // tracked or still open: the normal path handles it
      long closeMsc = CloseTimeMsc(ids[k]);
      if(closeMsc <= 0) continue;
      TPos p;
      if(!PosFromHistory(ids[k], p)) continue;
      CatchUpTo(p, closeMsc);
      if(TrySendClose(p)) found++;
     }
   if(found > 0) PrintFormat("Ledger bridge: reported %d trade(s) that opened and closed while the bridge was not running.", found);
  }

//+------------------------------------------------------------------+
//| held-to-plan after manual exits                                  |
//+------------------------------------------------------------------+
void ProcessWatches()
  {
   g_lastWatch = GetTickCount();
   long nowSrv = NowServerMs();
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
//| session: the account the terminal is logged into                 |
//+------------------------------------------------------------------+
void EndSession()
  {
   if(g_login == 0) return;
   SaveState();
   ReleaseGuard();
   g_login = 0;
   g_server = "";
   ArrayResize(g_pos, 0);
   ArrayResize(g_watch, 0);
   ArrayResize(g_alerts, 0);
   ArrayResize(g_alertsDone, 0);
  }

// Starts tracking the logged-in account, or switches when the terminal changes account (an EA was restarted by MT5
// on a login change; a service is not). Returns false while there is no account to track yet.
bool EnsureSession()
  {
   long login = AccountInfoInteger(ACCOUNT_LOGIN);
   string server = AccountInfoString(ACCOUNT_SERVER);
   if(login == g_login && server == g_server && login != 0) return true;
   if(g_login != 0) EndSession();
   if(login == 0 || !TerminalInfoInteger(TERMINAL_CONNECTED))
     {
      if(!g_waitPrinted) { Print("Ledger bridge: waiting for MT5 to log in to an account."); g_waitPrinted = true; }
      return false;
     }
   g_waitPrinted = false;
   g_login = login;
   g_server = server;
   string dp = TerminalInfoString(TERMINAL_DATA_PATH);
   string parts[];
   int np = StringSplit(dp, '\\', parts);
   g_terminalId = (np > 0 ? parts[np - 1] : "terminal") + "_" + JL(g_login);

   if(!HoldGuard())
     {
      PrintFormat("Ledger bridge: another LedgerBridge service is already running for account %I64d. This copy stops; remove it under Navigator > Services.", g_login);
      g_login = 0;
      g_quit = true;
      return false;
     }

   FolderCreate(ROOT + "inbox", FILE_COMMON);
   FolderCreate(ROOT + "heartbeat", FILE_COMMON);
   FolderCreate(ROOT + "state", FILE_COMMON);
   g_stateFile = ROOT + "state\\svc_" + JL(g_login) + "_" + Sanitize(g_server) + ".txt";
   // first start after the chart EA (1.x): carry over its open positions and held-to-plan watches
   string eaState = ROOT + "state\\" + JL(g_login) + "_" + Sanitize(g_server) + ".txt";
   if(!FileIsExist(g_stateFile, FILE_COMMON) && FileIsExist(eaState, FILE_COMMON)) FileCopy(eaState, FILE_COMMON, g_stateFile, FILE_COMMON);
   ReadConfig();
   LoadState();
   ReadAlertWatch();
   Sleep(2000);   // let positions and history finish loading after the connection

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
   Backfill(g_lastAlive);
   g_lastAlive = NowServerMs();
   SaveState();
   WriteHeartbeat();
   PrintFormat("Ledger bridge %s running: account %I64d on %s, %d open position(s) tracked.", EA_VERSION, g_login, g_server, ArraySize(g_pos));
   return true;
  }

// One pass of the tracking loop. Returns false when this copy must stop.
bool Step()
  {
   if(!HoldGuard())
     {
      PrintFormat("Ledger bridge: another LedgerBridge service took over account %I64d. This copy stops.", g_login);
      return false;
     }
   for(int k = 0; k < ArraySize(g_pos); k++) if(IsOpen(g_pos[k].id)) UpdateExtremes(g_pos[k]);
   Reconcile();
   g_lastAlive = NowServerMs();
   uint now = GetTickCount();
   if(ArraySize(g_watch) > 0 && now - g_lastWatch >= 1000) ProcessWatches();
   if(now - g_lastHeartbeat >= 30000) { WriteHeartbeat(); SaveState(); }
   if(now - g_lastConfig >= 60000) ReadConfig();
   if(now - g_lastAlertFile >= 60000) ReadAlertWatch();
   if(ArraySize(g_alerts) > 0 && now - g_lastAlertPass >= 5000) ProcessAlerts();
   if(g_dirty && now - g_lastSave >= 5000) SaveState();
   return true;
  }

//+------------------------------------------------------------------+
void OnStart()
  {
   MathSrand((uint)(GetMicrosecondCount() & 0x7FFFFFFF) ^ GetTickCount());
   g_token = 1.0 + MathRand() * 32768.0 + MathRand();
   PrintFormat("Ledger bridge service %s started.", EA_VERSION);
   while(!IsStopped() && !g_quit)
     {
      if(EnsureSession() && !Step()) { g_login = 0; break; }
      Sleep(g_login != 0 ? TRACK_MS : 1000);
     }
   EndSession();
   Print("Ledger bridge service stopped.");
  }
//+------------------------------------------------------------------+
