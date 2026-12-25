import React, { useEffect, useRef, useState, useCallback } from 'react';
import Chart from 'chart.js/auto';
import { fR, isNum, api, fileToShot, shotUrl } from '../lib.js';
import { HOUR_PRESETS, clockFilterText } from '../../shared/sessions.js';

// ---------- theme colours for charts ----------
export function useColors() {
  const read = () => {
    const s = getComputedStyle(document.documentElement);
    const v = n => s.getPropertyValue(n).trim();
    return { text: v('--text'), muted: v('--muted'), line: v('--line'), gold: v('--gold'), blue: v('--blue'), pos: v('--pos'), neg: v('--neg'), surface: v('--surface'), surface2: v('--surface2') };
  };
  const [c, setC] = useState(read);
  useEffect(() => {
    const mq = window.matchMedia('(prefers-color-scheme: light)');
    const on = () => setTimeout(() => setC(read()), 0);
    mq.addEventListener('change', on);
    return () => mq.removeEventListener('change', on);
  }, []);
  return c;
}

export function axis(c, extra = {}) {
  return { ticks: { color: c.muted, font: { family: 'IBM Plex Mono', size: 10 }, ...(extra.ticks || {}) }, grid: { color: c.line, ...(extra.grid || {}) },
    border: { color: c.line }, ...(extra.title ? { title: { display: true, text: extra.title, color: c.muted, font: { family: 'IBM Plex Mono', size: 10 } } } : {}),
    ...Object.fromEntries(Object.entries(extra).filter(([k]) => !['ticks', 'grid', 'title'].includes(k))) };
}
export const legend = c => ({ labels: { color: c.muted, boxWidth: 12, font: { family: 'IBM Plex Mono', size: 10 } } });

// Chart.js wrapper: rebuilds when `config` changes.
export function ChartView({ config, height = 260 }) {
  const ref = useRef(null);
  useEffect(() => {
    if (!ref.current || !config) return;
    const ch = new Chart(ref.current, { ...config, options: { responsive: true, maintainAspectRatio: false, animation: false, ...config.options } });
    return () => ch.destroy();
  }, [config]);
  return <div className="chart-box" style={{ height }}><canvas ref={ref} /></div>;
}

// ---------- tiles ----------
export const Tile = ({ l, v, d, c = '', title }) => (
  <div className="tile" title={title}><div className="l">{l}</div><div className={'v ' + c}>{v}</div>{d ? <div className="d">{d}</div> : null}</div>
);
export const Tiles = ({ children, big }) => <div className={'tiles' + (big ? ' big' : '')}>{children}</div>;

export const Card = ({ title, sub, children, className = '' }) => (
  <div className={'card ' + className}>
    {title ? <h3>{title}{sub ? <small>{sub}</small> : null}</h3> : null}
    {children}
  </div>
);

export const Certain = () => <span className="tagline cert">certain</span>;
export const Inference = () => <span className="tagline inf">inference</span>;

export const PageHead = ({ title, children, right }) => (
  <div className="page-head"><div><h1>{title}</h1>{children ? <p>{children}</p> : null}</div>{right}</div>
);

export function VerdictBadge({ cls = 'muted', label, tag, title, onClick }) {
  const inner = (
    <>
      <span className="vdot" />
      <span>{label}</span>
      {tag === 'certain' ? <Certain /> : tag === 'inference' ? <Inference /> : null}
    </>
  );
  if (onClick) {
    return <button type="button" className={'verdict-badge btn-badge ' + cls} onClick={onClick} title={title}>{inner}</button>;
  }
  return <div className={'verdict-badge ' + cls} title={title}>{inner}</div>;
}

export function MiniCI({ exp, lo, hi, zero = 0 }) {
  if (!isNum(lo) || !isNum(hi)) return null;
  const dist = Math.max(0.25, Math.abs(lo - zero), Math.abs(hi - zero), isNum(exp) ? Math.abs(exp - zero) : 0) * 1.1;
  const x = v => ((Math.max(-dist, Math.min(dist, v - zero)) + dist) / (2 * dist)) * 100;
  const col = lo > zero ? 'var(--pos)' : hi < zero ? 'var(--neg)' : 'var(--gold)';
  return (
    <div className="mini-ci" aria-hidden="true">
      <div className="zero" style={{ left: x(zero) + '%' }} />
      <div className="bar" style={{ left: x(lo) + '%', width: Math.max(2, x(hi) - x(lo)) + '%', background: col }} />
      {isNum(exp) && <div className="pt" style={{ left: `calc(${x(exp)}% - 1.5px)` }} />}
    </div>
  );
}

export function ProgressBar({ value = 0, max = 100, tone = 'mid', label, right }) {
  const pct = max > 0 ? Math.max(0, Math.min(100, (value / max) * 100)) : 0;
  return (
    <div className="pbar-wrap">
      {(label || right) && (
        <div className="pbar-head">
          <span>{label}</span>
          {right ? <span className="r">{right}</span> : null}
        </div>
      )}
      <div className="pbar"><div className={'pbar-fill ' + tone} style={{ width: pct + '%' }} /></div>
    </div>
  );
}

export function DetailsCard({ title, preview, defaultOpen = false, children }) {
  return (
    <details className="card details-card" open={defaultOpen || undefined}>
      <summary className="details-summary">
        <span className="details-title">{title}</span>
        {preview ? <span className="details-preview">{preview}</span> : null}
      </summary>
      <div className="details-body">{children}</div>
    </details>
  );
}

export const Empty = ({ children }) => <div className="empty">{children}</div>;

// ---------- expectancy slices: each group drawn as its 95% range against a zero line ----------
export function Slices({ rows, minN, label = r => r.key, unit = fR, emptyText = 'No data in this slice yet.' }) {
  if (!rows.length) return <div className="note">{emptyText}</div>;
  const vals = rows.flatMap(r => [r.lo, r.hi, r.exp]).filter(isNum);
  const lim = Math.max(1, ...vals.map(Math.abs)) * 1.05;
  const x = v => ((Math.max(-lim, Math.min(lim, v)) + lim) / (2 * lim)) * 100;
  return (
    <div className="slices">
      {rows.map(r => {
        const ok = r.n >= minN;
        const hasCI = isNum(r.lo) && isNum(r.hi);
        const col = !hasCI ? 'var(--muted)' : r.lo > 0 ? 'var(--pos)' : r.hi < 0 ? 'var(--neg)' : 'var(--gold)';
        return (
          <div key={String(r.key)} className={'slice' + (ok ? '' : ' insuff')}
            title={`${label(r)}: n=${r.n}, expectancy ${unit(r.exp)}${hasCI ? `, 95% range ${unit(r.lo)} to ${unit(r.hi)}` : ''}`}>
            <div className="k">{label(r)} <span>({r.n})</span></div>
            <div className="bar-bg">
              <div className="zero" style={{ left: x(0) + '%' }} />
              {hasCI && <div className="bar" style={{ left: x(r.lo) + '%', width: Math.max(0.5, x(r.hi) - x(r.lo)) + '%', background: col, opacity: 0.75 }} />}
              {isNum(r.exp) && <div className="pt" style={{ left: `calc(${x(r.exp)}% - 1px)` }} />}
            </div>
            <div className={'r ' + (ok ? (r.exp > 0 ? 'pos' : 'neg') : '')}>
              {ok ? <>{unit(r.exp)} <span className="muted">{hasCI ? `${unit(r.lo, 1)}…${unit(r.hi, 1)}` : ''}</span></> : 'insufficient data'}
            </div>
          </div>
        );
      })}
    </div>
  );
}

// A filter-bar popup's open state; a click outside it closes it.
function usePopup() {
  const [open, setOpen] = useState(false);
  const ref = useRef(null);
  useEffect(() => {
    if (!open) return;
    const h = e => { if (ref.current && !ref.current.contains(e.target)) setOpen(false); };
    document.addEventListener('mousedown', h);
    return () => document.removeEventListener('mousedown', h);
  }, [open]);
  return [open, setOpen, ref];
}

// ---------- multi-select dropdown for the filter bar ----------
export function MultiSelect({ label, options, value, onChange }) {
  const [open, setOpen, ref] = usePopup();
  const toggle = v => onChange(value.includes(v) ? value.filter(x => x !== v) : [...value, v]);
  const text = value.length === 0 ? label : value.length === 1 ? (options.find(o => o.value === value[0])?.label ?? label) : `${label} · ${value.length}`;
  return (
    <div className="fsel" ref={ref}>
      <button className={value.length ? 'set' : ''} onClick={() => setOpen(!open)}>{text} ▾</button>
      {open && (
        <div className="fsel-pop">
          {options.length === 0 && <div className="note" style={{ padding: 8 }}>Nothing yet</div>}
          {options.map(o => (
            <label key={String(o.value)}><input type="checkbox" checked={value.includes(o.value)} onChange={() => toggle(o.value)} />{o.label}</label>
          ))}
          {value.length > 0 && <button className="link" onClick={() => onChange([])}>clear</button>}
        </div>
      )}
    </div>
  );
}

// ---------- single choice dropdown for the filter bar (e.g. date ranges) ----------
export function PickOne({ label, options, value, onChange, title }) {
  const [open, setOpen, ref] = usePopup();
  const cur = value ? options.find(o => o.value === value) : null;
  return (
    <div className="fsel" ref={ref}>
      <button className={cur ? 'set' : ''} title={title} onClick={() => setOpen(!open)}>{cur ? cur.label : label} ▾</button>
      {open && (
        <div className="fsel-pop">
          {options.map(o => <button key={o.value} className={'pop-item' + (o.value === value ? ' on' : '')} onClick={() => { onChange(o.value); setOpen(false); }}>{o.label}</button>)}
        </div>
      )}
    </div>
  );
}

// ---------- when in the day a trade opened (local hours on this computer's clock) ----------
const hh = h => `${String(h).padStart(2, '0')}:00`;
export function ClockFilter({ value, onChange }) {
  const [open, setOpen, ref] = usePopup();
  const on = value.hourFrom !== '' || value.hourTo !== '';
  return (
    <div className="fsel" ref={ref}>
      <button className={on ? 'set' : ''} title="Hours of the day the trade opened in (your local clock)" onClick={() => setOpen(!open)}>{clockFilterText(value) || 'Hours'} ▾</button>
      {open && (
        <div className="fsel-pop clock-pop">
          <div className="pop-head">Quick windows <span>your time</span></div>
          {HOUR_PRESETS.map(p => {
            const active = value.hourFrom === p.hourFrom && value.hourTo === p.hourTo;
            return (
              <button key={p.label} className={'pop-item' + (active ? ' on' : '')} onClick={() => { onChange({ hourFrom: p.hourFrom, hourTo: p.hourTo }); setOpen(false); }}>{p.label}</button>
            );
          })}
          <div className="pop-head">Custom hours <span>your time</span></div>
          <div className="pop-hours">
            <select value={value.hourFrom} onChange={e => onChange({ hourFrom: e.target.value })}>
              <option value="">any</option>{Array.from({ length: 24 }, (_, h) => <option key={h} value={String(h)}>{hh(h)}</option>)}
            </select>
            <span>to</span>
            <select value={value.hourTo} onChange={e => onChange({ hourTo: e.target.value })}>
              <option value="">any</option>{Array.from({ length: 24 }, (_, h) => <option key={h} value={String(h + 1)}>{hh(h + 1)}</option>)}
            </select>
          </div>
          {on && <button className="link" onClick={() => onChange({ hourFrom: '', hourTo: '' })}>clear</button>}
        </div>
      )}
    </div>
  );
}

// ---------- plain-English takeaway banner (green / amber / red / neutral) ----------
export function VerdictBanner({ tone = 'muted', title, tag, children }) {
  return (
    <div className={'verdict-banner ' + tone}>
      <span className="vb-dot" />
      <div className="vb-body">
        <div className="vb-head">
          <b>{title}</b>
          {tag === 'certain' && <Certain />}
          {tag === 'inference' && <Inference />}
        </div>
        {children && <div className="vb-text">{children}</div>}
      </div>
    </div>
  );
}

// ---------- visual win-rate vs break-even meter ----------
export function BreakEvenBar({ winRate, breakEven }) {
  if (!isNum(winRate) || !isNum(breakEven)) return null;
  const w = Math.max(0, Math.min(100, winRate));
  const be = Math.max(0, Math.min(100, breakEven));
  const above = w >= be;
  return (
    <div className="be-bar" title={`Win rate ${w.toFixed(1)}% vs break-even ${be.toFixed(1)}%`}>
      <div className={'be-fill ' + (above ? 'pos' : 'neg')} style={{ width: `${w}%` }} />
      <div className="be-mark" style={{ left: `${be}%` }} title={`Break-even: ${be.toFixed(0)}%`} />
    </div>
  );
}

// ---------- chips ----------
export function Chips({ options, value, onChange, multi = true, negative = false }) {
  const sel = v => (multi ? value.includes(v) : value === v);
  const click = v => {
    if (multi) onChange(value.includes(v) ? value.filter(x => x !== v) : [...value, v]);
    else onChange(value === v ? null : v);
  };
  return (
    <div className="chips">
      {options.map(o => (
        <span key={String(o.value)} className={'chip' + (sel(o.value) ? (negative ? ' sel-neg' : ' sel') : '')} onClick={() => click(o.value)}>{o.label}</span>
      ))}
    </div>
  );
}

// ---------- screenshot drop zone: click, drag-drop or paste (Ctrl+V) ----------
export function ShotDrop({ files, onChange, pasteTarget = true, label = 'Click, drop or paste (Ctrl+V) a chart screenshot' }) {
  const [over, setOver] = useState(false);
  const input = useRef(null);
  const add = useCallback(async list => {
    const imgs = [...list].filter(f => f.type.startsWith('image/'));
    const names = [];
    for (const f of imgs) names.push(await fileToShot(f));
    if (names.length) onChange(prev => [...prev, ...names]);
  }, [onChange]);
  useEffect(() => {
    if (!pasteTarget) return;
    const onPaste = async e => {
      const items = [...(e.clipboardData?.items || [])].filter(i => i.type.startsWith('image/'));
      if (items.length) { e.preventDefault(); await add(items.map(i => i.getAsFile()).filter(Boolean)); }
      else if (!(e.target instanceof HTMLTextAreaElement || e.target instanceof HTMLInputElement)) {
        const name = await api.shotFromClipboard();
        if (name) onChange(prev => [...prev, name]);
      }
    };
    window.addEventListener('paste', onPaste);
    return () => window.removeEventListener('paste', onPaste);
  }, [add, onChange, pasteTarget]);
  return (
    <div>
      <div className={'drop' + (over ? ' over' : '')} onClick={() => input.current?.click()}
        onDragOver={e => { e.preventDefault(); setOver(true); }} onDragLeave={() => setOver(false)}
        onDrop={e => { e.preventDefault(); setOver(false); add(e.dataTransfer.files); }}>
        {label}
        <input ref={input} type="file" accept="image/*" multiple hidden onChange={e => { add(e.target.files); e.target.value = ''; }} />
      </div>
      {files.length > 0 && (
        <div className="drop-shots">
          {files.map(f => (
            <div className="th" key={f}><img src={shotUrl(f)} alt="" /><button onClick={() => onChange(prev => prev.filter(x => x !== f))}>✕</button></div>
          ))}
        </div>
      )}
    </div>
  );
}

export function Lightbox({ src, onClose }) {
  useEffect(() => {
    const k = e => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, [onClose]);
  return <div className="lightbox" onClick={onClose}><img src={src} alt="" /></div>;
}

export function Toast({ text, onDone }) {
  const doneRef = useRef(onDone);
  doneRef.current = onDone;
  useEffect(() => { const t = setTimeout(() => doneRef.current?.(), 3200); return () => clearTimeout(t); }, [text]);
  return <div className="toast">{text}</div>;
}

// Number input that commits on blur / Enter.
export function NumField({ label, value, onCommit, step = 1, min, max, width = 110, suffix }) {
  const [v, setV] = useState(String(value ?? ''));
  useEffect(() => setV(String(value ?? '')), [value]);
  const commit = () => {
    let n = Number(v);
    // an emptied field means "not finished typing": put the old value back rather than committing 0
    if (String(v).trim() === '' || !Number.isFinite(n)) { setV(String(value ?? '')); return; }
    if (min != null) n = Math.max(min, n);
    if (max != null) n = Math.min(max, n);
    setV(String(n));
    if (n !== value) onCommit(n);
  };
  return (
    <div className="field">
      {label && <label>{label}</label>}
      <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
        <input type="number" value={v} step={step} min={min} max={max} style={{ width }} onChange={e => setV(e.target.value)} onBlur={commit} onKeyDown={e => e.key === 'Enter' && commit()} />
        {suffix != null && <span className="muted" style={{ fontSize: 12, minWidth: 38 }}>{suffix}</span>}
      </div>
    </div>
  );
}

// ---------- when a screen hits a bug ----------
// Shows what went wrong in place of that screen, instead of a blank window. The error reaches the log file through
// the main process (console.error). "Try again" draws the screen again; switching pages also resets it (App keys it
// by page).
export class ErrorBoundary extends React.Component {
  constructor(props) { super(props); this.state = { error: null }; }
  static getDerivedStateFromError(error) { return { error }; }
  componentDidCatch(error, info) { console.error(`[screen] ${this.props.name || 'Ledger'} failed:`, error?.stack || String(error), info?.componentStack || ''); }
  render() {
    const { error } = this.state;
    if (!error) return this.props.children;
    const box = (
      <div className="card crash" role="alert">
        <div className="crash-t">{this.props.name ? `${this.props.name} hit a problem` : 'Ledger hit a problem'}</div>
        <div className="note">Your journal is fine: this only stopped the screen from being drawn. The details are in the log file (Settings → Log file).</div>
        <pre className="crash-msg">{String(error?.message || error)}</pre>
        <div style={{ display: 'flex', gap: 8 }}>
          <button className="btn small" onClick={() => this.setState({ error: null })}>Try again</button>
          {this.props.onClose && <button className="btn ghost small" onClick={() => { this.setState({ error: null }); this.props.onClose(); }}>Close</button>}
        </div>
      </div>
    );
    return this.props.wrap ? this.props.wrap(box) : box;   // e.g. inside a prompt's window
  }
}
