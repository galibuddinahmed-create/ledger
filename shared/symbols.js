// Symbol helpers shared by the main process and the UI.
// Brokers name the same instrument differently (EURUSD, EURUSD.r, EURUSDm, US30 vs DJ30),
// so trade decisions are matched on a normalised symbol.

const CCY = new Set(['USD','EUR','GBP','JPY','AUD','NZD','CAD','CHF','SEK','NOK','DKK','PLN','HUF','CZK','TRY','ZAR','MXN','SGD','HKD','CNH','THB','ILS','RUB']);
const METALS = new Set(['XAU','XAG','XPT','XPD']);
const CRYPTO = ['BTC','ETH','LTC','XRP','SOL','ADA','DOGE','BCH','DOT','BNB','LINK','AVAX'];

const ALIASES = [
  ['US30', ['US30','DJ30','DJI30','WS30','USA30','DOW30','DOWJONES','US30CASH','YM']],
  ['NAS100', ['NAS100','US100','USTEC','NDX100','NQ100','NASDAQ100','NAS100CASH','USTECH','NDX']],
  ['US500', ['US500','SPX500','SP500','USA500','SPX','US500CASH','ES']],
  ['US2000', ['US2000','RUSSELL2000','RTY','US2000CASH']],
  ['GER40', ['GER40','DE40','DAX40','GER30','DE30','DAX','GER40CASH']],
  ['UK100', ['UK100','FTSE100','FTSE','UK100CASH']],
  ['JP225', ['JP225','JPN225','NIKKEI225','NIKKEI','JP225CASH']],
  ['EU50', ['EU50','EUSTX50','STOXX50','ESTX50']],
  ['FRA40', ['FRA40','FR40','CAC40','CAC']],
  ['AUS200', ['AUS200','AU200','ASX200']],
  ['HK50', ['HK50','HSI','HK33','HKIND']],
  ['USOIL', ['USOIL','WTI','XTIUSD','CL','OILUSD','USCRUDE','WTIUSD','CRUDEOIL']],
  ['UKOIL', ['UKOIL','BRENT','XBRUSD','BRENTUSD','UKBRENT']],
  ['NATGAS', ['NATGAS','XNGUSD','NGAS','NG']],
];
const ALIAS_MAP = new Map();
for (const [canon, names] of ALIASES) for (const n of names) ALIAS_MAP.set(n, canon);

const INDEX_CCY = { US30:'USD', NAS100:'USD', US500:'USD', US2000:'USD', GER40:'EUR', EU50:'EUR', FRA40:'EUR', UK100:'GBP', JP225:'JPY', AUS200:'AUD', HK50:'HKD' };

const matchCrypto = s => {
  for (const c of CRYPTO) {
    if (!s.startsWith(c)) continue;
    const rest = s.slice(c.length);
    if (!rest) return c + 'USD';
    const q = rest.match(/^(USDT|USDC|BUSD|USD|EUR|GBP|JPY|CHF|AUD|CAD|NZD|BTC|ETH)(?:CASH|SPOT|M|X|I|PRO|ECN|RAW|STD)?$/);
    if (q) return c + (q[1] === 'USDT' || q[1] === 'USDC' || q[1] === 'BUSD' ? 'USD' : q[1]);
  }
  return null;
};

export function normalizeSymbol(raw) {
  if (!raw) return '';
  let s = String(raw).toUpperCase().trim();
  // strip leading broker prefixes and anything after a separator: #EURUSD.r, EURUSD_i, EURUSD-ECN, EURUSD#, EURUSD+
  s = s.replace(/^[._\-#+!$ ]+/, '');
  s = s.split(/[._\-#+!$ ]/)[0] || s;
  // FX and metals: two known 3-letter codes at the start win over any broker suffix (EURUSDm, EURUSDpro)
  const a = s.slice(0, 3), b = s.slice(3, 6);
  if ((CCY.has(a) || METALS.has(a)) && CCY.has(b)) return a + b;
  const crypto = matchCrypto(s);
  if (crypto) return crypto;
  const alnum = s.replace(/[^A-Z0-9]/g, '');
  if (ALIAS_MAP.has(alnum)) return ALIAS_MAP.get(alnum);
  // trailing broker letters such as US30m, GER40x
  const trimmed = alnum.replace(/(CASH|SPOT|M|X|I|PRO|ECN|RAW|STD)$/,'');
  if (ALIAS_MAP.has(trimmed)) return ALIAS_MAP.get(trimmed);
  return alnum;
}

// Asset class. `hint` is the MT5 symbol path (e.g. "Forex\\Majors\\EURUSD") when the EA sends one.
export function classifyMarket(symbol, hint = '') {
  const s = normalizeSymbol(symbol);
  const h = String(hint || '').toLowerCase();
  const a = s.slice(0, 3), b = s.slice(3, 6);
  if (METALS.has(a)) return 'Metals';
  if (CCY.has(a) && CCY.has(b) && s.length === 6) return 'FX';
  if (matchCrypto(s) || h.includes('crypto')) return 'Crypto';
  if (['USOIL','UKOIL','NATGAS'].includes(s) || /energ|oil/.test(h)) return 'Energy';
  if (INDEX_CCY[s] || /indic|index|indices/.test(h)) return 'Indices';
  if (/metal/.test(h)) return 'Metals';
  if (/forex|fx/.test(h)) return 'FX';
  if (/stock|share|equit/.test(h)) return 'Stocks';
  if (/commod|agri|soft/.test(h)) return 'Commodities';
  return 'Other';
}

// Exposure legs: long EURUSD = +EUR, -USD. Non-FX instruments count as their own leg.
export function exposureLegs(symbol, direction) {
  const s = normalizeSymbol(symbol);
  const sign = direction === 'long' ? 1 : -1;
  const a = s.slice(0, 3), b = s.slice(3, 6);
  if ((CCY.has(a) || METALS.has(a) || CRYPTO.includes(a)) && CCY.has(b) && s.length === 6) return [[a, sign], [b, -sign]];
  return [[s, sign]];
}

// Pip size. With the symbol's digits (from the EA) a 3/5-digit quote has a pip of 10 points. Gold and silver use
// the market convention (0.10 and 0.01) whatever the broker's digits, so slippage in pips reads the same from the
// EA and from a report import.
export function pipSize(symbol, digits, point) {
  const s = normalizeSymbol(symbol);
  if (s.startsWith('XAU')) return 0.1;
  if (s.startsWith('XAG')) return 0.01;
  if (point && digits != null) return (digits === 3 || digits === 5) ? point * 10 : point;
  if (classifyMarket(s) === 'FX') return s.endsWith('JPY') ? 0.01 : 0.0001;
  return null;
}

export const MT5_TIMEFRAMES = ['M1','M2','M3','M4','M5','M6','M10','M12','M15','M20','M30','H1','H2','H3','H4','H6','H8','H12','D1','W1','MN1'];
// The trader's entry timeframes: M5 to monthly (every MT5 timeframe in that range).
export const JOURNAL_TIMEFRAMES = ['M5','M6','M10','M12','M15','M20','M30','H1','H2','H3','H4','H6','H8','H12','D1','W1','MN1'];

// Setup timeframe written in the order comment, as the QuickLot position sizer does ("m20", "h4", "D1").
// A whole word that is an MT5 timeframe name, in any case (plus D, W and MN for D1, W1, MN1); the first one
// wins, so "h4 entry d1 bias" gives H4. null when the comment names none.
const TF_ALIASES = { D: 'D1', W: 'W1', MN: 'MN1' };
export function timeframeFromComment(comment) {
  if (!comment) return null;
  for (const word of String(comment).toUpperCase().split(/[^A-Z0-9]+/)) {
    if (MT5_TIMEFRAMES.includes(word)) return word;
    if (TF_ALIASES[word]) return TF_ALIASES[word];
  }
  return null;
}
