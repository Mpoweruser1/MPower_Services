// website/pages/Verify.jsx — NEW (5-12-2026). Public page behind the "VERIFY AT" link printed on
// audited printouts. Shows whether MPower recorded that print. It reads through the database
// function verify_print, which returns only the school name, document type, module, report id,
// print time and record count — never who printed it or any record contents.
import React, { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { supabase } from '../../lib/supabaseClient';

const S = {
  page: { fontFamily: "'Inter', -apple-system, sans-serif", background: '#1C1C1E', minHeight: '100vh', color: '#fff', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 20 },
  card: { background: '#161618', border: '1px solid rgba(255,255,255,0.07)', borderRadius: 12, padding: 24, width: '100%', maxWidth: 460 },
  label: { fontSize: 11, color: 'rgba(255,255,255,0.35)', letterSpacing: '1.5px', textTransform: 'uppercase', margin: '0 0 4px' },
  value: { fontSize: 14, color: '#fff', margin: '0 0 14px' },
};

const TOKEN_RE = /^[0-9a-f]{16}$/i;

export default function Verify() {
  const [params] = useSearchParams();
  const token = (params.get('token') || '').trim();
  const [state, setState] = useState('loading'); // loading | found | missing | invalid | error
  const [info, setInfo] = useState(null);

  useEffect(() => {
    if (!TOKEN_RE.test(token)) { setState('invalid'); return; }
    let cancelled = false;
    (async () => {
      const { data, error } = await supabase.rpc('verify_print', { p_token: token });
      if (cancelled) return;
      if (error) { console.error('Print verification failed:', error); setState('error'); return; }
      if (data?.found) { setInfo(data); setState('found'); } else { setState('missing'); }
    })();
    return () => { cancelled = true; };
  }, [token]);

  const when = info?.printed_at
    ? new Date(info.printed_at).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', dateStyle: 'medium', timeStyle: 'short' })
    : '';

  return (
    <div style={S.page}>
      <style>{`@import url('https://fonts.googleapis.com/css2?family=Inter:wght@300;400;500;600;700&display=swap');`}</style>
      <div style={S.card}>
        <p style={{ ...S.label, marginBottom: 8 }}>MPower · Print verification</p>

        {state === 'loading' && <p style={{ fontSize: 14, color: 'rgba(255,255,255,0.5)' }}>Checking…</p>}

        {state === 'found' && (
          <>
            <div style={{ background: 'rgba(106,170,144,0.08)', border: '1px solid rgba(106,170,144,0.25)', borderRadius: 10, padding: '10px 14px', marginBottom: 18 }}>
              <p style={{ margin: 0, fontSize: 14, fontWeight: 600, color: '#6AAA90' }}>✓ This printout is recorded by MPower</p>
            </div>
            {info.is_demo_data && (
              <div style={{ background: 'rgba(232,160,32,0.08)', border: '1px solid rgba(232,160,32,0.25)', borderRadius: 10, padding: '10px 14px', marginBottom: 18 }}>
                <p style={{ margin: 0, fontSize: 13, color: '#E8A020' }}>This was printed with sample data for demonstration.</p>
              </div>
            )}
            <p style={S.label}>Organisation</p><p style={S.value}>{info.organisation || '—'}</p>
            <p style={S.label}>Document</p><p style={S.value}>{info.document_type || '—'}</p>
            <p style={S.label}>Module</p><p style={S.value}>{info.module || '—'}</p>
            <p style={S.label}>Report ID</p><p style={S.value}>{info.report_id || '—'}</p>
            <p style={S.label}>Printed on</p><p style={S.value}>{when}</p>
            <p style={S.label}>Records</p><p style={S.value}>{info.record_count ?? '—'}</p>
            <p style={{ fontSize: 12, color: 'rgba(255,255,255,0.3)', margin: '6px 0 0' }}>
              Compare these details with the printout. If any detail differs, do not rely on the paper.
            </p>
          </>
        )}

        {state === 'missing' && (
          <div style={{ background: 'rgba(224,90,90,0.08)', border: '1px solid rgba(224,90,90,0.2)', borderRadius: 10, padding: '12px 14px' }}>
            <p style={{ margin: 0, fontSize: 14, fontWeight: 600, color: '#E05A5A' }}>⚠️ No MPower record found for this code</p>
            <p style={{ margin: '6px 0 0', fontSize: 12, color: 'rgba(255,255,255,0.5)' }}>Check that the code was typed exactly as printed. If it was, this document may not be genuine.</p>
          </div>
        )}

        {state === 'invalid' && (
          <div style={{ background: 'rgba(224,90,90,0.08)', border: '1px solid rgba(224,90,90,0.2)', borderRadius: 10, padding: '12px 14px' }}>
            <p style={{ margin: 0, fontSize: 14, color: '#E05A5A' }}>The verification code is missing or not in the right form (16 letters and digits).</p>
          </div>
        )}

        {state === 'error' && (
          <div style={{ background: 'rgba(224,90,90,0.08)', border: '1px solid rgba(224,90,90,0.2)', borderRadius: 10, padding: '12px 14px' }}>
            <p style={{ margin: 0, fontSize: 14, color: '#E05A5A' }}>Could not check right now. Please try again in a moment.</p>
          </div>
        )}
      </div>
    </div>
  );
}
