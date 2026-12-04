// shared/ReportPicker.jsx — NEW (Reports layout, 4-12-2026)
//
// A tidy report list for ANY module (School now; Hospital, CTS and others can adopt it
// later). It only draws the list: it knows nothing about Supabase, tenants or how a report
// runs. The screen that uses it keeps all of that.
//
//   tabs        [{ key, label, categories: ['attendance', 'academics'] }]   3 or 4 tabs work best
//   categories  [{ key, label }]   sub-headings, shown inside a tab only when it holds 2+ categories
//   reports     [{ id, name, icon, category, tier?, link? }]
//   isLocked(report)      -> true when the report is not available (shows the lock, not clickable)
//   runningId             -> id of the report that is running now (shows "Running...")
//   highlightId           -> id to outline in gold (the open report, or the last one run)
//   onSelect(report)      -> the person tapped a report
//   renderPanel(report)   -> element to show directly UNDER that report (its filters), or null
//   storageKey            -> remembers the last tab used, per module (optional)
import React, { useState, useEffect, useRef } from 'react';

export default function ReportPicker({
  tabs, categories = [], reports, isLocked, runningId, highlightId,
  onSelect, renderPanel, storageKey,
}) {
  const [tabKey, setTabKey] = useState(() => {
    let saved = null;
    try { if (storageKey) saved = window.localStorage.getItem(`reportTab:${storageKey}`); } catch (e) { /* private mode: ignore */ }
    return tabs.some((t) => t.key === saved) ? saved : tabs[0]?.key;
  });
  const openRowRef = useRef(null);

  function pickTab(k) {
    setTabKey(k);
    try { if (storageKey) window.localStorage.setItem(`reportTab:${storageKey}`, k); } catch (e) { /* ignore */ }
  }

  // Bring the tapped report's filters into view (they open right under it).
  const openId = reports.find((r) => renderPanel && renderPanel(r))?.id;
  useEffect(() => {
    if (openId && openRowRef.current && openRowRef.current.scrollIntoView) {
      openRowRef.current.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    }
  }, [openId]);

  const tab = tabs.find((t) => t.key === tabKey) || tabs[0];
  const tabCats = (tab?.categories || []).map((ck) => categories.find((c) => c.key === ck) || { key: ck, label: ck });
  const showHeadings = tabCats.length > 1;

  function row(report) {
    const locked = !!isLocked(report);
    const running = runningId === report.id;
    const busy = !!runningId;
    const panel = renderPanel ? renderPanel(report) : null;
    const isHighlighted = highlightId === report.id || !!panel;
    const activate = () => { if (locked || busy) return; onSelect(report); };
    return (
      <div key={report.id} ref={panel ? openRowRef : null}>
        <div role="button" tabIndex={locked ? -1 : 0} aria-disabled={locked || busy}
          onClick={activate}
          onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); activate(); } }}
          style={{
            display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10,
            padding: '14px 16px', background: '#161618',
            border: `1px solid ${isHighlighted ? 'rgba(232,160,32,0.3)' : 'rgba(255,255,255,0.07)'}`,
            borderRadius: panel ? '10px 10px 0 0' : 10, marginBottom: panel ? 0 : 8,
            cursor: locked || busy ? 'not-allowed' : 'pointer', opacity: locked ? 0.4 : 1,
          }}>
          <div style={{ display: 'flex', gap: 12, alignItems: 'center', minWidth: 0 }}>
            <span style={{ fontSize: 20 }}>{report.icon}</span>
            <span style={{ fontSize: 13, color: '#fff', fontWeight: 500 }}>{report.name}</span>
          </div>
          <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexShrink: 0 }}>
            {locked && (
              <span style={{ fontSize: 10, padding: '2px 8px', borderRadius: 10, background: 'rgba(232,160,32,0.12)', color: '#E8A020' }}>
                🔒 {report.tier}
              </span>
            )}
            {running && <span style={{ fontSize: 11, color: 'rgba(255,255,255,0.4)' }}>Running...</span>}
            {!locked && !running && (
              <span style={{ fontSize: 12, color: '#E8A020' }}>{panel ? 'Close ✕' : (report.link ? 'Open →' : 'Run →')}</span>
            )}
          </div>
        </div>
        {panel && <div style={{ marginBottom: 8 }}>{panel}</div>}
      </div>
    );
  }

  return (
    <div>
      <div role="tablist" aria-label="Report groups" style={{ display: 'flex', flexWrap: 'wrap', gap: 8, marginBottom: 16 }}>
        {tabs.map((t) => {
          const count = reports.filter((r) => t.categories.includes(r.category)).length;
          const active = t.key === tab?.key;
          return (
            <button key={t.key} role="tab" aria-selected={active} onClick={() => pickTab(t.key)}
              style={{
                padding: '8px 16px', fontSize: 13, borderRadius: 20, cursor: 'pointer', fontFamily: 'inherit',
                border: active ? 'none' : '1px solid rgba(255,255,255,0.1)',
                background: active ? '#E8A020' : 'transparent',
                color: active ? '#111113' : 'rgba(255,255,255,0.5)', fontWeight: active ? 600 : 400,
              }}>
              {t.label} <span style={{ opacity: 0.6, fontWeight: 400 }}>· {count}</span>
            </button>
          );
        })}
      </div>

      {tabCats.map((cat) => {
        const list = reports.filter((r) => r.category === cat.key);
        if (list.length === 0) return null;
        return (
          <div key={cat.key} style={{ marginBottom: 18 }}>
            {showHeadings && (
              <p style={{ fontSize: 11, color: 'rgba(255,255,255,0.35)', letterSpacing: '1.5px', textTransform: 'uppercase', margin: '0 0 8px', paddingLeft: 2 }}>
                {cat.label}
              </p>
            )}
            {list.map(row)}
          </div>
        );
      })}
    </div>
  );
}
