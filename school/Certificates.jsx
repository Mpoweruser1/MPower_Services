// school/Certificates.jsx — FINAL (Supabase wired)
import React, { useState } from 'react';
import { supabase } from '../lib/supabaseClient';
import { useTenant } from '../context/TenantContext';
import SchoolNav from '../shared/SchoolNav';
import BugReporter from '../shared/BugReporter';
import { istToday, tenantAcademicYear } from '../shared/schoolDates';

const CERT_TYPES = [
  { code: 'bonafide',  label: 'Bonafide Certificate',  labelTe: 'నిజమైన ధృవపత్రం' },
  { code: 'study',     label: 'Study Certificate',      labelTe: 'అధ్యయన ధృవపత్రం' },
  { code: 'character', label: 'Character Certificate',  labelTe: 'ప్రవర్తన ధృవపత్రం' },
  { code: 'conduct',   label: 'Conduct Certificate',    labelTe: 'నడవడిక ధృవపత్రం' },
];

const S = {
  page: { fontFamily: "'Inter', -apple-system, sans-serif", background: '#1C1C1E', minHeight: '100vh', color: '#fff', paddingBottom: 100 },
  inner: { maxWidth: 680, margin: '0 auto', padding: '24px 20px' },
  card: { background: '#161618', border: '1px solid rgba(255,255,255,0.07)', borderRadius: 12, padding: 18, marginBottom: 12 },
  input: (err) => ({ width: '100%', padding: '10px 14px', background: '#111113', border: `1px solid ${err ? '#E05A5A' : 'rgba(255,255,255,0.1)'}`, borderRadius: 8, fontSize: 14, color: '#fff', outline: 'none', boxSizing: 'border-box', fontFamily: 'inherit' }),
  label: { fontSize: 12, color: 'rgba(255,255,255,0.6)', letterSpacing: '1.5px', textTransform: 'uppercase', marginBottom: 6, display: 'block' },
};

function certBody(type, student, orgName, startYear) {
  const name    = student.full_name;
  const cls     = student.classes?.class_name || '—';
  const section = student.section || '';
  const dob     = student.dob ? new Date(student.dob).toLocaleDateString('en-IN', { day: 'numeric', month: 'long', year: 'numeric' }) : '—';
  // The school year as the school itself defines it (not the calendar year).
  const year    = startYear;

  switch (type) {
    case 'bonafide':
      return `This is to certify that ${name}, Date of Birth ${dob}, is a bonafide student of this school and is studying in Class ${cls}${section ? `-${section}` : ''} during the academic year ${year}–${year + 1}.`;
    case 'study':
      return `This is to certify that ${name} has studied in ${orgName} from the academic year ${year - 1}–${year} and is currently studying in Class ${cls}${section ? `-${section}` : ''} during the academic year ${year}–${year + 1}.`;
    case 'character':
      return `This is to certify that ${name}, a student of Class ${cls}${section ? `-${section}` : ''}, bears a good moral character to the best of our knowledge during their time at this institution.`;
    case 'conduct':
      return `This is to certify that the conduct of ${name}, studying in Class ${cls}${section ? `-${section}` : ''}, has been Good during the academic year ${year}–${year + 1}.`;
    default:
      return '';
  }
}

export default function Certificates() {
  const { tenant } = useTenant();
  const [certType, setCertType]         = useState('bonafide');
  const [searchQuery, setSearchQuery]   = useState('');
  const [searchResults, setSearchResults] = useState([]);
  const [searching, setSearching]       = useState(false);
  const [student, setStudent]           = useState(null);
  const [issuing, setIssuing]           = useState(false);
  const [issuedCert, setIssuedCert]     = useState(null);
  const [error, setError]               = useState('');

  async function searchStudents(q) {
    setSearchQuery(q);
    if (q.trim().length < 2) { setSearchResults([]); return; }
    setSearching(true);
    const { data } = await supabase
      .from('students')
      .select('id, full_name, sid, dob, section, father_name, classes(class_name)')
      .eq('app_id', tenant.appId)
      .eq('status', 'active')
      .or(`full_name.ilike.%${q}%,sid.ilike.%${q}%`)
      .limit(8);
    setSearchResults(data || []);
    setSearching(false);
  }

  function selectStudent(s) {
    setStudent(s);
    setSearchResults([]);
    setSearchQuery('');
    setIssuedCert(null);
    setError('');
  }

  const schoolAddressLine = [tenant?.address, tenant?.city, tenant?.district, tenant?.pincode].filter(Boolean).join(', ');
  const schoolPhone = tenant?.businessPhone || '';

  async function issueCertificate() {
    setError('');
    if (!student) { setError('Select a student first.'); return; }
    setIssuing(true);

    // The certificate number is assigned by the database when the row is
    // saved (per school, no two can clash). The value sent here is only a
    // placeholder; the real number comes back in the saved row.
    const certNo = 'pending';

    // Real columns are id, student_id, cert_type, cert_no, issue_date
    // (a date, NOT NULL), issued_by, created_at, and body_text (added in
    // Round E5). The exact wording printed is now saved with the
    // certificate, so a later reprint or check shows what was issued and
    // not wording rebuilt from today's student record.
    const bodyTextForDisplay = certBody(certType, student, tenant.orgName, tenantAcademicYear(tenant).startYear);

    const { data: cert, error: certErr } = await supabase
      .from('certificates')
      .insert({
        student_id:  student.id,
        cert_type:   certType,
        cert_no:     certNo,
        issue_date:  istToday(),
        issued_by:   tenant.userRowId,
        body_text:   bodyTextForDisplay,
      })
      .select()
      .single();

    if (certErr) {
      console.error('Certificate issue failed:', certErr);
      setError(certErr.message || 'Failed to issue certificate. Please try again.');
      setIssuing(false);
      return;
    }

    setIssuedCert({
      ...cert,
      student,
      body_text: cert.body_text || bodyTextForDisplay,
      certTypeLabel: CERT_TYPES.find((c) => c.code === certType)?.label,
      orgName: tenant.orgName,
      principalName: tenant.fullName,
    });
    setIssuing(false);
  }

  return (
    <div className="cert-page" style={S.page}>
      <style>{`
        @import url('https://fonts.googleapis.com/css2?family=Inter:wght@300;400;500;600;700&display=swap');
        @media print {
          .no-print { display: none !important; }
          @page { size: A4 portrait; margin: 15mm 18mm; }
          html, body { height: auto !important; background: #fff !important; }
          .cert-page { min-height: 0 !important; padding-bottom: 0 !important; background: #fff !important; }
          .cert-page .cert-inner { max-width: none !important; padding: 0 !important; }
          .cert-page .cert-doc { padding: 0 !important; border-radius: 0 !important; }
        }
      `}</style>

      <div className="cert-inner" style={S.inner}>
        <div className="no-print" style={{ marginBottom: 24 }}>
          <p style={{ fontSize: 12, color: 'rgba(255,255,255,0.6)', letterSpacing: '2px', textTransform: 'uppercase', marginBottom: 4 }}>
            Certificates · సర్టిఫికెట్లు
          </p>
          <h1 style={{ fontSize: 22, fontWeight: 600, color: '#fff', margin: 0 }}>Issue Certificate</h1>
        </div>

        {!issuedCert ? (
          <>
            {/* Certificate type */}
            <div style={S.card}>
              <p style={{ fontSize: 12, color: 'rgba(255,255,255,0.6)', letterSpacing: '2px', textTransform: 'uppercase', marginBottom: 14 }}>Certificate type</p>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
                {CERT_TYPES.map((ct) => (
                  <button key={ct.code} onClick={() => setCertType(ct.code)}
                    style={{ padding: '12px 10px', borderRadius: 8, border: `1px solid ${certType === ct.code ? 'rgba(232,160,32,0.4)' : 'rgba(255,255,255,0.08)'}`, background: certType === ct.code ? 'rgba(232,160,32,0.08)' : '#111113', cursor: 'pointer', textAlign: 'left', fontFamily: 'inherit' }}>
                    <p style={{ margin: 0, fontSize: 13, fontWeight: certType === ct.code ? 600 : 400, color: certType === ct.code ? '#E8A020' : '#fff' }}>{ct.label}</p>
                    <p style={{ margin: '2px 0 0', fontSize: 12, color: 'rgba(255,255,255,0.6)' }}>{ct.labelTe}</p>
                  </button>
                ))}
              </div>
            </div>

            {/* Student search */}
            {!student ? (
              <div style={S.card}>
                <label htmlFor="cert-search-query" style={S.label}>Search student</label>
                <input id="cert-search-query" name="cert-search-query"
                  value={searchQuery}
                  onChange={(e) => searchStudents(e.target.value)}
                  placeholder="Name or SID..."
                  style={S.input(false)}
                  autoFocus
                />
                {searching && <p style={{ fontSize: 12, color: 'rgba(255,255,255,0.6)', marginTop: 8 }}>Searching...</p>}
                {searchResults.length > 0 && (
                  <div style={{ marginTop: 8, border: '1px solid rgba(255,255,255,0.1)', borderRadius: 8, overflow: 'hidden' }}>
                    {searchResults.map((s) => (
                      <div key={s.id} onClick={() => selectStudent(s)}
                        style={{ padding: '11px 14px', cursor: 'pointer', borderBottom: '1px solid rgba(255,255,255,0.05)', background: '#111113' }}>
                        <p style={{ margin: 0, fontSize: 13, fontWeight: 500, color: '#fff' }}>{s.full_name}</p>
                        <p style={{ margin: '2px 0 0', fontSize: 12, color: 'rgba(255,255,255,0.6)' }}>
                          {s.sid} · {s.classes?.class_name}{s.section ? `-${s.section}` : ''}
                        </p>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            ) : (
              <div style={{ ...S.card, display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <div>
                  <p style={{ margin: 0, fontSize: 15, fontWeight: 600, color: '#fff' }}>{student.full_name}</p>
                  <p style={{ margin: '3px 0 0', fontSize: 12, color: 'rgba(255,255,255,0.6)' }}>
                    {student.sid} · {student.classes?.class_name}{student.section ? `-${student.section}` : ''}
                  </p>
                </div>
                <button onClick={() => { setStudent(null); setError(''); }}
                  style={{ padding: '6px 12px', border: '1px solid rgba(255,255,255,0.1)', borderRadius: 6, background: 'transparent', cursor: 'pointer', fontSize: 12, color: 'rgba(255,255,255,0.5)', fontFamily: 'inherit' }}>
                  Change
                </button>
              </div>
            )}

            {/* Preview */}
            {student && (
              <div style={{ ...S.card, background: '#111113' }}>
                <p style={{ fontSize: 12, color: 'rgba(255,255,255,0.6)', letterSpacing: '1.5px', textTransform: 'uppercase', marginBottom: 10 }}>Preview</p>
                <p style={{ fontSize: 13, color: 'rgba(255,255,255,0.7)', lineHeight: 1.8 }}>
                  {certBody(certType, student, tenant?.orgName || 'This School', tenantAcademicYear(tenant).startYear)}
                </p>
              </div>
            )}

            {error && (
              <div style={{ background: 'rgba(224,90,90,0.08)', border: '1px solid rgba(224,90,90,0.2)', borderRadius: 10, padding: '10px 14px', marginBottom: 14, fontSize: 13, color: '#E05A5A' }}>
                ⚠️ {error}
              </div>
            )}

            <button onClick={issueCertificate}
              disabled={issuing || !student}
              style={{ width: '100%', padding: 13, background: issuing || !student ? 'rgba(255,255,255,0.08)' : '#E8A020', color: issuing || !student ? 'rgba(255,255,255,0.3)' : '#111113', border: 'none', borderRadius: 8, fontSize: 14, fontWeight: 700, cursor: issuing || !student ? 'not-allowed' : 'pointer', fontFamily: 'inherit' }}>
              {issuing ? 'Issuing...' : '🎓 Issue Certificate'}
            </button>
          </>
        ) : (
          /* Certificate document */
          <div>
            {!schoolAddressLine && !schoolPhone && (
              <div className="no-print" style={{ background: 'rgba(232,160,32,0.08)', border: '1px solid rgba(232,160,32,0.25)', borderRadius: 10, padding: '10px 14px', marginBottom: 12, fontSize: 12, color: '#E8A020' }}>
                ⚠️ Your school's address and phone are not filled in, so the certificate shows only the school name. Add them in <a href="/school/business-details" style={{ color: '#E8A020', fontWeight: 600 }}>Business Details</a>, then print again.
              </div>
            )}
            <div className="no-print" style={{ display: 'flex', gap: 10, marginBottom: 16 }}>
              <button onClick={() => window.print()}
                style={{ flex: 1, padding: 12, background: '#E8A020', color: '#111113', border: 'none', borderRadius: 8, cursor: 'pointer', fontSize: 14, fontWeight: 700, fontFamily: 'inherit' }}>
                🖨️ Print Certificate
              </button>
              <button onClick={() => { setIssuedCert(null); setStudent(null); setError(''); }}
                style={{ flex: 1, padding: 12, border: '1px solid rgba(255,255,255,0.1)', borderRadius: 8, background: 'transparent', cursor: 'pointer', fontSize: 14, color: 'rgba(255,255,255,0.5)', fontFamily: 'inherit' }}>
                Issue another
              </button>
            </div>

            <div className="cert-doc" style={{ background: '#fff', color: '#000', padding: '32px 40px', borderRadius: 8, fontFamily: 'serif' }}>
              {/* School header — visible on screen and in print, from Business Details.
                  Lines appear only for details that are filled in. */}
              <div style={{ textAlign: 'center', borderBottom: '2px solid #000', paddingBottom: 12, marginBottom: 18 }}>
                <h2 style={{ fontSize: 20, fontWeight: 700, margin: 0, textTransform: 'uppercase', letterSpacing: 0.5 }}>{issuedCert.orgName || 'School'}</h2>
                {schoolAddressLine && <p style={{ fontSize: 12, color: '#333', margin: '4px 0 0' }}>{schoolAddressLine}</p>}
                {(schoolPhone || tenant?.registrationNo) && (
                  <p style={{ fontSize: 12, color: '#333', margin: '2px 0 0' }}>
                    {[schoolPhone ? `Ph: ${schoolPhone}` : null, tenant?.registrationNo ? `Reg. No: ${tenant.registrationNo}` : null].filter(Boolean).join(' · ')}
                  </p>
                )}
              </div>

              <div style={{ textAlign: 'center', marginBottom: 24 }}>
                <h3 style={{ fontSize: 16, fontWeight: 700, margin: 0, textTransform: 'uppercase', letterSpacing: 2 }}>
                  {issuedCert.certTypeLabel}
                </h3>
              </div>

              <p style={{ fontSize: 14, lineHeight: 2, textAlign: 'justify', marginBottom: 40 }}>
                {issuedCert.body_text}
              </p>

              <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12, marginBottom: 40 }}>
                <span>Cert No: <strong>{issuedCert.cert_no}</strong></span>
                <span>Date: <strong>{new Date(issuedCert.issue_date).toLocaleDateString('en-IN')}</strong></span>
              </div>

              <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
                <div style={{ textAlign: 'center' }}>
                  <div style={{ borderTop: '1px solid #000', paddingTop: 8, width: 180 }}>
                    Principal / Headmaster<br />
                    <span style={{ fontSize: 12, color: '#555' }}>{issuedCert.orgName}</span>
                  </div>
                </div>
              </div>

              <div style={{ marginTop: 20, padding: '6px 10px', background: '#f5f5f5', borderRadius: 4, fontSize: 12, color: '#888', fontFamily: 'monospace' }}>
                Cert No: {issuedCert.cert_no} · Issued: {new Date(issuedCert.issue_date).toLocaleDateString('en-IN')}
              </div>
            </div>
          </div>
        )}
      </div>

      <div className="no-print">
        <SchoolNav />
        <BugReporter screenName="certificates" />
      </div>
    </div>
  );
}
