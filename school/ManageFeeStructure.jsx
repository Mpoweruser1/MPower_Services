// school/ManageFeeStructure.jsx — UPDATED (fee categories, who the fee applies to, rate-based fees, edit / turn off; a duplicate fee is refused; "New academic year" panel: next year's fees with a percent / amount change, promote, dues, skipped students; mid-year fee change)
// A fee is defined once here; "Generate dues" then creates the due for every matching student.
// The amount can be fixed, or worked out per student: hostel fee by room type + sharing, transport fee by distance.
// Concessions (set on the student's page) are applied automatically. A due that already has a payment is never changed.
import React, { useState, useEffect } from 'react';
import { Link } from 'react-router-dom';
import { supabase } from '../lib/supabaseClient';
import { useTenant } from '../context/TenantContext';
import SchoolNav from '../shared/SchoolNav';
import BugReporter from '../shared/BugReporter';
import { findDuplicateFeeStructure, duplicateFeeMessage } from '../shared/feeStructureLogic';
import { tenantAcademicYear, academicYearStartingIn, istToday, fmtIstDate } from '../shared/schoolDates';
import {
  ROUND_STEPS, buildNextYearLines, nextYearInsertRows, lineProblem,
  buildChangeLines, changeUpdates, parseRupees, promotionDoneFor, amountLooksOff, feeDuesRisk,
} from '../shared/feeYearRollover';

function currency(n) { return `₹${Number(n || 0).toLocaleString('en-IN')}`; }

const CATEGORIES = [
  ['tuition', 'Tuition'], ['admission', 'Admission'], ['hostel', 'Hostel'], ['transport', 'Transport'],
  ['computer', 'Computer lab'], ['exam', 'Exam'], ['books_uniform', 'Books & uniform'], ['activities', 'Activities'], ['other', 'Other'],
];
const CATEGORY_LABEL = Object.fromEntries(CATEGORIES);
const FREQUENCIES = [['one_time', 'One time'], ['monthly', 'Monthly'], ['term', 'Per term'], ['yearly', 'Yearly']];
const FREQUENCY_LABEL = Object.fromEntries(FREQUENCIES);
const APPLIES = [['all', 'All students'], ['hostel', 'Hostel students only'], ['day_scholar', 'Day scholars only'], ['transport', 'Students on transport']];
const APPLIES_LABEL = Object.fromEntries(APPLIES);
const PRICING = [['fixed', 'Fixed amount'], ['hostel_room', 'By hostel room type & sharing'], ['transport_distance', 'By distance from school']];

// Shown when the database refuses a duplicate that the screen's own check did not catch (for example a fee made a moment ago on another device).
const DUPLICATE_FALLBACK = 'A fee with this name already exists for this class (or for all classes) in this academic year. Use "Edit" on that fee, or give this one a different name.';

const S = {
  page: { fontFamily: "'Inter', -apple-system, sans-serif", background: '#1C1C1E', minHeight: '100vh', color: '#fff', paddingBottom: 100 },
  inner: { maxWidth: 680, margin: '0 auto', padding: '24px 20px' },
  card: { background: '#161618', border: '1px solid rgba(255,255,255,0.07)', borderRadius: 12, padding: 16, marginBottom: 12 },
  input: { width: '100%', padding: '10px 14px', background: '#111113', border: '1px solid rgba(255,255,255,0.1)', borderRadius: 8, fontSize: 14, color: '#fff', outline: 'none', boxSizing: 'border-box', fontFamily: 'inherit' },
  label: { fontSize: 11, color: 'rgba(255,255,255,0.35)', marginBottom: 5, display: 'block' },
};

// The school year comes from the school's own start date (Business Details, default 1 June), the same rule
// the admission screen uses. The year can be changed on the form, e.g. to prepare next year's fees early.
const EMPTY_FORM = (academicYear) => ({
  fee_type: '', category: 'tuition', frequency: 'one_time', applies_to: 'all', pricing: 'fixed',
  amount: '', due_date: '', class_id: '', academic_year: academicYear,
});

export default function ManageFeeStructure() {
  const { tenant } = useTenant();
  const [classes, setClasses] = useState([]);
  const [structures, setStructures] = useState([]);
  const [gaps, setGaps] = useState([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState('');
  const thisYear = tenantAcademicYear(tenant);
  const yearChoices = [thisYear.startYear - 1, thisYear.startYear, thisYear.startYear + 1]
    .map((y) => academicYearStartingIn(y, tenant?.academicYearStartMonth || 6, tenant?.academicYearStartDay || 1).label);
  const [form, setForm] = useState(EMPTY_FORM(thisYear.label));
  const [preview, setPreview] = useState(null); // { id, name, result }
  const [editing, setEditing] = useState(null); // { id, fee_type, amount, due_date, pricing }
  const [showGaps, setShowGaps] = useState(false);

  // "New academic year" panel (10-12-2026): copy this year's fees into next year with a percent / amount
  // change, promote, create the dues, check who was skipped -- in that order. Also a mid-year change.
  const nextYearInfo = academicYearStartingIn(thisYear.startYear + 1, tenant?.academicYearStartMonth || 6, tenant?.academicYearStartDay || 1);
  const nextYear = nextYearInfo.label;
  const [yrOpen, setYrOpen] = useState(false);
  const [yrMode, setYrMode] = useState('next'); // 'next' | 'change'
  const [yrChange, setYrChange] = useState({ mode: 'percent', direction: 'increase', value: '', step: 1 });
  const [yrLines, setYrLines] = useState(null); // lines being reviewed; null until "Show new amounts"
  const [yrBusy, setYrBusy] = useState(false);
  const [yrMsg, setYrMsg] = useState('');
  const [promoDone, setPromoDone] = useState(null); // true / false, or null when it could not be checked
  const [movedOther, setMovedOther] = useState(false);
  const [duesCount, setDuesCount] = useState(null);
  const [bulk, setBulk] = useState(null); // { phase: 'preview' | 'done', rows, totals }
  const [concCount, setConcCount] = useState(null); // students with an active concession
  const [riskTick, setRiskTick] = useState(false); // "I understand" for a risky Update dues

  useEffect(() => { if (tenant?.appId) { loadClasses(); loadStructures(); loadGaps(); } }, [tenant?.appId]);
  useEffect(() => { if (tenant?.appId && !loading) loadYearStatus(); }, [tenant?.appId, loading, structures, yrOpen]); // also fresh every time the panel is opened

  async function loadClasses() {
    const { data } = await supabase.from('classes').select('id, class_name').eq('app_id', tenant.appId).order('class_order');
    setClasses(data || []);
  }

  async function loadStructures() {
    setLoading(true);
    const { data, error } = await supabase.from('fee_structure')
      .select('id, fee_type, amount, due_date, academic_year, class_id, category, frequency, applies_to, pricing, active, classes(class_name)')
      .eq('app_id', tenant.appId).order('created_at', { ascending: false });
    if (error) { console.error('Loading fee structures failed:', error); setMessage(error.message || 'Could not load fees.'); }
    setStructures(data || []);
    setLoading(false);
  }

  async function loadGaps() {
    const { data, error } = await supabase.rpc('school_fee_setup_gaps');
    if (error) { console.error('Loading fee setup gaps failed:', error); return; }
    setGaps(data || []);
  }

  function setPricing(pricing) {
    setForm((f) => ({
      ...f, pricing,
      applies_to: pricing === 'hostel_room' ? 'hostel' : pricing === 'transport_distance' ? 'transport' : f.applies_to,
      category: pricing === 'hostel_room' ? 'hostel' : pricing === 'transport_distance' ? 'transport' : f.category,
    }));
  }

  async function runPreview(structureId, name) {
    const { data, error } = await supabase.rpc('generate_fee_dues', { p_structure: structureId, p_dry_run: true });
    if (error) { console.error('Fee preview failed:', error); setMessage(error.message || 'Could not work out the dues.'); return false; }
    setRiskTick(false);
    setPreview({ id: structureId, name, result: data });
    return true;
  }

  async function createFee() {
    setMessage('');
    if (!form.fee_type.trim()) { setMessage('Fee name is required.'); return; }
    if (form.pricing === 'fixed' && (!form.amount || Number(form.amount) <= 0)) { setMessage('Enter the amount.'); return; }

    // The same fee twice would bill every matching student twice, so it is refused (the database refuses it too).
    const existing = findDuplicateFeeStructure(structures, form);
    if (existing) { setMessage(duplicateFeeMessage(existing, form)); return; }

    setSaving(true);
    const { data: structure, error } = await supabase.from('fee_structure').insert({
      app_id: tenant.appId,
      class_id: form.class_id || null,
      fee_type: form.fee_type.trim(),
      amount: form.pricing === 'fixed' ? Number(form.amount) : 0,
      due_date: form.due_date || null,
      academic_year: form.academic_year,
      category: form.category, frequency: form.frequency, applies_to: form.applies_to, pricing: form.pricing,
    }).select().single();
    if (error) {
      console.error('Creating fee failed:', error);
      setSaving(false);
      setMessage(error.code === '23505' ? DUPLICATE_FALLBACK : (error.message || 'Failed to create the fee.'));
      return;
    }
    setForm(EMPTY_FORM(form.academic_year));
    await loadStructures();
    await runPreview(structure.id, structure.fee_type);
    setSaving(false);
  }

  async function confirmGenerate() {
    setSaving(true);
    const { data, error } = await supabase.rpc('generate_fee_dues', { p_structure: preview.id, p_dry_run: false });
    setSaving(false);
    if (error) { console.error('Generating dues failed:', error); setMessage(error.message || 'Generating dues failed.'); return; }
    setMessage(`✅ Dues generated for ${data.billed} student${data.billed === 1 ? '' : 's'} — ${currency(data.total)} in total${data.skipped.length ? `. ${data.skipped.length} skipped (see below).` : '.'}`);
    setPreview({ ...preview, result: data, done: true });
    loadGaps();
  }

  async function toggleActive(s) {
    const { error } = await supabase.from('fee_structure').update({ active: !s.active }).eq('id', s.id);
    if (error) { console.error('Toggling fee failed:', error); setMessage(error.message || 'Could not update the fee.'); return; }
    loadStructures();
  }

  async function saveEdit() {
    if (!editing.fee_type.trim()) { setMessage('Fee name is required.'); return; }
    if (editing.pricing === 'fixed' && (!editing.amount || Number(editing.amount) <= 0)) { setMessage('Enter the amount.'); return; }
    // Renaming a fee to the name of another one would create the same clash as adding it twice.
    const current = structures.find((x) => x.id === editing.id);
    if (current) {
      const clash = findDuplicateFeeStructure(structures, { fee_type: editing.fee_type, class_id: current.class_id, academic_year: current.academic_year }, editing.id);
      if (clash) { setMessage(duplicateFeeMessage(clash, { fee_type: editing.fee_type, class_id: current.class_id, academic_year: current.academic_year })); return; }
    }
    const patch = { fee_type: editing.fee_type.trim(), due_date: editing.due_date || null };
    if (editing.pricing === 'fixed') patch.amount = Number(editing.amount);
    const { error } = await supabase.from('fee_structure').update(patch).eq('id', editing.id);
    if (error) { console.error('Editing fee failed:', error); setMessage(error.code === '23505' ? DUPLICATE_FALLBACK : (error.message || 'Could not save the change.')); return; }
    setEditing(null);
    setMessage('✅ Saved. Use "Update dues" on this fee to apply it to students who have not paid yet.');
    loadStructures();
  }

  // ---- New academic year panel -------------------------------------------------------------------
  const nextFees = structures.filter((s) => s.academic_year === nextYear && s.active);

  async function loadYearStatus() {
    // Step 2: has a promotion to next year been run (and not undone)?
    const { data: batches, error: bErr } = await supabase.from('promotion_batches')
      .select('id, to_academic_year, status').eq('app_id', tenant.appId);
    if (bErr) { console.error('Checking promotion failed:', bErr); setPromoDone(null); }
    else setPromoDone(promotionDoneFor(batches, nextYear));
    // Concessions are not tied to a year, so every active one also applies to next year's dues.
    const { count: concN, error: cErr } = await supabase.from('fee_concessions').select('id', { count: 'exact', head: true }).eq('app_id', tenant.appId).eq('active', true);
    if (cErr) { console.error('Counting concessions failed:', cErr); setConcCount(null); }
    else setConcCount(concN || 0);
    // Step 3: how many dues already exist for next year's fees?
    const ids = nextFees.map((s) => s.id);
    let total = 0;
    for (let i = 0; i < ids.length; i += 150) {
      const { count, error } = await supabase.from('fee_dues').select('id', { count: 'exact', head: true }).in('fee_structure_id', ids.slice(i, i + 150));
      if (error) { console.error('Counting dues failed:', error); setDuesCount(null); return; }
      total += count || 0;
    }
    setDuesCount(total);
  }

  function switchYrMode(mode) { setYrMode(mode); setYrLines(null); setYrMsg(''); }

  function showNewAmounts() {
    setYrMsg('');
    setYrLines(yrMode === 'next'
      ? buildNextYearLines(structures, { fromYear: thisYear.label, toYear: nextYear, change: yrChange })
      : buildChangeLines(structures, { year: thisYear.label, change: yrChange }));
  }

  function setYrLine(index, patch) { setYrLines((ls) => ls.map((l, i) => (i === index ? { ...l, ...patch } : l))); }

  async function saveNextYearFees() {
    setYrMsg('');
    const picked = (yrLines || []).filter((l) => l.picked && l.status === 'new');
    if (picked.some((l) => lineProblem(l))) { setYrMsg('Fix the amounts marked in red first.'); return; }
    const rows = nextYearInsertRows(yrLines, { appId: tenant.appId, toYear: nextYear });
    if (rows.length === 0) { setYrMsg('Nothing to create — tick at least one fee.'); return; }
    setYrBusy(true);
    const { data, error } = await supabase.from('fee_structure').insert(rows).select('id');
    setYrBusy(false);
    if (error) {
      console.error('Creating next year fees failed:', error);
      setYrMsg(error.code === '23505'
        ? 'One of these fees already exists for next year, so nothing was created. Close this list and press "Show new amounts" again to see the current state.'
        : (error.message || 'Could not create the fees.'));
      return;
    }
    if ((data || []).length !== rows.length) { setYrMsg('Not all the fees were saved. You may not have permission to create fees. Nothing more was changed.'); loadStructures(); return; }
    setYrLines(null);
    setYrMsg(`✅ ${rows.length} fee${rows.length === 1 ? '' : 's'} created for ${nextYear}. Next: step 2, promote your students.`);
    loadStructures();
  }

  async function saveYearChange() {
    setYrMsg('');
    const ups = changeUpdates(yrLines);
    if (ups.length === 0) { setYrMsg('No amount has changed — tick a fee and check its new amount.'); return; }
    if (!window.confirm(`Change the amount of ${ups.length} fee${ups.length === 1 ? '' : 's'} for ${thisYear.label}? Students who have already paid something on a fee keep their old amount. Use "Update dues" on each fee afterwards.`)) return;
    setYrBusy(true);
    let saved = 0;
    for (const u of ups) {
      const { data, error } = await supabase.from('fee_structure').update({ amount: u.amount }).eq('id', u.id).select('id');
      if (error || !data || data.length !== 1) {
        if (error) console.error('Changing fee amount failed:', error);
        setYrBusy(false);
        setYrMsg(`${saved} fee${saved === 1 ? '' : 's'} saved, then it stopped: ${error?.message || 'you may not have permission to change fees'}. Press "Show new amounts" to see where it stands.`);
        loadStructures();
        return;
      }
      saved += 1;
    }
    setYrBusy(false);
    setYrLines(null);
    setYrMsg(promoDone === true
      ? `✅ ${saved} fee amount${saved === 1 ? '' : 's'} saved for ${thisYear.label}. Students were already promoted, so do not press "Update dues" on ${thisYear.label} fees without asking the Principal.`
      : `✅ ${saved} fee amount${saved === 1 ? '' : 's'} saved for ${thisYear.label}. Now press "Update dues" on each of these fees to apply it to students who have not paid.`);
    loadStructures();
  }

  async function bulkDues(dryRun) {
    setYrMsg('');
    if (!dryRun) {
      const t = bulk?.totals;
      if (!window.confirm(`Create ${t?.billed ?? 0} dues, ${currency(t?.total)} in total, for ${nextYear}? Students will see them straight away. There is no one-click undo for dues.`)) return;
    }
    setYrBusy(true);
    const rows = [];
    for (const s of nextFees) {
      const { data, error } = await supabase.rpc('generate_fee_dues', { p_structure: s.id, p_dry_run: dryRun });
      if (error) {
        console.error('Next year dues failed:', error);
        setYrBusy(false);
        setYrMsg(`${s.fee_type}: ${error.message || 'could not work out the dues'}${rows.length ? `. ${rows.length} fee${rows.length === 1 ? ' was' : 's were'} already done before this.` : '.'}`);
        if (!dryRun) { loadYearStatus(); loadGaps(); }
        return;
      }
      rows.push({ id: s.id, name: s.fee_type, result: data });
    }
    const totals = rows.reduce((t, r) => ({
      billed: t.billed + (r.result.billed || 0), total: t.total + Number(r.result.total || 0),
      skipped: t.skipped + (r.result.skipped?.length || 0), kept: t.kept + (r.result.kept_paid || 0),
    }), { billed: 0, total: 0, skipped: 0, kept: 0 });
    setBulk({ phase: dryRun ? 'preview' : 'done', rows, totals });
    setYrBusy(false);
    if (!dryRun) { loadYearStatus(); loadGaps(); }
  }

  const previewStruct = preview ? structures.find((x) => x.id === preview.id) : null;
  const previewRisk = preview && !preview.done ? feeDuesRisk({ feeYear: previewStruct?.academic_year, thisYear: thisYear.label, promotionDone: promoDone }) : '';
  const stepsUnlocked = promoDone === true || movedOther;
  const yrOk = yrMsg.startsWith('✅');
  const yrInput = { ...S.input, width: 'auto', padding: '8px 10px', fontSize: 13 };
  const yrBtn = (color) => ({ padding: '9px 14px', border: `1px solid ${color}55`, borderRadius: 8, background: 'transparent', color, cursor: 'pointer', fontSize: 13, fontFamily: 'inherit' });
  const yrBadge = (done) => ({ width: 22, height: 22, borderRadius: 11, flexShrink: 0, display: 'inline-flex', alignItems: 'center', justifyContent: 'center', fontSize: 12, fontWeight: 700, background: done ? '#6AAA90' : 'rgba(255,255,255,0.08)', color: done ? '#111113' : 'rgba(255,255,255,0.5)' });
  const chip = (on) => ({ padding: '7px 12px', borderRadius: 16, border: `1px solid ${on ? '#E8A020' : 'rgba(255,255,255,0.12)'}`, background: on ? 'rgba(232,160,32,0.12)' : 'transparent', color: on ? '#E8A020' : 'rgba(255,255,255,0.55)', cursor: 'pointer', fontSize: 12, fontFamily: 'inherit' });

  const msgOk = message.startsWith('✅');
  const needsHostelSetup = (preview?.result?.skipped || []).some((x) => /room|sharing/i.test(x.reason));
  const needsDistanceSetup = (preview?.result?.skipped || []).some((x) => /distance|km/i.test(x.reason));

  return (
    <div style={S.page}>
      <style>{`@import url('https://fonts.googleapis.com/css2?family=Inter:wght@300;400;500;600;700&display=swap');`}</style>
      <div style={S.inner}>
        <div style={{ marginBottom: 20 }}>
          <p style={{ fontSize: 11, color: 'rgba(255,255,255,0.3)', letterSpacing: '2px', textTransform: 'uppercase', marginBottom: 4 }}>Setup</p>
          <h1 style={{ fontSize: 22, fontWeight: 600, color: '#fff', margin: 0 }}>Fee Structure</h1>
          <p style={{ fontSize: 12, color: 'rgba(255,255,255,0.3)', marginTop: 6 }}>
            Define a fee once — it creates the due for every matching student, which then shows up in Fee Collection.
          </p>
        </div>

        {message && (
          <div role="status" style={{ background: msgOk ? 'rgba(106,170,144,0.08)' : 'rgba(224,90,90,0.08)', border: `1px solid ${msgOk ? 'rgba(106,170,144,0.2)' : 'rgba(224,90,90,0.2)'}`, borderRadius: 10, padding: '10px 14px', marginBottom: 14, fontSize: 13, color: msgOk ? '#6AAA90' : '#E05A5A' }}>
            {message}
          </div>
        )}

        {gaps.length > 0 && (
          <div style={{ ...S.card, border: '1px solid rgba(232,160,32,0.25)', background: 'rgba(232,160,32,0.05)' }}>
            <button onClick={() => setShowGaps((v) => !v)} style={{ background: 'none', border: 'none', color: '#E8A020', fontSize: 13, fontWeight: 600, cursor: 'pointer', padding: 0, fontFamily: 'inherit', textAlign: 'left' }}>
              ⚠ {gaps.length} student{gaps.length === 1 ? '' : 's'} need setup before hostel / transport fees can be worked out {showGaps ? '▲' : '▼'}
            </button>
            {showGaps && (
              <div style={{ marginTop: 10 }}>
                {gaps.slice(0, 40).map((g) => (
                  <div key={`${g.kind}-${g.student_id}`} style={{ display: 'flex', justifyContent: 'space-between', gap: 10, fontSize: 12, padding: '5px 0', color: 'rgba(255,255,255,0.7)' }}>
                    <span>{g.name} <span style={{ color: 'rgba(255,255,255,0.35)' }}>({g.sid})</span></span>
                    <span style={{ color: '#E8A020', textAlign: 'right' }}>{g.kind === 'hostel' ? 'Hostel' : 'Transport'}: {g.reason}</span>
                  </div>
                ))}
                <p style={{ fontSize: 11, color: 'rgba(255,255,255,0.4)', margin: '10px 0 0' }}>
                  Hostel: set room types and put students in rooms on the <Link to="/school/hostel" style={{ color: '#5A9ADF' }}>Hostel</Link> screen. Transport: add distance bands on the <Link to="/school/transport" style={{ color: '#5A9ADF' }}>Transport</Link> screen and enter each student's distance on their <Link to="/school/student" style={{ color: '#5A9ADF' }}>student page</Link>.
                </p>
              </div>
            )}
          </div>
        )}

        {/* New academic year: next year's fees, promotion, dues, skipped students -- in that order */}
        <div style={{ ...S.card, border: '1px solid rgba(106,170,144,0.3)' }}>
          <button onClick={() => setYrOpen((v) => !v)} aria-expanded={yrOpen}
            style={{ background: 'none', border: 'none', color: '#6AAA90', fontSize: 13, fontWeight: 600, cursor: 'pointer', padding: 0, fontFamily: 'inherit', textAlign: 'left', width: '100%' }}>
            📅 New academic year — {nextYear} {yrOpen ? '▲' : '▼'}
          </button>
          {!yrOpen && (
            <p style={{ fontSize: 12, color: 'rgba(255,255,255,0.4)', margin: '6px 0 0' }}>
              Create next year's fees with a percent or amount change, promote students, and create the dues — in the right order. Also change this year's fees.
            </p>
          )}
          {yrOpen && (
            <div style={{ marginTop: 12 }}>
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: 12 }}>
                <button onClick={() => switchYrMode('next')} style={chip(yrMode === 'next')}>Create {nextYear} fees</button>
                <button onClick={() => switchYrMode('change')} style={chip(yrMode === 'change')}>Change {thisYear.label} fees</button>
              </div>

              {yrMsg && (
                <div role="status" style={{ background: yrOk ? 'rgba(106,170,144,0.08)' : 'rgba(224,90,90,0.08)', border: `1px solid ${yrOk ? 'rgba(106,170,144,0.2)' : 'rgba(224,90,90,0.2)'}`, borderRadius: 10, padding: '10px 14px', marginBottom: 12, fontSize: 13, color: yrOk ? '#6AAA90' : '#E05A5A' }}>
                  {yrMsg}
                </div>
              )}

              {/* Step 1 (or the mid-year change) */}
              <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 8 }}>
                {yrMode === 'next' && <span style={yrBadge(nextFees.length > 0)}>{nextFees.length > 0 ? '✓' : '1'}</span>}
                <p style={{ margin: 0, fontSize: 13, fontWeight: 600, color: '#fff' }}>
                  {yrMode === 'next' ? `Create ${nextYear} fees from ${thisYear.label}` : `Change the amount of ${thisYear.label} fees`}
                </p>
              </div>
              {yrMode === 'next' && nextFees.length > 0 && (
                <p style={{ fontSize: 12, color: '#6AAA90', margin: '0 0 8px' }}>{nextFees.length} fee{nextFees.length === 1 ? '' : 's'} already exist for {nextYear}.</p>
              )}
              {yrMode === 'change' && promoDone === true && (
                <p style={{ fontSize: 12, color: '#E8A020', margin: '0 0 10px' }}>
                  Students have already been promoted to {nextYear}. Do not press "Update dues" on {thisYear.label} fees now: students are in their new classes, so it would bill them {thisYear.label} fees of the new class.
                </p>
              )}
              <p style={{ fontSize: 11, color: 'rgba(255,255,255,0.4)', margin: '0 0 10px' }}>
                {yrMode === 'next'
                  ? `${thisYear.label} fees and dues are not changed. Hostel and transport fees are copied as they are — raise their rates on the Hostel and Transport screens.`
                  : 'Only fixed-amount fees are listed. Students who have already paid something on a fee keep their old amount.'}
              </p>
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center', marginBottom: 10 }}>
                <select aria-label="Change by" value={yrChange.mode} onChange={(e) => setYrChange((c) => ({ ...c, mode: e.target.value }))} style={{ ...yrInput, cursor: 'pointer' }}>
                  <option value="percent">Percent (%)</option>
                  <option value="amount">Amount (₹)</option>
                </select>
                <select aria-label="Increase or decrease" value={yrChange.direction} onChange={(e) => setYrChange((c) => ({ ...c, direction: e.target.value }))} style={{ ...yrInput, cursor: 'pointer' }}>
                  <option value="increase">Increase</option>
                  <option value="decrease">Decrease</option>
                </select>
                <input aria-label="Change value" inputMode="decimal" value={yrChange.value} placeholder={yrChange.mode === 'percent' ? 'e.g. 10' : 'e.g. 500'}
                  onChange={(e) => setYrChange((c) => ({ ...c, value: e.target.value.replace(/[^0-9.]/g, '') }))} style={{ ...yrInput, width: 90 }} />
                <select aria-label="Round to" value={yrChange.step} onChange={(e) => setYrChange((c) => ({ ...c, step: Number(e.target.value) }))} style={{ ...yrInput, cursor: 'pointer' }}>
                  {ROUND_STEPS.map((n) => <option key={n} value={n}>Round to ₹{n}</option>)}
                </select>
                <button onClick={showNewAmounts} style={yrBtn('#E8A020')}>{yrLines ? 'Recalculate' : 'Show new amounts'}</button>
              </div>
              {yrLines && <p style={{ fontSize: 11, color: 'rgba(255,255,255,0.35)', margin: '0 0 8px' }}>Each new amount can be edited. "Recalculate" works them all out again and replaces your edits.</p>}

              {yrLines && yrLines.length === 0 && (
                <p style={{ fontSize: 13, color: 'rgba(255,255,255,0.45)' }}>
                  {yrMode === 'next' ? `There are no active fees for ${thisYear.label} to copy.` : `There are no fixed-amount fees for ${thisYear.label}.`}
                </p>
              )}

              {yrLines && yrLines.length > 0 && (
                <div>
                  {yrLines.map((l, i) => {
                    const problem = yrMode === 'next' ? lineProblem(l) : '';
                    const exists = l.status === 'exists';
                    return (
                      <div key={l.sourceId || l.id} style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '9px 0', borderBottom: '1px solid rgba(255,255,255,0.05)', opacity: exists ? 0.5 : 1 }}>
                        <input type="checkbox" aria-label={`Include ${l.fee_type}`} checked={!!l.picked} disabled={exists} onChange={(e) => setYrLine(i, { picked: e.target.checked })} />
                        <div style={{ flex: 1, minWidth: 0 }}>
                          <p style={{ margin: 0, fontSize: 13, color: '#fff' }}>{l.fee_type}</p>
                          <p style={{ margin: '2px 0 0', fontSize: 11, color: 'rgba(255,255,255,0.4)' }}>
                            {l.className || 'All classes'}{exists ? ` · already exists for ${nextYear}` : ''}{yrMode === 'next' && !l.fixed ? ' · amount from the rate list' : ''}
                          </p>
                        </div>
                        {(yrMode === 'change' || l.fixed) && !exists && (
                          <>
                            <span style={{ fontSize: 12, color: 'rgba(255,255,255,0.45)', flexShrink: 0 }}>{currency(l.oldAmount)} →</span>
                            <input aria-label={`New amount for ${l.fee_type}`} inputMode="numeric" value={l.newAmount}
                              onChange={(e) => setYrLine(i, { newAmount: e.target.value.replace(/\D/g, ''), picked: true })}
                              style={{ ...yrInput, width: 90, borderColor: problem ? 'rgba(224,90,90,0.6)' : 'rgba(255,255,255,0.1)' }} />
                          </>
                        )}
                        {problem && <span style={{ fontSize: 11, color: '#E05A5A', flexShrink: 0 }}>{problem}</span>}
                        {!problem && !exists && (yrMode === 'change' || l.fixed) && amountLooksOff(l.oldAmount, l.newAmount) && (
                          <span style={{ fontSize: 11, color: '#E8A020', flexShrink: 0 }}>check: over 50% change</span>
                        )}
                      </div>
                    );
                  })}
                  <div style={{ marginTop: 12 }}>
                    {yrMode === 'next' ? (
                      <button onClick={saveNextYearFees} disabled={yrBusy}
                        style={{ width: '100%', padding: 11, border: 'none', borderRadius: 8, background: yrBusy ? 'rgba(255,255,255,0.08)' : '#6AAA90', color: '#111113', fontWeight: 700, cursor: yrBusy ? 'not-allowed' : 'pointer', fontSize: 13, fontFamily: 'inherit' }}>
                        {yrBusy ? 'Creating...' : `Create ${yrLines.filter((l) => l.picked && l.status === 'new').length} fee${yrLines.filter((l) => l.picked && l.status === 'new').length === 1 ? '' : 's'} for ${nextYear}`}
                      </button>
                    ) : (
                      <button onClick={saveYearChange} disabled={yrBusy}
                        style={{ width: '100%', padding: 11, border: 'none', borderRadius: 8, background: yrBusy ? 'rgba(255,255,255,0.08)' : '#E8A020', color: '#111113', fontWeight: 700, cursor: yrBusy ? 'not-allowed' : 'pointer', fontSize: 13, fontFamily: 'inherit' }}>
                        {yrBusy ? 'Saving...' : `Save ${changeUpdates(yrLines).length} new amount${changeUpdates(yrLines).length === 1 ? '' : 's'}`}
                      </button>
                    )}
                  </div>
                </div>
              )}

              {yrMode === 'next' && (
                <div style={{ marginTop: 18, borderTop: '1px solid rgba(255,255,255,0.07)', paddingTop: 14 }}>
                  {/* Step 2 */}
                  <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 6 }}>
                    <span style={yrBadge(promoDone === true)}>{promoDone === true ? '✓' : '2'}</span>
                    <p style={{ margin: 0, fontSize: 13, fontWeight: 600, color: '#fff' }}>Promote students</p>
                  </div>
                  <p style={{ fontSize: 12, margin: '0 0 6px', color: promoDone === true ? '#6AAA90' : 'rgba(255,255,255,0.5)' }}>
                    {promoDone === true && `Done — a promotion to ${nextYear} has been run.`}
                    {promoDone === false && `Not done yet. Students must be moved to their new classes before next year's dues are created. Only the Principal can run a promotion.`}
                    {promoDone === null && 'Could not check this right now. Open Promote Students to see.'}
                  </p>
                  {promoDone !== true && (
                    <Link to="/school/promote-students" style={{ fontSize: 12, color: '#5A9ADF' }}>Open Promote Students →</Link>
                  )}

                  {/* Step 3 */}
                  <div style={{ display: 'flex', alignItems: 'center', gap: 10, margin: '16px 0 6px' }}>
                    <span style={yrBadge(bulk?.phase === 'done')}>{bulk?.phase === 'done' ? '✓' : '3'}</span>
                    <p style={{ margin: 0, fontSize: 13, fontWeight: 600, color: '#fff' }}>Create the dues for {nextYear}</p>
                  </div>
                  {nextFees.length === 0 ? (
                    <p style={{ fontSize: 12, color: 'rgba(255,255,255,0.5)', margin: '0 0 6px' }}>Create next year's fees first (step 1).</p>
                  ) : (
                    <>
                      {duesCount !== null && <p style={{ fontSize: 12, color: 'rgba(255,255,255,0.5)', margin: '0 0 6px' }}>{duesCount} dues already exist for {nextYear}.</p>}
                      {promoDone !== true && (
                        <label style={{ display: 'flex', gap: 8, alignItems: 'flex-start', fontSize: 12, color: 'rgba(255,255,255,0.6)', margin: '0 0 8px', cursor: 'pointer' }}>
                          <input type="checkbox" checked={movedOther} onChange={(e) => { setMovedOther(e.target.checked); setBulk(null); }} style={{ marginTop: 2 }} />
                          <span>I moved the students to their new classes another way (not with Promote Students).</span>
                        </label>
                      )}
                      {!stepsUnlocked && <p style={{ fontSize: 12, color: '#E8A020', margin: '0 0 8px' }}>Locked until students are promoted: dues are made by each student's current class.</p>}
                      {concCount > 0 && <p style={{ fontSize: 12, color: '#E8A020', margin: '0 0 8px' }}>{concCount} active concession{concCount === 1 ? '' : 's'} will also apply to the {nextYear} dues (a concession is not tied to a year). Check them on the students' pages first.</p>}
                      <p style={{ fontSize: 12, color: istToday() < nextYearInfo.start ? '#E8A020' : 'rgba(255,255,255,0.5)', margin: '0 0 8px' }}>
                        {istToday() < nextYearInfo.start ? `The new year starts on ${fmtIstDate(nextYearInfo.start)}. ` : ''}Dues show straight away in Fee Collection, the parent view and Fee Analytics, so create them when {nextYear} begins. There is no one-click undo for dues.
                      </p>
                      {!bulk && (
                        <button onClick={() => bulkDues(true)} disabled={!stepsUnlocked || yrBusy}
                          style={{ ...yrBtn('#5A9ADF'), opacity: stepsUnlocked && !yrBusy ? 1 : 0.4, cursor: stepsUnlocked && !yrBusy ? 'pointer' : 'not-allowed' }}>
                          {yrBusy ? 'Working out...' : `Preview dues for ${nextFees.length} fee${nextFees.length === 1 ? '' : 's'}`}
                        </button>
                      )}
                      {bulk && (
                        <div style={{ background: '#111113', borderRadius: 8, padding: 12 }}>
                          <p style={{ margin: '0 0 8px', fontSize: 12, color: '#5A9ADF', fontWeight: 600 }}>{bulk.phase === 'done' ? 'Dues created' : 'Preview'} — {bulk.rows.length} fee{bulk.rows.length === 1 ? '' : 's'}</p>
                          <p style={{ margin: '0 0 4px', fontSize: 13, color: '#fff' }}>
                            {bulk.phase === 'done' ? 'Billed' : 'Will be billed'}: {bulk.totals.billed} due{bulk.totals.billed === 1 ? '' : 's'} · {currency(bulk.totals.total)} in total
                          </p>
                          <div style={{ margin: '8px 0' }}>
                            {bulk.rows.map((r) => {
                              const fs = structures.find((x) => x.id === r.id);
                              return (
                                <div key={r.id} style={{ display: 'flex', justifyContent: 'space-between', gap: 10, fontSize: 12, padding: '3px 0', color: 'rgba(255,255,255,0.7)' }}>
                                  <span>{r.name}{fs?.classes?.class_name ? ` (${fs.classes.class_name})` : ''}</span>
                                  <span style={{ flexShrink: 0 }}>{r.result.billed} student{r.result.billed === 1 ? '' : 's'} · {currency(r.result.total)}</span>
                                </div>
                              );
                            })}
                          </div>
                          {bulk.totals.kept > 0 && <p style={{ margin: '0 0 4px', fontSize: 12, color: 'rgba(255,255,255,0.5)' }}>{bulk.totals.kept} already have a payment and are left as they are.</p>}
                          {bulk.totals.skipped > 0 && <p style={{ margin: '0 0 4px', fontSize: 12, color: '#E8A020' }}>{bulk.totals.skipped} not billed — their amount cannot be worked out yet (see step 4).</p>}
                          <div style={{ display: 'flex', gap: 8, marginTop: 10 }}>
                            <button onClick={() => setBulk(null)} style={{ ...yrBtn('rgba(255,255,255,0.6)'), flex: 1 }}>{bulk.phase === 'done' ? 'Close' : 'Not now'}</button>
                            {bulk.phase === 'preview' && (
                              <button onClick={() => bulkDues(false)} disabled={yrBusy || bulk.totals.billed === 0}
                                style={{ flex: 2, padding: 10, border: 'none', borderRadius: 8, background: (yrBusy || bulk.totals.billed === 0) ? 'rgba(255,255,255,0.08)' : '#6AAA90', color: '#111113', fontWeight: 700, cursor: (yrBusy || bulk.totals.billed === 0) ? 'not-allowed' : 'pointer', fontSize: 13, fontFamily: 'inherit' }}>
                                {yrBusy ? 'Creating...' : `Create ${bulk.totals.billed} due${bulk.totals.billed === 1 ? '' : 's'}`}
                              </button>
                            )}
                          </div>
                        </div>
                      )}
                    </>
                  )}

                  {/* Step 4 */}
                  <div style={{ display: 'flex', alignItems: 'center', gap: 10, margin: '16px 0 6px' }}>
                    <span style={yrBadge(bulk?.phase === 'done' && gaps.length === 0)}>{bulk?.phase === 'done' && gaps.length === 0 ? '✓' : '4'}</span>
                    <p style={{ margin: 0, fontSize: 13, fontWeight: 600, color: '#fff' }}>Check who was skipped</p>
                  </div>
                  <p style={{ fontSize: 12, margin: 0, color: gaps.length > 0 ? '#E8A020' : 'rgba(255,255,255,0.5)' }}>
                    {gaps.length > 0
                      ? `${gaps.length} student${gaps.length === 1 ? '' : 's'} need setup before hostel / transport fees can be worked out — see the orange warning above. Fix them, then press "Update dues" on that fee.`
                      : 'Nobody is waiting for hostel or transport setup.'}
                  </p>
                </div>
              )}
            </div>
          )}
        </div>

        {/* Create */}
        <div style={{ ...S.card, border: '1px solid rgba(232,160,32,0.3)' }}>
          <p style={{ fontSize: 12, color: '#E8A020', fontWeight: 600, marginBottom: 14 }}>Create a fee</p>

          <div style={{ marginBottom: 10 }}>
            <label htmlFor="fee-struct-fee-type" style={S.label}>Fee name *</label>
            <input id="fee-struct-fee-type" name="fee-struct-fee-type" value={form.fee_type} onChange={(e) => setForm((f) => ({ ...f, fee_type: e.target.value }))} placeholder="e.g. Tuition Fee - Term 1" style={S.input} />
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10, marginBottom: 10 }}>
            <div>
              <label htmlFor="fee-struct-category" style={S.label}>Category</label>
              <select id="fee-struct-category" name="fee-struct-category" value={form.category} onChange={(e) => setForm((f) => ({ ...f, category: e.target.value }))} style={{ ...S.input, cursor: 'pointer' }}>
                {CATEGORIES.map(([k, l]) => <option key={k} value={k}>{l}</option>)}
              </select>
            </div>
            <div>
              <label htmlFor="fee-struct-frequency" style={S.label}>How often</label>
              <select id="fee-struct-frequency" name="fee-struct-frequency" value={form.frequency} onChange={(e) => setForm((f) => ({ ...f, frequency: e.target.value }))} style={{ ...S.input, cursor: 'pointer' }}>
                {FREQUENCIES.map(([k, l]) => <option key={k} value={k}>{l}</option>)}
              </select>
            </div>
          </div>

          <div style={{ marginBottom: 10 }}>
            <label htmlFor="fee-struct-pricing" style={S.label}>How the amount is set</label>
            <select id="fee-struct-pricing" name="fee-struct-pricing" value={form.pricing} onChange={(e) => setPricing(e.target.value)} style={{ ...S.input, cursor: 'pointer' }}>
              {PRICING.map(([k, l]) => <option key={k} value={k}>{l}</option>)}
            </select>
            {form.pricing === 'hostel_room' && <p style={{ fontSize: 11, color: 'rgba(255,255,255,0.4)', margin: '6px 0 0' }}>Each hostel student is charged the rate for their own room type and sharing (set on the Hostel screen).</p>}
            {form.pricing === 'transport_distance' && <p style={{ fontSize: 11, color: 'rgba(255,255,255,0.4)', margin: '6px 0 0' }}>Each student on transport is charged the rate for their distance band (set on the Transport screen).</p>}
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10, marginBottom: 10 }}>
            {form.pricing === 'fixed' ? (
              <div>
                <label htmlFor="fee-struct-amount" style={S.label}>Amount (₹) *</label>
                <input id="fee-struct-amount" name="fee-struct-amount" value={form.amount} onChange={(e) => setForm((f) => ({ ...f, amount: e.target.value.replace(/\D/g, '') }))} placeholder="15000" inputMode="numeric" style={S.input} />
              </div>
            ) : (
              <div>
                <label style={S.label}>Amount</label>
                <p style={{ margin: 0, padding: '10px 0', fontSize: 13, color: 'rgba(255,255,255,0.5)' }}>From the rate list</p>
              </div>
            )}
            <div>
              <label htmlFor="fee-struct-due-date" style={S.label}>Due date</label>
              <input id="fee-struct-due-date" name="fee-struct-due-date" type="date" value={form.due_date} onChange={(e) => setForm((f) => ({ ...f, due_date: e.target.value }))} style={S.input} />
            </div>
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10, marginBottom: 14 }}>
            <div>
              <label htmlFor="fee-struct-class-id" style={S.label}>Class</label>
              <select id="fee-struct-class-id" name="fee-struct-class-id" value={form.class_id} onChange={(e) => setForm((f) => ({ ...f, class_id: e.target.value }))} style={{ ...S.input, cursor: 'pointer' }}>
                <option value="">All classes</option>
                {classes.map((c) => <option key={c.id} value={c.id}>{c.class_name} only</option>)}
              </select>
            </div>
            <div>
              <label htmlFor="fee-struct-applies" style={S.label}>Charged to</label>
              <select id="fee-struct-applies" name="fee-struct-applies" value={form.applies_to} disabled={form.pricing !== 'fixed'}
                onChange={(e) => setForm((f) => ({ ...f, applies_to: e.target.value }))} style={{ ...S.input, cursor: form.pricing === 'fixed' ? 'pointer' : 'not-allowed', opacity: form.pricing === 'fixed' ? 1 : 0.6 }}>
                {APPLIES.map(([k, l]) => <option key={k} value={k}>{l}</option>)}
              </select>
            </div>
          </div>

          <div style={{ marginBottom: 14 }}>
            <label htmlFor="fee-struct-year" style={S.label}>Academic year</label>
            <select id="fee-struct-year" name="fee-struct-year" value={form.academic_year} onChange={(e) => setForm((f) => ({ ...f, academic_year: e.target.value }))} style={{ ...S.input, cursor: 'pointer' }}>
              {yearChoices.map((y) => <option key={y} value={y}>{y}</option>)}
            </select>
          </div>

          <button onClick={createFee} disabled={saving}
            style={{ width: '100%', padding: 12, border: 'none', borderRadius: 8, background: saving ? 'rgba(255,255,255,0.08)' : '#E8A020', color: '#111113', fontWeight: 700, cursor: saving ? 'not-allowed' : 'pointer', fontSize: 13, fontFamily: 'inherit' }}>
            {saving ? 'Working...' : 'Create fee & preview dues'}
          </button>
        </div>

        {/* Preview of the dues before they are created */}
        {preview && (
          <div style={{ ...S.card, border: '1px solid rgba(90,154,223,0.3)' }}>
            <p style={{ fontSize: 12, color: '#5A9ADF', fontWeight: 600, margin: '0 0 10px' }}>
              {preview.done ? 'Dues generated' : 'Preview'} — {preview.name}
            </p>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 8, marginBottom: 10 }}>
              {[
                ['Students matched', preview.result.matched],
                [preview.done ? 'Billed' : 'Will be billed', preview.result.billed],
                ['Total', currency(preview.result.total)],
              ].map(([l, v]) => (
                <div key={l} style={{ background: '#111113', borderRadius: 8, padding: 10, textAlign: 'center' }}>
                  <p style={{ margin: 0, fontSize: 16, fontWeight: 700 }}>{v}</p>
                  <p style={{ margin: '2px 0 0', fontSize: 10, color: 'rgba(255,255,255,0.4)' }}>{l}</p>
                </div>
              ))}
            </div>
            {preview.result.with_concession > 0 && <p style={{ fontSize: 12, color: '#6AAA90', margin: '0 0 6px' }}>{preview.result.with_concession} student{preview.result.with_concession === 1 ? '' : 's'} get a concession.</p>}
            {preview.result.kept_paid > 0 && <p style={{ fontSize: 12, color: 'rgba(255,255,255,0.5)', margin: '0 0 6px' }}>{preview.result.kept_paid} already have a payment and are left as they are.</p>}

            {preview.result.skipped.length > 0 && (
              <div style={{ background: 'rgba(232,160,32,0.06)', border: '1px solid rgba(232,160,32,0.2)', borderRadius: 8, padding: 10, margin: '8px 0' }}>
                <p style={{ margin: '0 0 6px', fontSize: 12, fontWeight: 600, color: '#E8A020' }}>{preview.result.skipped.length} not billed — their amount cannot be worked out yet</p>
                {preview.result.skipped.slice(0, 30).map((x) => (
                  <div key={x.student_id} style={{ display: 'flex', justifyContent: 'space-between', gap: 10, fontSize: 12, padding: '3px 0', color: 'rgba(255,255,255,0.7)' }}>
                    <span>{x.name} ({x.sid})</span><span style={{ color: '#E8A020', textAlign: 'right' }}>{x.reason}</span>
                  </div>
                ))}
                {needsHostelSetup && <p style={{ fontSize: 11, color: 'rgba(255,255,255,0.45)', margin: '8px 0 0' }}>Fix these on the <Link to="/school/hostel" style={{ color: '#5A9ADF' }}>Hostel</Link> screen, then use "Update dues" on this fee.</p>}
                {needsDistanceSetup && <p style={{ fontSize: 11, color: 'rgba(255,255,255,0.45)', margin: '8px 0 0' }}>Add distance bands on <Link to="/school/transport" style={{ color: '#5A9ADF' }}>Transport</Link> and each student's distance on their student page, then use "Update dues" on this fee.</p>}
              </div>
            )}

            {previewRisk && (
              <div style={{ background: 'rgba(224,90,90,0.07)', border: '1px solid rgba(224,90,90,0.3)', borderRadius: 8, padding: 10, margin: '8px 0' }}>
                <p style={{ margin: '0 0 6px', fontSize: 12, fontWeight: 600, color: '#E05A5A' }}>Check before you continue</p>
                <p style={{ margin: '0 0 8px', fontSize: 12, color: 'rgba(255,255,255,0.7)' }}>
                  {previewRisk === 'past_year'
                    ? `This fee is for ${previewStruct?.academic_year}, which has ended. Dues are made for each student's current class, so today's students would be billed at that year's rates.`
                    : `Students have already been promoted to ${nextYear}. They are now in their new classes, so this would bill ${previewStruct?.academic_year} fees of the new class to them.`}
                </p>
                <label style={{ display: 'flex', gap: 8, alignItems: 'flex-start', fontSize: 12, color: 'rgba(255,255,255,0.75)', cursor: 'pointer' }}>
                  <input type="checkbox" checked={riskTick} onChange={(e) => setRiskTick(e.target.checked)} style={{ marginTop: 2 }} />
                  <span>I understand, and I want to create these dues.</span>
                </label>
              </div>
            )}

            <div style={{ display: 'flex', gap: 8, marginTop: 8 }}>
              <button onClick={() => setPreview(null)} style={{ flex: 1, padding: 10, border: '1px solid rgba(255,255,255,0.1)', borderRadius: 8, background: 'transparent', color: 'rgba(255,255,255,0.5)', cursor: 'pointer', fontSize: 13, fontFamily: 'inherit' }}>
                {preview.done ? 'Close' : 'Not now'}
              </button>
              {!preview.done && (
                <button onClick={confirmGenerate} disabled={saving || preview.result.billed === 0 || (!!previewRisk && !riskTick)}
                  style={{ flex: 2, padding: 10, border: 'none', borderRadius: 8, background: (saving || preview.result.billed === 0 || (!!previewRisk && !riskTick)) ? 'rgba(255,255,255,0.08)' : '#6AAA90', color: '#111113', fontWeight: 700, cursor: (saving || preview.result.billed === 0 || (!!previewRisk && !riskTick)) ? 'not-allowed' : 'pointer', fontSize: 13, fontFamily: 'inherit' }}>
                  {saving ? 'Generating...' : `Generate dues for ${preview.result.billed} student${preview.result.billed === 1 ? '' : 's'}`}
                </button>
              )}
            </div>
          </div>
        )}

        {/* Existing fees */}
        {!loading && (
          <div style={S.card}>
            <p style={{ fontSize: 11, color: 'rgba(255,255,255,0.3)', letterSpacing: '2px', textTransform: 'uppercase', marginBottom: 14 }}>
              Existing fees ({structures.length})
            </p>
            {structures.length === 0 ? (
              <p style={{ fontSize: 13, color: 'rgba(255,255,255,0.35)' }}>No fees created yet.</p>
            ) : (
              structures.map((s) => (
                <div key={s.id} style={{ padding: '12px 0', borderBottom: '1px solid rgba(255,255,255,0.05)', opacity: s.active ? 1 : 0.55 }}>
                  {editing?.id === s.id ? (
                    <div>
                      <input aria-label="Fee name" value={editing.fee_type} onChange={(e) => setEditing((x) => ({ ...x, fee_type: e.target.value }))} style={{ ...S.input, marginBottom: 8 }} />
                      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8, marginBottom: 8 }}>
                        {editing.pricing === 'fixed'
                          ? <input aria-label="Amount" inputMode="numeric" value={editing.amount} onChange={(e) => setEditing((x) => ({ ...x, amount: e.target.value.replace(/\D/g, '') }))} style={S.input} />
                          : <p style={{ margin: 0, padding: '10px 0', fontSize: 12, color: 'rgba(255,255,255,0.45)' }}>Amount comes from the rate list</p>}
                        <input aria-label="Due date" type="date" value={editing.due_date || ''} onChange={(e) => setEditing((x) => ({ ...x, due_date: e.target.value }))} style={S.input} />
                      </div>
                      <div style={{ display: 'flex', gap: 8 }}>
                        <button onClick={() => setEditing(null)} style={{ flex: 1, padding: 9, border: '1px solid rgba(255,255,255,0.1)', borderRadius: 8, background: 'transparent', color: 'rgba(255,255,255,0.5)', cursor: 'pointer', fontFamily: 'inherit', fontSize: 13 }}>Cancel</button>
                        <button onClick={saveEdit} style={{ flex: 2, padding: 9, border: 'none', borderRadius: 8, background: '#E8A020', color: '#111113', fontWeight: 600, cursor: 'pointer', fontFamily: 'inherit', fontSize: 13 }}>Save</button>
                      </div>
                    </div>
                  ) : (
                    <>
                      <div style={{ display: 'flex', justifyContent: 'space-between', gap: 10 }}>
                        <div style={{ minWidth: 0 }}>
                          <p style={{ margin: 0, fontSize: 13, color: '#fff' }}>{s.fee_type}{!s.active && ' (off)'}</p>
                          <p style={{ margin: '2px 0 0', fontSize: 11, color: 'rgba(255,255,255,0.4)' }}>
                            {CATEGORY_LABEL[s.category] || 'Other'} · {FREQUENCY_LABEL[s.frequency] || 'One time'} · {s.classes?.class_name || 'All classes'} · {APPLIES_LABEL[s.applies_to] || 'All students'} · {s.academic_year}
                          </p>
                        </div>
                        <span style={{ fontSize: 13, color: '#E8A020', fontWeight: 600, flexShrink: 0, textAlign: 'right' }}>
                          {s.pricing === 'fixed' ? currency(s.amount) : s.pricing === 'hostel_room' ? 'By room' : 'By distance'}
                        </span>
                      </div>
                      <div style={{ display: 'flex', gap: 6, marginTop: 8, flexWrap: 'wrap' }}>
                        {s.active && (
                          <button onClick={() => runPreview(s.id, s.fee_type)}
                            style={{ padding: '4px 10px', border: '1px solid rgba(90,154,223,0.3)', borderRadius: 6, background: 'transparent', color: '#5A9ADF', cursor: 'pointer', fontSize: 12, fontFamily: 'inherit' }}>Update dues</button>
                        )}
                        <button onClick={() => setEditing({ id: s.id, fee_type: s.fee_type, amount: String(s.amount), due_date: s.due_date, pricing: s.pricing })}
                          style={{ padding: '4px 10px', border: '1px solid rgba(255,255,255,0.1)', borderRadius: 6, background: 'transparent', color: 'rgba(255,255,255,0.6)', cursor: 'pointer', fontSize: 12, fontFamily: 'inherit' }}>Edit</button>
                        <button onClick={() => toggleActive(s)}
                          style={{ padding: '4px 10px', border: `1px solid ${s.active ? 'rgba(224,90,90,0.3)' : 'rgba(106,170,144,0.3)'}`, borderRadius: 6, background: 'transparent', color: s.active ? '#E05A5A' : '#6AAA90', cursor: 'pointer', fontSize: 12, fontFamily: 'inherit' }}>
                          {s.active ? 'Turn off' : 'Turn on'}
                        </button>
                      </div>
                    </>
                  )}
                </div>
              ))
            )}
          </div>
        )}
      </div>
      <SchoolNav />
      <BugReporter screenName="manage_fee_structure" />
    </div>
  );
}
