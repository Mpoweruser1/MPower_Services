// school/StudentAdmission.jsx — UPDATED (fees shown ON the form; admission number per school; school-year + IST dates)
// Full validation + auto-save + unsaved changes guard
// Needs fee_admission_plan.sql + fee_admission_preview.sql (student_fee_preview / student_fee_plan / bill_student_fees).
// Without them the screen still admits students and shows a note that the fees could not be loaded.
import React, { useState, useEffect } from 'react';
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
import { istToday, istDateOf, tenantAcademicYear, academicYearStartingIn } from '../shared/schoolDates';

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
// Dates are compared as Indian dates (the browser's UTC date is yesterday between 00:00 and 05:30 IST).
const notAfterToday = (v) => (v && v > istToday() ? 'Date cannot be in the future' : null);
// Distance from school: whole km or one decimal (e.g. 4.5). Optional.
const distanceKm = (v) => {
  if (v === '' || v === null || v === undefined) return null;
  if (!/^\d{1,3}(\.\d)?$/.test(String(v).trim())) return 'Enter the distance in km, for example 4.5';
  if (Number(v) > 200) return 'Distance seems too large — please check';
  return null;
};

const RULES = {
  full_name:    [validators.required, validators.nameField, validators.minLength(2)],
  dob:          [validators.required, validators.pastDate, validators.maxAge(25)],
  gender:       [validators.required],
  father_name:  [validators.required, validators.nameField],
  parent_phone: [validators.required, validators.phone],
  admission_no: [validators.required, validators.admissionNo],
  class_id:     [validators.required],
  admission_date: [validators.required, notAfterToday],
  state:        [validators.required],
  distance_from_school_km: [distanceKm],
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

// A function, not a constant: the admission date must be today's Indian date at the moment the form opens
// (a constant would keep the date from when the page was first loaded).
const emptyForm = () => ({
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
  distance_from_school_km: '',
});

function currency(n) { return `₹${Number(n || 0).toLocaleString('en-IN')}`; }

// Next admission number in the school's own pattern: keep the prefix and the zero padding, add 1 to the trailing digits.
// 0050 -> 0051, 040 -> 041, 2026-123 -> 2026-124, A/12 -> A/13. No trailing digits (or nothing yet) -> no suggestion.
function nextAdmissionNo(last) {
  const m = /^(.*?)(\d{1,15})$/.exec(String(last || '').trim());
  if (!m) return '';
  const next = String(BigInt(m[2]) + BigInt(1)).padStart(m[2].length, '0');
  return `${m[1]}${next}`;
}

// Escapes % _ \ so a name is matched exactly (case-insensitively), not as a pattern.
const exactPattern = (v) => String(v).trim().replace(/[\\%_]/g, '\\$&');

export default function StudentAdmission() {
  const { tenant } = useTenant();
  const [form, setForm]         = useState(emptyForm);
  const [classes, setClasses]   = useState([]);
  const [saving, setSaving]     = useState(false);
  const [admitted, setAdmitted] = useState(null);
  const [error, setError]       = useState('');
  // Fees for the student just admitted (from the Fee Structure). feePlan: null = not loaded, [] = none set up.
  const [feePlan, setFeePlan]         = useState(null);
  const [feePlanFailed, setFeePlanFailed] = useState(false);
  const [feePicks, setFeePicks]       = useState({});
  const [feeBusy, setFeeBusy]         = useState(false);
  const [feeError, setFeeError]       = useState('');
  const [feeResult, setFeeResult]     = useState(null);
  const [feeSkipped, setFeeSkipped]   = useState(false);
  // School year: from the admission date and the school's own start date (Business Details, default 1 June).
  // The dropdown on the fee panel can override it, e.g. for an admission taken in March for the coming year.
  const [yearChoice, setYearChoice]   = useState('');
  const yearForDate = tenantAcademicYear(tenant, form.admission_date);
  const feeYear = yearChoice || yearForDate.label;
  const yearChoices = [yearForDate.startYear - 1, yearForDate.startYear, yearForDate.startYear + 1]
    .map((y) => academicYearStartingIn(y, tenant?.academicYearStartMonth || 6, tenant?.academicYearStartDay || 1).label);
  // Fees of the chosen class, shown on the form before the student is saved. null = not loaded, [] = none set up.
  const [feePreview, setFeePreview]         = useState(null);
  const [feePreviewBusy, setFeePreviewBusy] = useState(false);
  const [feePreviewFailed, setFeePreviewFailed] = useState(false);
  const [feeUnticked, setFeeUnticked]       = useState({});
  const [suggestedNo, setSuggestedNo]       = useState('');
  const [admNoTaken, setAdmNoTaken]         = useState(null);   // { name } when the typed number is already used in this school
  const [dupWarn, setDupWarn]               = useState(null);   // a student that looks like the same child
  const distanceForPrice = /^\d{1,3}(\.\d)?$/.test(String(form.distance_from_school_km || '').trim()) ? Number(form.distance_from_school_km) : null;

  // ── Validation ──────────────────────────────────────────────
  const {
    errors, touched, validate, touch, onChange: onValidate, reset: resetValidation,
  } = useFormValidation(RULES);

  // ── Auto-save draft ─────────────────────────────────────────
  const { hasDraft, draftData, lastSaved, isDirty, clearDraft, dismissDraft, restoreDraft, resetBaseline } =
    useAutoSave(`student_admission_${tenant?.userRowId}`, form);

  useEffect(() => {
    if (tenant?.appId) { loadClasses(); loadSuggestedNumber(); }
  }, [tenant?.appId]);

  // A new class, student type or year starts the ticks afresh.
  useEffect(() => { setFeeUnticked({}); }, [form.class_id, form.student_type, feeYear]);

  // Fees of the chosen class / student type / year, from the Fee Structure (read only, nothing is created here).
  useEffect(() => {
    setFeePreview(null);
    setFeePreviewFailed(false);
    if (!tenant?.appId || !form.class_id) { setFeePreviewBusy(false); return undefined; }
    let cancelled = false;
    setFeePreviewBusy(true);
    const timer = setTimeout(async () => {
      const { data, error: prevErr } = await supabase.rpc('student_fee_preview', {
        p_class: form.class_id, p_type: form.student_type || 'day_scholar', p_year: feeYear, p_km: distanceForPrice,
      });
      if (cancelled) return;
      setFeePreviewBusy(false);
      if (prevErr) {
        console.error('Loading the fees for this class failed:', prevErr);
        setFeePreviewFailed(true);
        return;
      }
      setFeePreview(Array.isArray(data) ? data : []);
    }, 250);
    return () => { cancelled = true; clearTimeout(timer); };
  }, [tenant?.appId, form.class_id, form.student_type, feeYear, distanceForPrice]);

  async function loadClasses() {
    const { data } = await supabase
      .from('classes')
      .select('id, class_name, class_order')
      .eq('app_id', tenant.appId)
      .order('class_order');
    setClasses(data || []);
  }

  async function loadSuggestedNumber() {
    const { data } = await supabase
      .from('students')
      .select('admission_no')
      .eq('app_id', tenant.appId)
      .not('admission_no', 'is', null)
      .order('created_at', { ascending: false })
      .limit(1);
    setSuggestedNo(nextAdmissionNo(data?.[0]?.admission_no));
  }

  // Is this admission number already used in THIS school? (Another school may use the same number.)
  async function findAdmissionNo(no) {
    const value = String(no || '').trim();
    if (!value) return null;
    const { data, error: qErr } = await supabase
      .from('students')
      .select('full_name')
      .eq('app_id', tenant.appId)
      .ilike('admission_no', exactPattern(value))
      .limit(1);
    if (qErr || !data || data.length === 0) return null;
    return { name: data[0].full_name };
  }

  async function checkAdmissionNo(no) {
    if (validators.admissionNo(no)) { setAdmNoTaken(null); return; }
    setAdmNoTaken(await findAdmissionNo(no));
  }

  // Looks like the same child already admitted: same name, date of birth and father's name.
  async function findSameChild() {
    const { data } = await supabase
      .from('students')
      .select('full_name, sid, classes(class_name)')
      .eq('app_id', tenant.appId)
      .eq('dob', form.dob)
      .ilike('full_name', exactPattern(form.full_name))
      .ilike('father_name', exactPattern(form.father_name))
      .limit(1);
    return data && data.length ? data[0] : null;
  }

  function update(field, value) {
    setForm((f) => ({ ...f, [field]: value }));
    onValidate(field, value);
    if (field === 'admission_date') setYearChoice('');
    if (field === 'admission_no') setAdmNoTaken(null);
    if (field === 'full_name' || field === 'dob' || field === 'father_name') setDupWarn(null);
  }

  // A restored draft: fill any field added since it was saved, and refresh an admission date that was only the default that day.
  function freshDraft(d) {
    const merged = { ...emptyForm(), ...(d || {}) };
    if (merged.admission_date && lastSaved && merged.admission_date === istDateOf(lastSaved)) merged.admission_date = istToday();
    return merged;
  }

  function generateSid() {
    const year   = new Date().getFullYear().toString().slice(-2);
    const random = Math.floor(100000 + Math.random() * 900000);
    return `STU${year}${random}`;
  }

  async function save(opts = {}) {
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

    // The admission number must be new in this school (the database enforces it too; this gives the person the reason).
    const taken = await findAdmissionNo(form.admission_no);
    if (taken) {
      setAdmNoTaken(taken);
      setError(`Admission number ${form.admission_no.trim()} is already used in this school${taken.name ? ` (${taken.name})` : ''}. Please use a different number.`);
      setSaving(false);
      return;
    }

    // Same child already admitted? A warning, not a block — twins and look-alike names exist. One more click to go on.
    if (!opts.skipDup) {
      const same = await findSameChild();
      if (same) {
        setDupWarn(same);
        setSaving(false);
        setTimeout(() => {
          const el = document.querySelector('[data-dup-warning="true"]');
          if (el) el.scrollIntoView({ behavior: 'smooth', block: 'center' });
        }, 100);
        return;
      }
    }
    setDupWarn(null);

    // The student ID is random; on the rare clash with an existing one, try again with a new one instead of
    // asking the person to do something about a number they never typed.
    let newStudent = null;
    let sid = '';
    let insertErr = null;
    for (let attempt = 0; attempt < 3; attempt++) {
      sid = generateSid();
      const res = await supabase
        .from('students')
        .insert({
          app_id:         tenant.appId,
          branch_id:      tenant.branchId || null,
          sid,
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
          // Optional. Used to price the transport fee when transport is assigned later.
          distance_from_school_km: distanceForPrice,
          apaar_id:       form.apaar_id.trim() || null,
          status:         'active',
        })
        .select()
        .single();
      if (!res.error) { newStudent = res.data; insertErr = null; break; }
      insertErr = res.error;
      const whichRule = `${res.error.message || ''} ${res.error.details || ''}`;
      if (!(res.error.code === '23505' && whichRule.includes('students_sid_key'))) break;
    }

    if (insertErr) {
      const whichRule = `${insertErr.message || ''} ${insertErr.details || ''}`;
      if (insertErr.code === '23505' && (whichRule.includes('admission_no') || whichRule.includes('students_app_admission_no_key'))) {
        // Someone else just took this number (two people saving at the same moment). Show a fresh suggestion.
        setAdmNoTaken({ name: '' });
        setError(`Admission number ${form.admission_no.trim()} was just taken in this school. Please use a different number.`);
        loadSuggestedNumber();
      } else if (insertErr.code === '23505') {
        setError('This student could not be saved because of a duplicate record. Please try submitting again.');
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
          sid,
          name:      form.full_name,
          class:     classes.find((c) => c.id === form.class_id)?.class_name || '',
        },
      });
    }

    // The student is saved. Create the fees ticked on the form. A problem here never undoes the admission: the
    // fee list is shown again after saving, or the fees can be created from the Fee Structure screen ("Update dues").
    setFeePlan(null); setFeePlanFailed(false); setFeePicks({}); setFeeError(''); setFeeResult(null); setFeeSkipped(false);
    const previewReady = Array.isArray(feePreview) && !feePreviewBusy;
    if (previewReady && feePreview.length === 0) {
      setFeePlan([]);
    } else if (previewReady) {
      const ids = feePreview.filter((f) => isTickedOnForm(f)).map((f) => f.structure_id);
      if (ids.length === 0) {
        setFeeSkipped(true);
      } else {
        const { data: billed, error: billErr } = await supabase.rpc('bill_student_fees', { p_student: newStudent.id, p_year: feeYear, p_structures: ids });
        if (billErr) {
          console.error('Creating the fees for the new student failed:', billErr);
          await loadFeePlan(newStudent.id);
          setFeeError(billErr.message || 'Could not create the fees. Please try again.');
        } else {
          setFeeResult(billed);
        }
      }
    } else {
      await loadFeePlan(newStudent.id);
    }

    clearDraft();
    resetValidation();
    setSaving(false);
    setAdmitted(newStudent);
  }

  // A fee is charged from the form when it has an amount and the person has not unticked it.
  function isTickedOnForm(f) {
    return f.amount !== null && f.amount !== undefined && !feeUnticked[f.structure_id];
  }

  async function loadFeePlan(studentId) {
    setFeePlan(null); setFeePlanFailed(false); setFeePicks({}); setFeeError(''); setFeeResult(null); setFeeSkipped(false);
    const { data, error: planErr } = await supabase.rpc('student_fee_plan', { p_student: studentId, p_year: feeYear });
    if (planErr) {
      console.error('Loading the fees for the new student failed:', planErr);
      setFeePlanFailed(true);
      return;
    }
    const plan = Array.isArray(data) ? data : [];
    setFeePlan(plan);
    // Every fee that has an amount and is not already charged starts ticked.
    const picks = {};
    plan.forEach((f) => { if (f.amount !== null && f.amount !== undefined && !f.already_billed) picks[f.structure_id] = true; });
    setFeePicks(picks);
  }

  async function createTickedFees() {
    const ids = Object.keys(feePicks).filter((k) => feePicks[k]);
    if (ids.length === 0) { setFeeError('Tick at least one fee, or choose "Skip for now".'); return; }
    setFeeBusy(true);
    setFeeError('');
    const { data, error: billErr } = await supabase.rpc('bill_student_fees', { p_student: admitted.id, p_year: feeYear, p_structures: ids });
    setFeeBusy(false);
    if (billErr) {
      console.error('Creating the fees for the new student failed:', billErr);
      setFeeError(billErr.message || 'Could not create the fees. Please try again.');
      return;
    }
    setFeeResult(data);
  }

  function admitAnother() {
    setForm(emptyForm());
    setAdmitted(null);
    setError('');
    setFeePlan(null); setFeePlanFailed(false); setFeePicks({}); setFeeError(''); setFeeResult(null); setFeeSkipped(false);
    setYearChoice(''); setFeeUnticked({}); setAdmNoTaken(null); setDupWarn(null);
    loadSuggestedNumber();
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

          {/* Fees for this student, from the Fee Structure — tick what to charge now */}
          {feePlanFailed && (
            <div style={{ background: 'rgba(232,160,32,0.06)', border: '1px solid rgba(232,160,32,0.2)', borderRadius: 10, padding: '10px 14px', marginBottom: 16, fontSize: 12, color: '#E8A020' }}>
              The fees for this student could not be loaded just now. The student is saved. Create the fees from the Fee Structure screen ("Update dues").
            </div>
          )}
          {feePlan && feePlan.length === 0 && (
            <div style={{ background: 'rgba(232,160,32,0.06)', border: '1px solid rgba(232,160,32,0.2)', borderRadius: 10, padding: '10px 14px', marginBottom: 16, fontSize: 12, color: '#E8A020' }}>
              No fees are set up for this class in {feeYear} yet. Add them on the Fee Structure screen — they will then appear for new admissions.
            </div>
          )}
          {feePlan && feePlan.length > 0 && !feeResult && !feeSkipped && (
            <div style={{ ...S.card, border: '1px solid rgba(232,160,32,0.3)' }}>
              <p style={{ fontSize: 12, color: '#E8A020', fontWeight: 600, margin: '0 0 4px' }}>Fees for {admitted.full_name} · {feeYear}</p>
              <p style={{ fontSize: 11, color: 'rgba(255,255,255,0.4)', margin: '0 0 12px' }}>
                Untick anything the school is waiving or will charge later, then confirm.
              </p>
              {feePlan.map((f) => {
                const hasAmount = f.amount !== null && f.amount !== undefined;
                const disabled = !hasAmount || f.already_billed;
                return (
                  <label key={f.structure_id} htmlFor={`adm-fee-${f.structure_id}`}
                    style={{ display: 'flex', alignItems: 'flex-start', gap: 10, padding: '10px 0', borderBottom: '1px solid rgba(255,255,255,0.05)', opacity: disabled ? 0.6 : 1, cursor: disabled ? 'default' : 'pointer' }}>
                    <input type="checkbox" id={`adm-fee-${f.structure_id}`} name={`adm-fee-${f.structure_id}`} disabled={disabled} checked={!!feePicks[f.structure_id]}
                      onChange={(e) => setFeePicks((p) => ({ ...p, [f.structure_id]: e.target.checked }))}
                      style={{ marginTop: 2, accentColor: '#E8A020', width: 16, height: 16, flexShrink: 0 }} />
                    <span style={{ flex: 1, minWidth: 0 }}>
                      <span style={{ display: 'block', fontSize: 13, color: '#fff' }}>{f.fee_type}</span>
                      <span style={{ display: 'block', fontSize: 11, color: 'rgba(255,255,255,0.4)', marginTop: 2 }}>
                        {String(f.frequency || 'one_time').replace('_', ' ')}{f.due_date ? ` · due ${f.due_date}` : ''}
                        {f.already_billed ? ' · already charged' : ''}
                      </span>
                      {!hasAmount && <span style={{ display: 'block', fontSize: 11, color: '#E8A020', marginTop: 2 }}>{f.reason || 'Amount cannot be worked out yet'} — charge it later from the Fee Structure screen.</span>}
                    </span>
                    <span style={{ fontSize: 13, color: '#E8A020', fontWeight: 600, flexShrink: 0 }}>{hasAmount ? currency(f.amount) : '—'}</span>
                  </label>
                );
              })}
              {feeError && (
                <div style={{ background: 'rgba(224,90,90,0.08)', border: '1px solid rgba(224,90,90,0.2)', borderRadius: 8, padding: '8px 12px', marginTop: 12, fontSize: 12, color: '#E05A5A' }}>⚠️ {feeError}</div>
              )}
              {(() => {
                const ticked = feePlan.filter((f) => feePicks[f.structure_id] && f.amount !== null && f.amount !== undefined);
                const total = ticked.reduce((sum, f) => sum + Number(f.amount), 0);
                return (
                  <div style={{ display: 'flex', gap: 8, marginTop: 14 }}>
                    <button type="button" onClick={() => { setFeeSkipped(true); setFeeError(''); }} disabled={feeBusy}
                      style={{ flex: 1, padding: 11, border: '1px solid rgba(255,255,255,0.1)', borderRadius: 8, background: 'transparent', color: 'rgba(255,255,255,0.5)', cursor: 'pointer', fontSize: 13, fontFamily: 'inherit' }}>
                      Skip for now
                    </button>
                    <button type="button" onClick={createTickedFees} disabled={feeBusy || ticked.length === 0}
                      style={{ flex: 2, padding: 11, border: 'none', borderRadius: 8, background: (feeBusy || ticked.length === 0) ? 'rgba(255,255,255,0.08)' : '#E8A020', color: (feeBusy || ticked.length === 0) ? 'rgba(255,255,255,0.3)' : '#111113', fontWeight: 700, cursor: (feeBusy || ticked.length === 0) ? 'not-allowed' : 'pointer', fontSize: 13, fontFamily: 'inherit' }}>
                      {feeBusy ? 'Creating...' : `Create ${ticked.length} fee${ticked.length === 1 ? '' : 's'} · ${currency(total)}`}
                    </button>
                  </div>
                );
              })()}
            </div>
          )}
          {feeResult && (
            <div style={{ background: 'rgba(106,170,144,0.08)', border: '1px solid rgba(106,170,144,0.25)', borderRadius: 10, padding: '10px 14px', marginBottom: 16, fontSize: 13, color: '#6AAA90' }}>
              ✅ {feeResult.billed} fee{feeResult.billed === 1 ? '' : 's'} created — {currency(feeResult.total)} to collect.
              {feeResult.already > 0 ? ` ${feeResult.already} already charged.` : ''}
              {feeResult.skipped?.length > 0 ? ` ${feeResult.skipped.length} could not be worked out yet (${feeResult.skipped.map((x) => x.fee_type).join(', ')}).` : ''}
            </div>
          )}
          {feeSkipped && !feeResult && (
            <div style={{ background: 'rgba(232,160,32,0.06)', border: '1px solid rgba(232,160,32,0.2)', borderRadius: 10, padding: '10px 14px', marginBottom: 16, fontSize: 12, color: '#E8A020' }}>
              No fees were created for this student. Create them later from the Fee Structure screen ("Update dues").
            </div>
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
            New Student
          </h1>
        </div>

        {/* Draft restore banner */}
        {hasDraft && (
          <DraftBanner
            lastSaved={lastSaved}
            onRestore={() => setForm(freshDraft(restoreDraft()))}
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
              onBlur={(n, v) => { touch(n, v); checkAdmissionNo(v); }}
              error={errors.admission_no}
              touched={touched.admission_no}
              required
              placeholder="e.g. 2025-001"
              hint="Must be unique in this school"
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

          {(admNoTaken || (suggestedNo && form.admission_no.trim() !== suggestedNo)) && (
            <div style={{ marginTop: -6, marginBottom: 16 }}>
              {admNoTaken && (
                <p style={{ margin: '0 0 4px', fontSize: 12, color: '#E05A5A' }}>
                  ⚠ This number is already used in this school{admNoTaken.name ? ` (${admNoTaken.name})` : ''}.
                </p>
              )}
              {suggestedNo && form.admission_no.trim() !== suggestedNo && (
                <p style={{ margin: 0, fontSize: 12, color: 'rgba(255,255,255,0.5)' }}>
                  Next number in your school: <span style={{ color: '#E8A020', fontWeight: 600 }}>{suggestedNo}</span>{' '}
                  <button type="button" onClick={() => update('admission_no', suggestedNo)}
                    style={{ background: 'transparent', border: '1px solid rgba(232,160,32,0.4)', borderRadius: 6, color: '#E8A020', fontSize: 11, padding: '2px 8px', cursor: 'pointer', fontFamily: 'inherit' }}>
                    Use it
                  </button>
                </p>
              )}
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

          <FormField
            label="Distance from school, in km (optional)"
            name="distance_from_school_km"
            type="number"
            value={form.distance_from_school_km}
            onChange={update}
            onBlur={touch}
            error={errors.distance_from_school_km}
            touched={touched.distance_from_school_km}
            maxLength={5}
            placeholder="e.g. 4.5"
            hint="Used to price the transport fee when transport is assigned later"
          />
        </div>

        {/* Fees for the chosen class, from the Fee Structure — nothing is created until the student is admitted */}
        {(() => {
          const typeLabel = form.student_type === 'hostel' ? 'Hostel' : 'Day Scholar';
          const hasAmount = (f) => f.amount !== null && f.amount !== undefined;
          const priced = (feePreview || []).filter(hasAmount);
          const later = (feePreview || []).filter((f) => !hasAmount(f));
          const ticked = priced.filter((f) => !feeUnticked[f.structure_id]);
          const total = ticked.reduce((sum, f) => sum + Number(f.amount), 0);
          const note = { background: 'rgba(232,160,32,0.06)', border: '1px solid rgba(232,160,32,0.2)', borderRadius: 10, padding: '10px 14px', fontSize: 12, color: '#E8A020' };
          return (
            <div style={{ ...S.card, border: '1px solid rgba(232,160,32,0.3)' }} data-testid="admission-fee-panel">
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 12, marginBottom: 12 }}>
                <div>
                  <p style={{ ...S.sectionLabel, marginBottom: 4 }}>Fees · ఫీజులు</p>
                  <p style={{ margin: 0, fontSize: 11, color: 'rgba(255,255,255,0.4)' }}>Showing fees for: {typeLabel}</p>
                </div>
                <div style={{ flexShrink: 0 }}>
                  <label htmlFor="adm-fee-year" style={{ display: 'block', fontSize: 11, color: 'rgba(255,255,255,0.35)', marginBottom: 4 }}>Academic year</label>
                  <select id="adm-fee-year" name="adm-fee-year" value={feeYear} onChange={(e) => setYearChoice(e.target.value)}
                    style={{ padding: '8px 10px', background: '#111113', border: '1px solid rgba(255,255,255,0.1)', borderRadius: 8, fontSize: 13, color: '#fff', outline: 'none', fontFamily: 'inherit', cursor: 'pointer' }}>
                    {yearChoices.map((y) => <option key={y} value={y}>{y}</option>)}
                  </select>
                </div>
              </div>

              {!form.class_id && (
                <p style={{ margin: 0, fontSize: 12, color: 'rgba(255,255,255,0.4)' }}>Choose a class to see its fees.</p>
              )}
              {form.class_id && feePreviewBusy && (
                <p style={{ margin: 0, fontSize: 12, color: 'rgba(255,255,255,0.4)' }}>Loading fees...</p>
              )}
              {form.class_id && feePreviewFailed && (
                <div style={note}>The fees could not be loaded just now. You can still admit the student and create the fees afterwards.</div>
              )}
              {form.class_id && !feePreviewBusy && feePreview && feePreview.length === 0 && (
                <div style={note}>No fees are set up for this class in {feeYear} yet. Add them on the Fee Structure screen. You can still admit the student.</div>
              )}

              {form.class_id && !feePreviewBusy && feePreview && feePreview.length > 0 && (
                <>
                  <p style={{ fontSize: 11, color: 'rgba(255,255,255,0.4)', margin: '0 0 4px' }}>
                    Untick anything the school is waiving or will charge later. The ticked fees are created when you admit the student.
                  </p>
                  {priced.map((f) => (
                    <label key={f.structure_id} htmlFor={`adm-prev-fee-${f.structure_id}`}
                      style={{ display: 'flex', alignItems: 'flex-start', gap: 10, padding: '10px 0', borderBottom: '1px solid rgba(255,255,255,0.05)', cursor: 'pointer' }}>
                      <input type="checkbox" id={`adm-prev-fee-${f.structure_id}`} name={`adm-prev-fee-${f.structure_id}`} checked={!feeUnticked[f.structure_id]}
                        onChange={(e) => setFeeUnticked((u) => ({ ...u, [f.structure_id]: !e.target.checked }))}
                        style={{ marginTop: 2, accentColor: '#E8A020', width: 16, height: 16, flexShrink: 0 }} />
                      <span style={{ flex: 1, minWidth: 0 }}>
                        <span style={{ display: 'block', fontSize: 13, color: '#fff' }}>{f.fee_type}</span>
                        <span style={{ display: 'block', fontSize: 11, color: 'rgba(255,255,255,0.4)', marginTop: 2 }}>
                          {String(f.frequency || 'one_time').replace('_', ' ')}{f.due_date ? ` · due ${f.due_date}` : ''}
                        </span>
                      </span>
                      <span style={{ fontSize: 13, color: '#E8A020', fontWeight: 600, flexShrink: 0 }}>{currency(f.amount)}</span>
                    </label>
                  ))}
                  {later.length > 0 && (
                    <>
                      <p style={{ fontSize: 11, color: 'rgba(255,255,255,0.35)', margin: '12px 0 0', letterSpacing: 1, textTransform: 'uppercase' }}>Charged later</p>
                      {later.map((f) => (
                        <div key={f.structure_id} style={{ display: 'flex', alignItems: 'flex-start', gap: 10, padding: '10px 0', borderBottom: '1px solid rgba(255,255,255,0.05)', opacity: 0.6 }}>
                          <span style={{ flex: 1, minWidth: 0 }}>
                            <span style={{ display: 'block', fontSize: 13, color: '#fff' }}>{f.fee_type}</span>
                            <span style={{ display: 'block', fontSize: 11, color: '#E8A020', marginTop: 2 }}>{f.reason || 'Amount cannot be worked out yet'}</span>
                          </span>
                          <span style={{ fontSize: 13, color: '#E8A020', fontWeight: 600, flexShrink: 0 }}>—</span>
                        </div>
                      ))}
                    </>
                  )}
                  <p style={{ margin: '12px 0 0', fontSize: 13, color: '#fff', fontWeight: 600 }}>
                    To charge now: {ticked.length} fee{ticked.length === 1 ? '' : 's'} · <span style={{ color: '#E8A020' }}>{currency(total)}</span>
                  </p>
                </>
              )}
            </div>
          );
        })()}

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

        {/* Looks like the same child — a warning, one more click to go on */}
        {dupWarn && (
          <div data-dup-warning="true" style={{ background: 'rgba(232,160,32,0.06)', border: '1px solid rgba(232,160,32,0.25)', borderRadius: 10, padding: '12px 14px', marginBottom: 12, fontSize: 13, color: '#E8A020' }}>
            A student with the same name, date of birth and father's name is already admitted: {dupWarn.full_name} ({dupWarn.sid}{dupWarn.classes?.class_name ? `, ${dupWarn.classes.class_name}` : ''}).
            <div style={{ marginTop: 8, display: 'flex', gap: 8 }}>
              <button type="button" onClick={() => save({ skipDup: true })} disabled={saving}
                style={{ padding: '8px 14px', border: 'none', borderRadius: 8, background: '#E8A020', color: '#111113', fontWeight: 700, cursor: 'pointer', fontSize: 12, fontFamily: 'inherit' }}>
                This is a different child — admit anyway
              </button>
            </div>
          </div>
        )}

        {/* Submit */}
        <button
          onClick={() => save()}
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
      </div>

      <SchoolNav />
      <BugReporter screenName="student_admission" />
    </div>
  );
}