// school/StudentImport.jsx — NEW
// "Import from spreadsheet" tab of the Student Admission page.
// Download template -> choose file -> preview (nothing saved) -> Import.
// The database function checks every row again and saves all or nothing.
import React, { useState, useRef } from 'react';
import { Link } from 'react-router-dom';
import { supabase } from '../lib/supabaseClient';
import { useTenant } from '../context/TenantContext';
import {
  MAX_ROWS, MAX_FILE_BYTES, buildTemplateBlob, readFileRows, findHeaders,
  extractRows, checkAll, toServerRows,
} from './studentImportLogic';

const S = {
  card: { background: '#161618', border: '1px solid rgba(255,255,255,0.07)', borderRadius: 12, padding: 20, marginBottom: 16 },
  label: { fontSize: 11, color: 'rgba(255,255,255,0.3)', letterSpacing: '2px', textTransform: 'uppercase', marginBottom: 14 },
  text: { fontSize: 13, color: 'rgba(255,255,255,0.6)', lineHeight: 1.7, margin: '0 0 8px' },
  primary: (off) => ({ padding: '12px 18px', border: 'none', borderRadius: 10, background: off ? 'rgba(255,255,255,0.08)' : '#E8A020', color: off ? 'rgba(255,255,255,0.3)' : '#111113', fontSize: 14, fontWeight: 700, cursor: off ? 'not-allowed' : 'pointer', fontFamily: 'inherit' }),
  secondary: { padding: '12px 18px', border: '1px solid rgba(255,255,255,0.12)', borderRadius: 10, background: 'transparent', color: 'rgba(255,255,255,0.7)', fontSize: 14, fontWeight: 600, cursor: 'pointer', fontFamily: 'inherit' },
  errBox: { background: 'rgba(224,90,90,0.08)', border: '1px solid rgba(224,90,90,0.2)', borderRadius: 10, padding: '12px 14px', marginBottom: 16, fontSize: 13, color: '#E05A5A', lineHeight: 1.6 },
};

export default function StudentImport({ classes, classesLoaded }) {
  const { tenant } = useTenant();
  const fileRef = useRef(null);

  const [busy, setBusy]         = useState(false);
  const [message, setMessage]   = useState('');
  const [fileName, setFileName] = useState('');
  const [rows, setRows]         = useState(null);      // checked rows, null = no file yet
  const [importing, setImporting] = useState(false);
  const [serverErrors, setServerErrors] = useState([]);
  const [serverMessage, setServerMessage] = useState('');
  const [doneCount, setDoneCount] = useState(null);

  const classNames = classes.map((c) => c.class_name);
  const isPrincipal = tenant?.role === 'principal';

  function resetAll() {
    setRows(null); setFileName(''); setMessage(''); setServerErrors([]); setServerMessage(''); setDoneCount(null);
    if (fileRef.current) fileRef.current.value = '';
  }

  async function downloadTemplate() {
    setMessage('');
    try {
      const blob = await buildTemplateBlob(classNames);
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = 'MPower_student_import_template.xlsx';
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
    } catch (e) {
      console.error('Template download failed:', e);
      setMessage('Could not create the template. Please try again.');
    }
  }

  async function onFile(e) {
    const file = e.target.files?.[0];
    if (!file) return;
    setMessage(''); setServerErrors([]); setServerMessage(''); setRows(null); setDoneCount(null);
    if (file.size > MAX_FILE_BYTES) { setMessage('This file is too large (2 MB at most).'); return; }
    setBusy(true);
    try {
      const raw = await readFileRows(file);
      const head = findHeaders(raw);
      if (!head) {
        setMessage('We could not find the column headings. Please use the template and keep its first row.');
        setBusy(false); return;
      }
      if (head.missing.length) {
        setMessage(`These required columns are missing: ${head.missing.join(', ')}. Please use the template.`);
        setBusy(false); return;
      }
      const extracted = extractRows(raw, head.headerIndex, head.colMap);
      if (extracted.length === 0) { setMessage('The file has no student rows.'); setBusy(false); return; }
      if (extracted.length > MAX_ROWS) {
        setMessage(`The file has ${extracted.length} students. At most ${MAX_ROWS} per file. Please split it into two files.`);
        setBusy(false); return;
      }
      setFileName(file.name);
      setRows(checkAll(extracted, classNames));
    } catch (err) {
      console.error('Reading import file failed:', err);
      setMessage(err?.message?.startsWith('Please choose') ? err.message : 'We could not read this file. Save it as .xlsx or .csv and try again.');
    }
    setBusy(false);
  }

  async function runImport() {
    if (!rows) return;
    setImporting(true); setServerErrors([]); setServerMessage('');
    const { data, error } = await supabase.rpc('import_students', { p_rows: toServerRows(rows) });
    setImporting(false);
    if (error || !data) {
      console.error('import_students failed:', error);
      setServerMessage('Could not import right now. Nothing was saved. Please try again.');
      return;
    }
    if (data.ok) { setDoneCount(data.inserted); setRows(null); return; }
    setServerMessage(data.error || 'Nothing was saved.');
    setServerErrors(Array.isArray(data.errors) ? data.errors : []);
  }

  // ── Done ─────────────────────────────────────────────────────
  if (doneCount !== null) {
    return (
      <div>
        <div style={{ background: 'rgba(106,170,144,0.08)', border: '1px solid rgba(106,170,144,0.25)', borderRadius: 12, padding: 20, marginBottom: 16 }}>
          <p style={{ margin: '0 0 4px', fontSize: 20, fontWeight: 700, color: '#6AAA90' }}>✓ {doneCount} student{doneCount === 1 ? '' : 's'} imported</p>
          <p style={{ margin: 0, fontSize: 13, color: 'rgba(255,255,255,0.5)', lineHeight: 1.6 }}>
            Each student has a student ID. Fees are not created by the import. Open Fee Structure and press
            "Update dues" on each fee — that bills all your students, including these, in one click per fee.
          </p>
        </div>
        <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
          <button onClick={resetAll} style={S.secondary}>Import another file</button>
          <Link to="/school/fee-structure" style={{ ...S.secondary, textDecoration: 'none' }}>💰 Fee Structure</Link>
          <Link to="/school/attendance" style={{ ...S.secondary, textDecoration: 'none' }}>✅ Mark attendance</Link>
          <Link to="/school/dashboard" style={{ ...S.secondary, textDecoration: 'none' }}>🏠 Dashboard</Link>
        </div>
      </div>
    );
  }

  if (!isPrincipal) {
    return (
      <div style={S.card}>
        <p style={{ ...S.text, margin: 0 }}>🔒 Only the Principal account can import students.</p>
      </div>
    );
  }

  const problems = rows ? rows.filter((r) => r.errors.length > 0) : [];
  const okRows   = rows ? rows.filter((r) => r.errors.length === 0) : [];

  return (
    <div>
      {message && <div style={S.errBox}>⚠️ {message}</div>}

      {/* Steps */}
      <div style={S.card}>
        <p style={S.label}>Import from spreadsheet</p>
        <p style={S.text}>
          <b style={{ color: '#E8A020' }}>1.</b> Download the template (it lists your class names).<br />
          <b style={{ color: '#E8A020' }}>2.</b> Fill one student per row. Orange headings are required.<br />
          <b style={{ color: '#E8A020' }}>3.</b> Choose the file. You will see a preview — nothing is saved until you press Import.
        </p>
        <p style={{ ...S.text, fontSize: 12, color: 'rgba(255,255,255,0.4)' }}>
          Up to {MAX_ROWS} students per file. Fees are not created by the import, and no WhatsApp message is sent.
        </p>

        {classesLoaded && classes.length === 0 && (
          <div style={{ background: 'rgba(232,160,32,0.06)', border: '1px solid rgba(232,160,32,0.15)', borderRadius: 10, padding: '12px 14px', margin: '12px 0', fontSize: 12, color: 'rgba(255,255,255,0.5)', lineHeight: 1.6 }}>
            <span style={{ color: '#E8A020', fontWeight: 500 }}>No classes created yet.</span>{' '}
            Create your classes first, because every student must be placed in a class.{' '}
            <Link to="/portal/setup" style={{ color: '#E8A020', textDecoration: 'none', fontWeight: 500 }}>Open setup wizard →</Link>
          </div>
        )}

        <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', marginTop: 12 }}>
          <button onClick={downloadTemplate} style={S.secondary}>⬇ Download template</button>
          <button
            onClick={() => fileRef.current?.click()}
            disabled={busy || !classesLoaded}
            style={S.primary(busy || !classesLoaded)}
          >
            {busy ? 'Reading file...' : '📂 Choose file (.xlsx or .csv)'}
          </button>
          <input
            ref={fileRef} type="file" id="student-import-file" name="student-import-file"
            accept=".xlsx,.csv" onChange={onFile} style={{ display: 'none' }}
          />
        </div>
      </div>

      {/* Preview */}
      {rows && (
        <div style={S.card}>
          <p style={S.label}>Preview · {fileName}</p>
          <p style={{ ...S.text, color: '#fff' }}>
            {rows.length} student{rows.length === 1 ? '' : 's'} found ·{' '}
            <span style={{ color: '#6AAA90' }}>{okRows.length} ready</span>
            {problems.length > 0 && <> · <span style={{ color: '#E05A5A' }}>{problems.length} with problems</span></>}
          </p>

          {serverMessage && (
            <div style={S.errBox}>
              ⚠️ {serverMessage}
              {serverErrors.length > 0 && (
                <div style={{ marginTop: 8, fontSize: 12 }}>
                  {serverErrors.slice(0, 50).map((e, i) => (
                    <div key={i}>Row {e.row} · {e.field} — {e.message}</div>
                  ))}
                  {serverErrors.length > 50 && <div>…and {serverErrors.length - 50} more</div>}
                </div>
              )}
            </div>
          )}

          {problems.length > 0 && (
            <div style={{ background: 'rgba(224,90,90,0.06)', border: '1px solid rgba(224,90,90,0.18)', borderRadius: 10, padding: '12px 14px', marginBottom: 14, fontSize: 12, color: 'rgba(255,255,255,0.7)', lineHeight: 1.7 }}>
              <p style={{ margin: '0 0 6px', color: '#E05A5A', fontWeight: 600 }}>
                Fix these in your file, then choose it again:
              </p>
              {problems.slice(0, 100).map((r) => (
                <div key={r.row} style={{ marginBottom: 4 }}>
                  <b>Row {r.row}</b>{r.data.full_name ? ` (${r.data.full_name})` : ''}:{' '}
                  {r.errors.map((e) => `${e.field} — ${e.message}`).join(' · ')}
                </div>
              ))}
              {problems.length > 100 && <div>…and {problems.length - 100} more rows with problems</div>}
            </div>
          )}

          {okRows.length > 0 && (
            <div style={{ overflowX: 'auto', marginBottom: 14 }}>
              <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12, color: 'rgba(255,255,255,0.7)' }}>
                <thead>
                  <tr style={{ textAlign: 'left', color: 'rgba(255,255,255,0.35)' }}>
                    <th style={{ padding: '6px 8px' }}>Row</th>
                    <th style={{ padding: '6px 8px' }}>Name</th>
                    <th style={{ padding: '6px 8px' }}>Adm. no.</th>
                    <th style={{ padding: '6px 8px' }}>Class</th>
                    <th style={{ padding: '6px 8px' }}>Date of birth</th>
                    <th style={{ padding: '6px 8px' }}>Phone</th>
                  </tr>
                </thead>
                <tbody>
                  {okRows.slice(0, 8).map((r) => (
                    <tr key={r.row} style={{ borderTop: '1px solid rgba(255,255,255,0.05)' }}>
                      <td style={{ padding: '6px 8px' }}>{r.row}</td>
                      <td style={{ padding: '6px 8px', color: '#6AAA90' }}>{r.data.full_name}</td>
                      <td style={{ padding: '6px 8px' }}>{r.data.admission_no}</td>
                      <td style={{ padding: '6px 8px' }}>{r.data.class_name}</td>
                      <td style={{ padding: '6px 8px' }}>{r.data.dob}</td>
                      <td style={{ padding: '6px 8px' }}>{r.data.parent_phone}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              {okRows.length > 8 && (
                <p style={{ fontSize: 11, color: 'rgba(255,255,255,0.3)', margin: '6px 8px 0' }}>
                  …and {okRows.length - 8} more ready rows
                </p>
              )}
            </div>
          )}

          <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
            <button
              onClick={runImport}
              disabled={importing || problems.length > 0}
              style={S.primary(importing || problems.length > 0)}
            >
              {importing ? 'Importing...' : `Import ${rows.length} student${rows.length === 1 ? '' : 's'} →`}
            </button>
            <button onClick={resetAll} disabled={importing} style={S.secondary}>Choose another file</button>
          </div>
          {problems.length > 0 && (
            <p style={{ fontSize: 12, color: 'rgba(255,255,255,0.3)', margin: '10px 0 0' }}>
              Import is available once every row is correct. Nothing is saved until then.
            </p>
          )}
        </div>
      )}
    </div>
  );
}
