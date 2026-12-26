import { useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../api.js';

// Every open of the client's public page: when, how (card tap / QR / link), card number and device kind.
const SOURCES = {
  nfc: { label: 'Card tap', plural: 'Card taps', hint: 'Someone tapped your card', icon: 'M2 8.5a14 14 0 0 1 20 0M5.5 12a9 9 0 0 1 13 0M9 15.5a4 4 0 0 1 6 0M12 19h.01' },
  qr: { label: 'QR scan', plural: 'QR scans', hint: 'Someone scanned your QR code', icon: 'M4 4h6v6H4zM14 4h6v6h-6zM4 14h6v6H4zM14 14h2v2h-2zM18 14h2v2h-2zM14 18h2v2h-2zM18 18h2v2h-2z' },
  link: { label: 'Link', plural: 'Link opens', hint: 'Someone opened your profile link', icon: 'M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1' },
};
const RANGES = [
  { days: 7, label: 'Last 7 days' },
  { days: 30, label: 'Last 30 days' },
  { days: 365, label: 'Last 12 months' },
];
const DEVICE_LABEL = { android: 'Android phone', iphone: 'iPhone', desktop: 'Computer', other: 'Other device' };
const PAGE = 10;

const dayKey = (d) => {
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
};
const timeOf = (iso) => new Date(iso).toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit' });
function dayHeading(iso) {
  const d = new Date(iso);
  const today = new Date();
  const yest = new Date(Date.now() - 864e5);
  if (dayKey(d) === dayKey(today)) return 'Today';
  if (dayKey(d) === dayKey(yest)) return 'Yesterday';
  return d.toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' });
}

function Icon({ path }) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={path} /></svg>
  );
}

// Bars for the chart: one per day for 7/30 days (empty days included), one per month for 12 months.
function buildBars(perDay, days) {
  const map = new Map(perDay.map((d) => [d.day, d.count]));
  const out = [];
  if (days <= 30) {
    for (let i = days - 1; i >= 0; i--) {
      const d = new Date(Date.now() - i * 864e5);
      out.push({ key: dayKey(d), count: map.get(dayKey(d)) || 0, label: d.toLocaleDateString('en-IN', { day: 'numeric', month: 'short' }) });
    }
    return out;
  }
  const months = new Map();
  for (const [day, count] of map) months.set(day.slice(0, 7), (months.get(day.slice(0, 7)) || 0) + count);
  for (let i = 11; i >= 0; i--) {
    const d = new Date();
    d.setDate(1);
    d.setMonth(d.getMonth() - i);
    const k = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
    out.push({ key: k, count: months.get(k) || 0, label: d.toLocaleDateString('en-IN', { month: 'short', year: '2-digit' }) });
  }
  return out;
}

// Page numbers to show: always first and last, plus the pages around the current one, with … for gaps.
function pageList(page, pages) {
  const set = new Set([1, pages, page - 1, page, page + 1].filter((p) => p >= 1 && p <= pages));
  const out = [];
  let prev = 0;
  for (const p of [...set].sort((a, b) => a - b)) {
    if (p - prev > 1) out.push('…');
    out.push(p);
    prev = p;
  }
  return out;
}

export default function TapHistory() {
  const [source, setSource] = useState('');
  const [days, setDays] = useState(30);
  const [items, setItems] = useState([]);
  const [perDay, setPerDay] = useState([]);
  const [bySource, setBySource] = useState({ nfc: 0, qr: 0, link: 0 });
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [page, setPage] = useState(1);
  const [pages, setPages] = useState(1);
  const listRef = useRef(null);
  const [first, setFirst] = useState(true); // true until the first load finishes
  const [error, setError] = useState('');

  // Changing the filter or the range goes back to page 1.
  useEffect(() => {
    setPage(1);
  }, [source, days]);

  useEffect(() => {
    let off = false;
    setLoading(true);
    setError('');
    const q = new URLSearchParams({ days: String(days), page: String(page), pageSize: String(PAGE) });
    if (source) q.set('source', source);
    api
      .getTapHistory(q.toString())
      .then((r) => {
        if (off) return;
        setItems(r.items);
        setPerDay(r.perDay);
        setTotal(r.total);
        setPages(r.pages || 1);
        setBySource(r.bySource || { nfc: 0, qr: 0, link: 0 });
      })
      .catch((e) => !off && setError(e.message || 'Could not load history'))
      .finally(() => {
        if (off) return;
        setLoading(false);
        setFirst(false);
      });
    return () => {
      off = true;
    };
  }, [source, days, page]);

  // After clicking a page button, bring the top of the list back into view.
  function goTo(p) {
    setPage(p);
    listRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  const bars = useMemo(() => buildBars(perDay, days), [perDay, days]);
  const peak = Math.max(1, ...bars.map((b) => b.count));
  const groups = useMemo(() => {
    const g = [];
    for (const it of items) {
      const h = dayHeading(it.at);
      if (!g.length || g[g.length - 1].heading !== h) g.push({ heading: h, rows: [] });
      g[g.length - 1].rows.push(it);
    }
    return g;
  }, [items]);
  const rangeTotal = bySource.nfc + bySource.qr + bySource.link;
  const rangeLabel = RANGES.find((r) => r.days === days).label.toLowerCase();

  return (
    <div className="tap-history">
      <Link to="/dashboard" className="th-back">← Back to dashboard</Link>
      <header className="th-head">
        <h1 className="page-title">Tap history</h1>
        <p className="subtitle">See when and how people opened your profile. History starts from the day this page went live.</p>
      </header>

      <div className="th-range" role="group" aria-label="Time range">
        {RANGES.map((r) => (
          <button key={r.days} type="button" className={`th-chip${days === r.days ? ' on' : ''}`} aria-pressed={days === r.days} onClick={() => setDays(r.days)}>{r.label}</button>
        ))}
      </div>

      <div className="th-tiles">
        {Object.entries(SOURCES).map(([key, s]) => (
          <button key={key} type="button" className={`th-tile ${key}${source === key ? ' on' : ''}`} aria-pressed={source === key} onClick={() => setSource(source === key ? '' : key)}>
            <span className="th-tile-icon"><Icon path={s.icon} /></span>
            <span className="th-tile-num">{bySource[key]}</span>
            <span className="th-tile-label">{s.plural}</span>
          </button>
        ))}
      </div>
      <p className="th-filter-note">
        {source ? (
          <>Showing only <strong>{SOURCES[source].plural.toLowerCase()}</strong>. <button type="button" className="th-link" onClick={() => setSource('')}>Show all</button></>
        ) : (
          'Tap a box above to see only that kind of open.'
        )}
      </p>

      {error && <p className="error">{error}</p>}
      {first && loading ? (
        <p className="subtitle">Loading…</p>
      ) : (
        <>
          <section className="th-panel">
            <div className="th-panel-head">
              <h2>Opens per {days <= 30 ? 'day' : 'month'}</h2>
              <span>{rangeTotal} {rangeTotal === 1 ? 'open' : 'opens'} in the {rangeLabel}</span>
            </div>
            <div className="th-chart">
              <div className="th-axis"><span>{peak}</span><span>0</span></div>
              <div className="th-bars">
                {bars.map((b) => (
                  <div key={b.key} className="th-col" title={`${b.label}: ${b.count} ${b.count === 1 ? 'open' : 'opens'}`}>
                    <div className={`th-bar${b.count ? '' : ' zero'}`} style={{ height: `${b.count ? Math.max(8, (b.count / peak) * 100) : 3}%` }} />
                  </div>
                ))}
              </div>
            </div>
            <div className="th-dates"><span>{bars[0]?.label}</span><span>{bars[bars.length - 1]?.label}</span></div>
          </section>

          <section ref={listRef} className={`th-panel${loading ? ' th-busy' : ''}`}>
            <div className="th-panel-head">
              <h2>Every open</h2>
              <span>{total} {source ? SOURCES[source].plural.toLowerCase() : 'in total'}</span>
            </div>
            {items.length === 0 ? (
              <div className="th-empty">
                <strong>Nothing here yet</strong>
                <span>When someone taps your card, scans your QR or opens your link, it will show up here with the time and device.</span>
              </div>
            ) : (
              groups.map((g) => (
                <div key={g.heading} className="th-group">
                  <h3>{g.heading}</h3>
                  <ul className="th-list">
                    {g.rows.map((it) => (
                      <li key={it.at + it.source + (it.cardNumber ?? '')} className="th-row">
                        <span className={`th-ico ${it.source}`}><Icon path={SOURCES[it.source].icon} /></span>
                        <span className="th-text">
                          <strong>{SOURCES[it.source].label}{it.cardNumber ? ` · Card #${it.cardNumber}` : ''}</strong>
                          <small>{DEVICE_LABEL[it.device] || 'Other device'}</small>
                        </span>
                        <time className="th-time" dateTime={it.at}>{timeOf(it.at)}</time>
                      </li>
                    ))}
                  </ul>
                </div>
              ))
            )}
            {pages > 1 && (
              <nav className="th-pager" aria-label="Pages">
                <span className="th-pager-info">Showing {(page - 1) * PAGE + 1}–{(page - 1) * PAGE + items.length} of {total}</span>
                <div className="th-pager-btns">
                  <button type="button" className="th-chip" disabled={page <= 1 || loading} onClick={() => goTo(page - 1)}>‹ Previous</button>
                  {pageList(page, pages).map((p, i) =>
                    p === '…' ? (
                      <span key={'e' + i} className="th-gap">…</span>
                    ) : (
                      <button key={p} type="button" className={`th-chip th-num${p === page ? ' on' : ''}`} aria-current={p === page ? 'page' : undefined} disabled={loading} onClick={() => goTo(p)}>{p}</button>
                    )
                  )}
                  <button type="button" className="th-chip" disabled={page >= pages || loading} onClick={() => goTo(page + 1)}>Next ›</button>
                </div>
              </nav>
            )}
          </section>
        </>
      )}
    </div>
  );
}
