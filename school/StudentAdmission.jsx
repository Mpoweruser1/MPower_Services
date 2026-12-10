// school/StudentAdmission.jsx — FINAL
// Full validation + auto-save + unsaved changes guard
import React, { useState, useEffect } from 'react';
import { Link } from 'react-router-dom';
import { supabase } from '../lib/supabaseClient';
import { useTenant } from '../context/TenantContext';
import { useFormValidation, validators } from '../shared/useFormValidation';
import { useAutoSave } from '../shared/useAutoSave';
import FormField from '../shared/FormField';
import DraftBanner from '../shared/DraftBanner';
import UnsavedChangesGuard from '../shared/UnsavedChangesGuard';
import NextActions from '../shared/NextActions';
import WelfareSchemesPanel from '../shared/WelfareSchemesPanel';
import SchoolNav from '../shared/SchoolNav';
import BugReporter from '../shared/BugReporter';
import StudentImport from './StudentImport';
import { istToday, tenantAcademicYear } from '../shared/schoolDates';

// ─────────────────────────────────────────────────────────────
// Validation rules
// ─────────────────────────────────────────────────────────────
// Previously a single combined "parent_name" field, saved to a
// parent_name column — but Transfer Certificates and other official
// documents read from separate father_name/mother_name columns
// (confirmed real, distinct columns), which this never wrote to at
// all. TCs have shown a blank "Father's name: —" for every student
// admitted through this form, regardless of what was actually typed
// in. Split into two real fields matching what the certificate
// actually displays, and matching the standard AP/TS TC format,
// which requires Father's Name specifically. Mother's name stays
// optional, same as before.
const RULES = {
  full_name:    [validators.required, validators.nameField, validators.minLength(2)],
  dob:          [validators.required, validators.pastDate, validators.maxAge(25)],
  gender:       [validators.required],
  father_name:  [validators.required, validators.nameField],
  parent_phone: [validators.required, validators.phone],
  admission_no: [validators.required, validators.admissionNo],
  class_id:     [validators.required],
};

const GENDERS    = ['Male', 'Female', 'Other'];
const CATEGORIES = ['OC', 'BC-A', 'BC-B', 'BC-C', 'BC-D', 'BC-E', 'SC', 'ST', 'EWS', 'Other'];
const MEDIUMS    = ['Telugu Medium', 'English Medium', 'Hindi Medium', 'Urdu Medium'];
const BLOOD_GROUPS = ['A+', 'A-', 'B+', 'B-', 'AB+', 'AB-', 'O+', 'O-', 'Unknown'];
// Standard Indian census religion categories — needed because some
// welfare scholarships (e.g. minority-community schemes) are
// eligibility-gated on this, and that check was silently always
// failing since this was never actually collected anywhere.
const RELIGIONS = ['Hindu', 'Muslim', 'Christian', 'Sikh', 'Buddhist', 'Jain', 'Other'];

const EMPTY_FORM = {
  full_name: '', full_name_telugu: '', dob: '', gender: '',
  admission_no: '', admission_date: istToday(),
  class_id: '', section: '', medium: 'Telugu Medium',
  caste_category: '', blood_group: '', religion: '', annual_income: '',
  father_name: '', mother_name: '', parent_phone: '',
  // Was a single free-text 'address' field whose placeholder
  // ("Village / Town, Mandal, District") already hinted at this exact
  // structure — but it was never split, and more seriously was never
  // even saved to the database at all (confirmed: absent from the
  // insert payload below). Real, separate columns already exist on
  // students (village_name, mandal_name, district_name); only `state`
  // needed adding, via migration.
  village_name: '', mandal_name: '', district_name: '', state: 'Andhra Pradesh',
  apaar_id: '',
  student_type: 'day_scholar',
};

function currency(n) { return `₹${Number(n || 0).toLocaleString('en-IN')}`; }

// The admission number to suggest next: the same prefix and digit width as the most
// recently added student, one higher than the highest number used with that prefix.
// Returns '' when the latest number has no trailing digits to count from.
function suggestNextAdmissionNo(list) {
  const nums = (list || []).filter(Boolean).map((s) => String(s).trim()).filter(Boolean);
  if (!nums.length) return '';
  const first = nums[0].match(/^(.*?)(\d+)$/);
  if (!first || first[2].length > 9) return '';
  const prefix = first[1];
  const width = first[2].length;
  let max = 0;
  nums.forEach((s) => {
    const m = s.match(/^(.*?)(\d+)$/);
    if (m && m[1] === prefix && m[2].length <= 9) max = Math.max(max, parseInt(m[2], 10));
  });
  const taken = new Set(nums.map((s) => s.toLowerCase()));
  let n = max + 1;
  for (let i = 0; i < 1000; i++, n++) {
    const cand = prefix + String(n).padStart(width, '0');
    if (!taken.has(cand.toLowerCase())) return cand;
  }
  return '';
}

export default function StudentAdmission() {
  const { tenant } = useTenant();
  const [form, setForm]         = useState(EMPTY_FORM);
  const [classes, setClasses]   = useState([]);
  const [classesLoaded, setClassesLoaded] = useState(false);
  const [saving, setSaving]     = useState(false);
  const [admitted, setAdmitted] = useState(null);
  const [error, setError]       = useState('');
  // 'one' = admit one student (the form), 'import' = spreadsheet import
  const [mode, setMode]           = useState('one');
  // Suggested next admission number
  const [nextNo, setNextNo]       = useState('');
  // Fees panel on the success screen (Principal and Fee Clerk only)
  const canBill = ['principal', 'fee_clerk'].includes(tenant?.role);
  const feeYear = tenantAcademicYear(tenant).label;
  const [feeList, setFeeList]     = useState(null);   // null = still loading
  const [feePicked, setFeePicked] = useState([]);
  const [feeBusy, setFeeBusy]     = useState(false);
  const [feeResult, setFeeResult] = useState(null);
  const [feeError, setFeeError]   = useState('');

  // ── Validation ──────────────────────────────────────────────
  const {
    errors, touched, validate, touch, onChange: onValidate, reset: resetValidation,
  } = useFormValidation(RULES);

  // ── Auto-save draft ─────────────────────────────────────────
  const { hasDraft, draftData, lastSaved, isDirty, clearDraft, dismissDraft, restoreDraft, resetBaseline } =
    useAutoSave(`student_admission_${tenant?.userRowId}`, form);

  useEffect(() => {
    if (tenant?.appId) { loadClasses(); loadNextNo(); }
  }, [tenant?.appId]);

  // After a student is admitted: find the fees that apply to that student's class and type.
  useEffect(() => {
    if (!admitted || !canBill || !tenant?.appId) return undefined;
    let cancelled = false;
    (async () => {
      setFeeList(null); setFeeResult(null); setFeeError('');
      let q = supabase.from('fee_structure')
        .select('id, fee_type, amount, pricing, applies_to, class_id')
        .eq('app_id', tenant.appId).eq('active', true).eq('academic_year', feeYear);
      q = admitted.class_id ? q.or(`class_id.is.null,class_id.eq.${admitted.class_id}`) : q.is('class_id', null);
      const { data, error: feeErr } = await q.order('fee_type');
      if (cancelled) return;
      if (feeErr) {
        console.error('Loading fees for the new student failed:', feeErr);
        setFeeError('Could not load the fees for this student.');
        setFeeList([]);
        return;
      }
      const mine = (data || []).filter((f) =>
        f.applies_to === 'all'
        || (f.applies_to === 'hostel' && admitted.student_type === 'hostel')
        || (f.applies_to === 'day_scholar' && admitted.student_type === 'day_scholar')
        || f.applies_to === 'transport');
      setFeeList(mine);
      setFeePicked(mine.filter((f) => f.applies_to !== 'transport').map((f) => f.id));
    })();
    return () => { cancelled = true; };
  }, [admitted?.id]);

  async function loadNextNo() {
    const { data } = await supabase
      .from('students')
      .select('admission_no')
      .eq('app_id', tenant.appId)
      .order('created_at', { ascending: false })
      .limit(200);
    setNextNo(suggestNextAdmissionNo((data || []).map((r) => r.admission_no)));
  }

  async function billFees() {
    if (!admitted || feePicked.length === 0) return;
    setFeeBusy(true); setFeeError('');
    const { data, error: billErr } = await supabase.rpc('bill_student_fees', {
      p_student: admitted.id, p_year: feeYear, p_structures: feePicked,
    });
    setFeeBusy(false);
    if (billErr) {
      console.error('Billing fees failed:', billErr);
      setFeeError(billErr.message || 'Could not bill the fees. Please try again.');
      return;
    }
    setFeeResult(data);
  }

  async function loadClasses() {
    const { data } = await supabase
      .from('classes')
      .select('id, class_name, class_order')
      .eq('app_id', tenant.appId)
      .order('class_order');
    setClasses(data || []);
    setClassesLoaded(true);
  }

  function update(field, value) {
    setForm((f) => ({ ...f, [field]: value }));
    onValidate(field, value);
  }

  async function save() {
    setError('');

    // Validate all fields
    if (!validate(form)) {
      setError('Please fix the errors below before saving.');
      // Scroll to first error
      setTimeout(() => {
        const el = document.querySelector('[data-has-error="true"]');
        if (el) el.scrollIntoView({ behavior: 'smooth', block: 'center' });
      }, 100);
      return;
    }

    setSaving(true);

    const { data: newStudent, error: insertErr } = await supabase
      .from('students')
      .insert({
        app_id:         tenant.appId,
        branch_id:      tenant.branchId || null,
        full_name:      form.full_name.trim(),
        full_name_telugu: form.full_name_telugu.trim() || null,
        dob:            form.dob,
        gender:         form.gender,
        admission_no:   form.admission_no.trim(),
        admission_date: form.admission_date,
        class_id:       form.class_id || null,
        section:        form.section.trim() || null,
        medium:         form.medium,
        caste_category: form.caste_category || null,
        blood_group:    form.blood_group || null,
        religion:       form.religion || null,
        annual_income:  form.annual_income ? Number(form.annual_income) : null,
        father_name:    form.father_name.trim(),
        mother_name:    form.mother_name.trim() || null,
        parent_phone:   form.parent_phone.trim(),
        // THE BUG: the old 'address' field was collected into form
        // state, validated, and shown in the UI — but never appeared
        // anywhere in this insert. Every family's address, for every
        // student ever admitted through this form, was silently
        // discarded. These four replace it and are actually saved.
        village_name:   form.village_name.trim() || null,
        mandal_name:    form.mandal_name.trim() || null,
        district_name:  form.district_name.trim() || null,
        state:          form.state.trim() || null,
        student_type:   form.student_type,
        apaar_id:       form.apaar_id.trim() || null,
        status:         'active',
      })
      .select()
      .single();

    if (insertErr) {
      // The student ID is now numbered by the database and cannot clash, so a
      // refusal for a duplicate can only be the admission number.
      if (insertErr.message?.includes('ADMISSION_NO_TAKEN') || insertErr.code === '23505') {
        setError(`Admission number ${form.admission_no.trim()} is already given to another student in this school. Enter a different admission number.`);
      } else {
        setError('Failed to save student. Please try again.');
      }
      setSaving(false);
      return;
    }

    // WhatsApp welcome to parent
    if (form.parent_phone) {
      await supabase.functions.invoke('send-whatsapp', {
        body: {
          type:      'student_admitted',
          studentId: newStudent.id,
          sid:       newStudent.sid,
          name:      form.full_name,
          class:     classes.find((c) => c.id === form.class_id)?.class_name || '',
        },
      });
    }

    clearDraft();
    resetValidation();
    setSaving(false);
    setAdmitted(newStudent);
  }

  function admitAnother() {
    // Keep the details that usually stay the same for the next student:
    // class, section, medium, student type and the home area.
    setForm({
      ...EMPTY_FORM,
      admission_date: istToday(),
      class_id: form.class_id, section: form.section, medium: form.medium, student_type: form.student_type,
      village_name: form.village_name, mandal_name: form.mandal_name, district_name: form.district_name, state: form.state,
    });
    loadNextNo();
    setAdmitted(null);
    setError('');
    resetValidation();
    resetBaseline();
  }

  const S = {
    page: { fontFamily: "'Inter', -apple-system, sans-serif", background: '#1C1C1E', minHeight: '100vh', color: '#fff', paddingBottom: 100 },
    inner: { maxWidth: 640, margin: '0 auto', padding: '24px 20px' },
    card: { background: '#161618', border: '1px solid rgba(255,255,255,0.07)', borderRadius: 12, padding: 20, marginBottom: 16 },
    sectionLabel: { fontSize: 11, color: 'rgba(255,255,255,0.3)', letterSpacing: '2px', textTransform: 'uppercase', marginBottom: 16 },
    row2: { display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 },
  };

  // ── Success screen ───────────────────────────────────────────
  if (admitted) {
    return (
      <div style={S.page}>
        <style>{`@import url('https://fonts.googleapis.com/css2?family=Inter:wght@300;400;500;600;700&display=swap');`}</style>
        <div style={S.inner}>
          <div style={{ background: 'rgba(106,170,144,0.08)', border: '1px solid rgba(106,170,144,0.25)', borderRadius: 12, padding: 20, marginBottom: 16 }}>
            <p style={{ margin: '0 0 4px', fontSize: 11, color: 'rgba(255,255,255,0.35)', letterSpacing: 1 }}>
              STUDENT ADMITTED · విద్యార్థి చేర్పబడ్డారు
            </p>
            <p style={{ margin: '6px 0 4px', fontSize: 20, fontWeight: 700, color: '#fff' }}>{admitted.full_name}</p>
            <p style={{ margin: 0, fontSize: 15, fontWeight: 600, color: '#6AAA90' }}>{admitted.sid}</p>
            <p style={{ margin: '4px 0 0', fontSize: 12, color: 'rgba(255,255,255,0.4)' }}>
              {admitted.gender}
              {admitted.dob ? ` · DOB: ${admitted.dob}` : ''}
              {admitted.admission_no ? ` · Adm: ${admitted.admission_no}` : ''}
            </p>
          </div>

          {canBill ? (
            <div style={{ ...S.card, border: '1px solid rgba(232,160,32,0.25)' }}>
              <p style={S.sectionLabel}>Fees for this student · {feeYear}</p>
              {feeError && (
                <div style={{ background: 'rgba(224,90,90,0.08)', border: '1px solid rgba(224,90,90,0.2)', borderRadius: 10, padding: '10px 12px', marginBottom: 12, fontSize: 13, color: '#E05A5A' }}>
                  ⚠️ {feeError}
                </div>
              )}
              {feeResult ? (
                <div>
                  <p style={{ margin: '0 0 6px', fontSize: 14, fontWeight: 600, color: '#6AAA90' }}>
                    ✓ {feeResult.billed} fee{feeResult.billed === 1 ? '' : 's'} billed — {currency(feeResult.total)}
                  </p>
                  {feeResult.already > 0 && (
                    <p style={{ margin: '0 0 6px', fontSize: 12, color: 'rgba(255,255,255,0.5)' }}>{feeResult.already} already billed earlier.</p>
                  )}
                  {(feeResult.skipped || []).length > 0 && (
                    <div style={{ background: 'rgba(232,160,32,0.06)', border: '1px solid rgba(232,160,32,0.2)', borderRadius: 8, padding: 10, marginTop: 8 }}>
                      <p style={{ margin: '0 0 4px', fontSize: 12, fontWeight: 600, color: '#E8A020' }}>Not billed yet — amount cannot be worked out:</p>
                      {feeResult.skipped.map((x, i) => (
                        <p key={i} style={{ margin: '2px 0', fontSize: 12, color: 'rgba(255,255,255,0.7)' }}>{x.fee_type} — {x.reason}</p>
                      ))}
                      <p style={{ margin: '6px 0 0', fontSize: 11, color: 'rgba(255,255,255,0.4)' }}>
                        Set these up (Hostel / Transport screens), then press "Update dues" on the fee in Fee Structure.
                      </p>
                    </div>
                  )}
                </div>
              ) : feeList === null ? (
                <p style={{ margin: 0, fontSize: 13, color: 'rgba(255,255,255,0.4)' }}>Loading fees...</p>
              ) : feeList.length === 0 ? (
                <p style={{ margin: 0, fontSize: 13, color: 'rgba(255,255,255,0.5)', lineHeight: 1.6 }}>
                  No fees are set up for this class in {feeYear} yet.{' '}
                  <Link to="/school/fee-structure" style={{ color: '#E8A020', textDecoration: 'none', fontWeight: 500 }}>Open Fee Structure →</Link>
                </p>
              ) : (
                <div>
                  {feeList.map((f) => {
                    const isTransport = f.applies_to === 'transport';
                    return (
                      <label key={f.id} htmlFor={`adm-fee-${f.id}`} style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '8px 0', borderBottom: '1px solid rgba(255,255,255,0.05)', opacity: isTransport ? 0.5 : 1, cursor: isTransport ? 'not-allowed' : 'pointer' }}>
                        <input type="checkbox" id={`adm-fee-${f.id}`} name={`adm-fee-${f.id}`} disabled={isTransport}
                          checked={feePicked.includes(f.id)}
                          onChange={() => setFeePicked((p) => (p.includes(f.id) ? p.filter((x) => x !== f.id) : [...p, f.id]))}
                          style={{ accentColor: '#E8A020', width: 16, height: 16 }} />
                        <span style={{ flex: 1, fontSize: 13, color: '#fff' }}>
                          {f.fee_type}
                          {isTransport && <span style={{ color: 'rgba(255,255,255,0.4)' }}> — billed after transport is set up</span>}
                        </span>
                        <span style={{ fontSize: 13, color: '#E8A020', fontWeight: 600 }}>
                          {f.pricing === 'fixed' ? currency(f.amount) : f.pricing === 'hostel_room' ? 'By room' : 'By distance'}
                        </span>
                      </label>
                    );
                  })}
                  <button onClick={billFees} disabled={feeBusy || feePicked.length === 0}
                    style={{ width: '100%', marginTop: 12, padding: 12, border: 'none', borderRadius: 8, background: (feeBusy || feePicked.length === 0) ? 'rgba(255,255,255,0.08)' : '#6AAA90', color: '#111113', fontWeight: 700, fontSize: 14, cursor: (feeBusy || feePicked.length === 0) ? 'not-allowed' : 'pointer', fontFamily: 'inherit' }}>
                    {feeBusy ? 'Billing...' : `Bill ${feePicked.length} fee${feePicked.length === 1 ? '' : 's'} now`}
                  </button>
                </div>
              )}
            </div>
          ) : (
            <p style={{ fontSize: 12, color: 'rgba(255,255,255,0.4)', margin: '0 0 16px', lineHeight: 1.6 }}>
              Fees for this student are billed by the Principal or Fee Clerk (Fee Structure → Update dues).
            </p>
          )}

          <NextActions
            title="Student admitted — what next?"
            actions={[
              { icon: '✅', label: 'Mark attendance', href: '/school/attendance', color: '#6AAA90' },
              { icon: '💰', label: 'Collect fee', href: '/school/fee-collection', color: '#E8A020' },
            ]}
            secondaryActions={[
              { icon: '👤', label: 'Admit another student', onClick: admitAnother },
              { icon: '🏠', label: 'Dashboard', href: '/school/dashboard' },
            ]}
          />
        </div>
        <SchoolNav />
      </div>
    );
  }

  // ── Main form ────────────────────────────────────────────────
  return (
    <div style={S.page}>
      <style>{`@import url('https://fonts.googleapis.com/css2?family=Inter:wght@300;400;500;600;700&display=swap');`}</style>

      {/* Unsaved changes guard */}
      <UnsavedChangesGuard
        isDirty={isDirty}
        message="Student admission form has unsaved data. Leave anyway?"
      />

      <div style={S.inner}>
        <div style={{ marginBottom: 24 }}>
          <p style={{ fontSize: 11, color: 'rgba(255,255,255,0.3)', letterSpacing: '2px', textTransform: 'uppercase', marginBottom: 4 }}>
            Student Admission · విద్యార్థి చేర్పు
          </p>
          <h1 style={{ fontSize: 22, fontWeight: 600, color: '#fff', margin: 0, letterSpacing: -0.5 }}>
            {mode === 'import' ? 'Import Students' : 'New Student'}
          </h1>
        </div>

        {/* Add one student | Import from spreadsheet */}
        <div style={{ display: 'flex', gap: 8, marginBottom: 20 }}>
          {[
            { value: 'one',    label: '👤 Add one student' },
            { value: 'import', label: '📄 Import from spreadsheet' },
          ].map((t) => (
            <button key={t.value} onClick={() => setMode(t.value)}
              style={{ flex: 1, padding: '10px 8px', borderRadius: 8, cursor: 'pointer', fontFamily: 'inherit', fontSize: 13,
                border: `1px solid ${mode === t.value ? 'rgba(232,160,32,0.5)' : 'rgba(255,255,255,0.08)'}`,
                background: mode === t.value ? 'rgba(232,160,32,0.06)' : '#161618',
                color: mode === t.value ? '#E8A020' : 'rgba(255,255,255,0.5)',
                fontWeight: mode === t.value ? 600 : 400 }}>
              {t.label}
            </button>
          ))}
        </div>

        {mode === 'import' ? (
          <StudentImport classes={classes} classesLoaded={classesLoaded} />
        ) : (
        <>
        {/* Draft restore banner */}
        {hasDraft && (
          <DraftBanner
            lastSaved={lastSaved}
            onRestore={() => setForm(restoreDraft())}
            onDiscard={dismissDraft}
          />
        )}

        {/* Error banner */}
        {error && (
          <div style={{ background: 'rgba(224,90,90,0.08)', border: '1px solid rgba(224,90,90,0.2)', borderRadius: 10, padding: '12px 14px', marginBottom: 16, fontSize: 13, color: '#E05A5A' }}>
            ⚠️ {error}
          </div>
        )}

        {/* Section 1 — Student details */}
        <div style={S.card}>
          <p style={S.sectionLabel}>Student details · విద్యార్థి వివరాలు</p>

          <FormField
            label="Full name (English)"
            name="full_name"
            value={form.full_name}
            onChange={update}
            onBlur={touch}
            error={errors.full_name}
            touched={touched.full_name}
            required
            placeholder="As per Aadhaar card"
            hint="Exactly as it appears on Aadhaar / school records"
          />

          <FormField
            label="Full name (Telugu)"
            name="full_name_telugu"
            value={form.full_name_telugu}
            onChange={update}
            onBlur={touch}
            error={errors.full_name_telugu}
            touched={touched.full_name_telugu}
            placeholder="తెలుగులో పేరు (optional)"
          />

          <div style={S.row2}>
            <FormField
              label="Date of birth"
              name="dob"
              type="date"
              value={form.dob}
              onChange={update}
              onBlur={touch}
              error={errors.dob}
              touched={touched.dob}
              required
              max={istToday()}
              hint="Cannot be future date"
            />
            <FormField
              label="Gender"
              name="gender"
              type="select"
              value={form.gender}
              onChange={update}
              onBlur={touch}
              error={errors.gender}
              touched={touched.gender}
              required
              options={GENDERS.map((g) => ({ value: g, label: g }))}
            />
          </div>

          <div style={S.row2}>
            <FormField
              label="Blood group"
              name="blood_group"
              type="select"
              value={form.blood_group}
              onChange={update}
              onBlur={touch}
              error={errors.blood_group}
              touched={touched.blood_group}
              options={BLOOD_GROUPS.map((b) => ({ value: b, label: b }))}
            />
            <FormField
              label="Caste category"
              name="caste_category"
              type="select"
              value={form.caste_category}
              onChange={update}
              onBlur={touch}
              error={errors.caste_category}
              touched={touched.caste_category}
              options={CATEGORIES.map((c) => ({ value: c, label: c }))}
              hint="Affects welfare scheme eligibility"
            />
          </div>

          <div style={S.row2}>
            <FormField
              label="Religion"
              name="religion"
              type="select"
              value={form.religion}
              onChange={update}
              onBlur={touch}
              error={errors.religion}
              touched={touched.religion}
              options={RELIGIONS.map((r) => ({ value: r, label: r }))}
              hint="Affects welfare scheme eligibility"
            />
            <FormField
              label="Annual family income (₹)"
              name="annual_income"
              type="amount"
              value={form.annual_income}
              onChange={update}
              onBlur={touch}
              error={errors.annual_income}
              touched={touched.annual_income}
              placeholder="e.g. 200000"
              hint="Affects welfare scheme eligibility"
            />
          </div>

          <FormField
            label="APAAR ID"
            name="apaar_id"
            value={form.apaar_id}
            onChange={update}
            onBlur={touch}
            error={errors.apaar_id}
            touched={touched.apaar_id}
            placeholder="12-digit APAAR number"
            maxLength={12}
            hint="Academic Bank of Credits ID — optional"
          />
        </div>

        {/* Section 2 — Admission details */}
        <div style={S.card}>
          <p style={S.sectionLabel}>Admission details · చేర్పు వివరాలు</p>

          <div style={S.row2}>
            <FormField
              label="Admission number"
              name="admission_no"
              value={form.admission_no}
              onChange={update}
              onBlur={touch}
              error={errors.admission_no}
              touched={touched.admission_no}
              required
              placeholder="e.g. 2025-001"
              hint="Must be unique"
            />
            <FormField
              label="Admission date"
              name="admission_date"
              type="date"
              value={form.admission_date}
              onChange={update}
              onBlur={touch}
              error={errors.admission_date}
              touched={touched.admission_date}
              max={istToday()}
            />
          </div>

          {nextNo && form.admission_no.trim() !== nextNo && (
            <p style={{ margin: '-6px 0 14px', fontSize: 12, color: 'rgba(255,255,255,0.4)' }}>
              Next number: <b style={{ color: '#fff' }}>{nextNo}</b>{' '}
              <button type="button" onClick={() => update('admission_no', nextNo)}
                style={{ background: 'none', border: 'none', padding: 0, color: '#E8A020', fontWeight: 500, fontSize: 12, cursor: 'pointer', fontFamily: 'inherit' }}>
                Use this
              </button>
            </p>
          )}

          {classesLoaded && classes.length === 0 && (
            <div style={{ background: 'rgba(232,160,32,0.06)', border: '1px solid rgba(232,160,32,0.15)', borderRadius: 10, padding: '12px 14px', marginBottom: 14, fontSize: 12, color: 'rgba(255,255,255,0.5)', lineHeight: 1.6 }}>
              <span style={{ color: '#E8A020', fontWeight: 500 }}>No classes created yet.</span>{' '}
              A student must be placed in a class.{' '}
              <Link to="/portal/setup" style={{ color: '#E8A020', textDecoration: 'none', fontWeight: 500 }}>
                Open setup wizard →
              </Link>
            </div>
          )}

          <div style={S.row2}>
            <FormField
              label="Class"
              name="class_id"
              type="select"
              value={form.class_id}
              onChange={update}
              onBlur={touch}
              error={errors.class_id}
              touched={touched.class_id}
              required
              options={classes.map((c) => ({ value: c.id, label: c.class_name }))}
            />
            <FormField
              label="Section"
              name="section"
              value={form.section}
              onChange={update}
              onBlur={touch}
              error={errors.section}
              touched={touched.section}
              placeholder="A / B / C"
              maxLength={3}
            />
          </div>

          <div style={S.row2}>
            <FormField
              label="Medium"
              name="medium"
              type="select"
              value={form.medium}
              onChange={update}
              onBlur={touch}
              error={errors.medium}
              touched={touched.medium}
              options={MEDIUMS.map((m) => ({ value: m, label: m }))}
            />
            <FormField
              label="Student type"
              name="student_type"
              type="select"
              value={form.student_type}
              onChange={update}
              onBlur={touch}
              error={errors.student_type}
              touched={touched.student_type}
              options={[
                { value: 'day_scholar', label: 'Day Scholar' },
                { value: 'hostel',      label: 'Hostel' },
              ]}
            />
          </div>
        </div>

        {/* Section 3 — Parent details */}
        <div style={S.card}>
          <p style={S.sectionLabel}>Parent details · తల్లిదండ్రుల వివరాలు</p>

          <FormField
            label="Father's name"
            name="father_name"
            value={form.father_name}
            onChange={update}
            onBlur={touch}
            error={errors.father_name}
            touched={touched.father_name}
            required
            placeholder="Father's full name"
          />

          <FormField
            label="Mother's name (optional)"
            name="mother_name"
            value={form.mother_name}
            onChange={update}
            onBlur={touch}
            placeholder="Mother's full name"
          />

          <FormField
            label="WhatsApp phone number"
            name="parent_phone"
            type="phone"
            value={form.parent_phone}
            onChange={update}
            onBlur={touch}
            error={errors.parent_phone}
            touched={touched.parent_phone}
            required
            placeholder="+91 XXXXX XXXXX"
            hint="Attendance alerts and fee receipts sent here"
          />

          {/* Village/Mandal/District/State as their own fields — the
              old single "Address" box asked for exactly this ("Village
              / Town, Mandal, District" was its own placeholder) but
              never split it, and separately never saved any of it at
              all. Plain text, not a lookup: the only structured
              village table in this app belongs to CTS's electoral
              hierarchy (scoped to registered constituencies), which
              would wrongly exclude any family living outside one. */}
          <FormField
            label="Village / Town"
            name="village_name"
            value={form.village_name}
            onChange={update}
            onBlur={touch}
            error={errors.village_name}
            touched={touched.village_name}
            placeholder="e.g. Dwarapudi"
          />

          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
            <FormField
              label="Mandal"
              name="mandal_name"
              value={form.mandal_name}
              onChange={update}
              onBlur={touch}
              error={errors.mandal_name}
              touched={touched.mandal_name}
              placeholder="e.g. Mandapeta"
            />
            <FormField
              label="District"
              name="district_name"
              value={form.district_name}
              onChange={update}
              onBlur={touch}
              error={errors.district_name}
              touched={touched.district_name}
              placeholder="e.g. East Godavari"
            />
          </div>

          <FormField
            label="State"
            name="state"
            value={form.state}
            onChange={update}
            onBlur={touch}
            error={errors.state}
            touched={touched.state}
            required
          />
        </div>

        {/* Welfare scheme eligibility — live preview based on what's
            been entered so far. student.id is undefined here (not
            yet created), so "Mark as identified" naturally stays
            inactive until after admission; this is preview only. */}
        <WelfareSchemesPanel mode="student" student={form} appId={tenant?.appId} schoolType={tenant?.schoolType} compact={false} />

        {/* Auto-save indicator */}
        {isDirty && (
          <p style={{ fontSize: 11, color: 'rgba(255,255,255,0.25)', textAlign: 'center', marginBottom: 12 }}>
            📝 Draft auto-saved — your data is safe even if you close this page
          </p>
        )}

        {/* Submit */}
        <button
          onClick={save}
          disabled={saving}
          style={{
            width: '100%', padding: 14,
            background: saving ? 'rgba(255,255,255,0.08)' : '#E8A020',
            color: saving ? 'rgba(255,255,255,0.3)' : '#111113',
            border: 'none', borderRadius: 10,
            fontSize: 14, fontWeight: 700,
            cursor: saving ? 'not-allowed' : 'pointer',
            fontFamily: 'inherit',
          }}
        >
          {saving ? 'Saving...' : '✓ Admit student →'}
        </button>

        <p style={{ fontSize: 12, color: 'rgba(255,255,255,0.25)', textAlign: 'center', marginTop: 10 }}>
          Fields marked <span style={{ color: '#E05A5A' }}>*</span> are required
        </p>
        </>
        )}
      </div>

      <SchoolNav />
      <BugReporter screenName="student_admission" />
    </div>
  );
}