// school/PromoteStudents.jsx — NEW
//
// Pass/fail is read from marks.pass_fail (real, per-subject data
// already recorded by the school's own exam system) rather than a
// generic percentage threshold invented here — different subjects or
// exam boards may use different passing rules, and this table already
// captures whatever the school's own process determined.
//
// Auto-suggestion only — every student can be overridden individually
// with a reason before the batch is executed. Execution itself is
// restricted to the principal role, which is how "needs principal/HM
// approval" is enforced here — same owner-role convention already
// used everywhere else in this app.
import React, { useState, useEffect } from 'react';
import { supabase } from '../lib/supabaseClient';
import { useTenant } from '../context/TenantContext';
import SchoolNav from '../shared/SchoolNav';
import BugReporter from '../shared/BugReporter';
import { isFailLike, computeDecision, nextAcademicYear } from '../shared/promotionLogic';
import { fetchAllPages, fetchAllIn } from '../shared/schoolDates';

const S = {
  page: { fontFamily: "'Inter', -apple-system, sans-serif", background: '#1C1C1E', minHeight: '100vh', color: '#fff', paddingBottom: 100 },
  inner: { maxWidth: 900, margin: '0 auto', padding: '24px 20px' },
  card: { background: '#161618', border: '1px solid rgba(255,255,255,0.07)', borderRadius: 12, padding: 18, marginBottom: 12 },
  input: { padding: '10px 14px', background: '#111113', border: '1px solid rgba(255,255,255,0.1)', borderRadius: 8, fontSize: 14, color: '#fff', outline: 'none', boxSizing: 'border-box', fontFamily: 'inherit' },
  select: { padding: '10px 14px', background: '#111113', border: '1px solid rgba(255,255,255,0.1)', borderRadius: 8, fontSize: 14, color: '#fff', outline: 'none', fontFamily: 'inherit', cursor: 'pointer' },
  label: { fontSize: 11, color: 'rgba(255,255,255,0.3)', letterSpacing: '2px', textTransform: 'uppercase', marginBottom: 8, display: 'block' },
};

const DECISION_CONFIG = {
  promoted:  { label: 'Promote',  color: '#6AAA90' },
  retained:  { label: 'Retain',   color: '#E05A5A' },
  graduated: { label: 'Graduate', color: '#E8A020' },
};

// isFailLike and nextAcademicYear now imported from
// shared/promotionLogic.js — see its test suite for coverage.

export default function PromoteStudents() {
  const { tenant } = useTenant();
  const isPrincipal = tenant?.role === 'principal';

  const [step, setStep] = useState('setup'); // 'setup' | 'review' | 'history'
  const [academicYears, setAcademicYears] = useState([]);
  const [selectedYear, setSelectedYear]   = useState('');
  const [examTypes, setExamTypes]         = useState([]);
  const [selectedExamType, setSelectedExamType] = useState('');
  const [toYear, setToYear]               = useState('');

  const [loading, setLoading]     = useState(false);
  const [students, setStudents]   = useState([]); // review rows
  const [classes, setClasses]     = useState([]);
  const [executing, setExecuting] = useState(false);
  const [error, setError]         = useState('');
  const [batches, setBatches]     = useState([]);

  useEffect(() => {
    if (tenant?.appId) loadAcademicYears();
  }, [tenant?.appId]);

  useEffect(() => {
    if (selectedYear) loadExamTypes();
  }, [selectedYear]);

  useEffect(() => {
    if (step === 'history' && tenant?.appId) loadBatches();
  }, [step, tenant?.appId]);

  async function loadAcademicYears() {
    let data;
    try {
      data = await fetchAllPages((from, to) => supabase
        .from('exams').select('academic_year')
        .eq('app_id', tenant.appId).order('id').range(from, to));
    } catch (e) { console.error('Loading exam years failed:', e); setError(e.message || 'Could not load exams.'); return; }
    const years = [...new Set((data || []).map((e) => e.academic_year).filter(Boolean))].sort().reverse();
    setAcademicYears(years);
    if (years.length > 0) {
      setSelectedYear(years[0]);
      setToYear(nextAcademicYear(years[0]));
    }
  }

  async function loadExamTypes() {
    let data;
    try {
      data = await fetchAllPages((from, to) => supabase
        .from('exams').select('exam_type')
        .eq('app_id', tenant.appId)
        .eq('academic_year', selectedYear).order('id').range(from, to));
    } catch (e) { console.error('Loading exam types failed:', e); setError(e.message || 'Could not load exams.'); return; }
    const types = [...new Set((data || []).map((e) => e.exam_type).filter(Boolean))];
    setExamTypes(types);
    if (types.length > 0) setSelectedExamType(types[0]);
  }

  async function loadReview() {
    if (!selectedYear || !selectedExamType) {
      setError('Select an academic year and exam type first.');
      return;
    }
    setError('');
    setLoading(true);

    const { data: classRows } = await supabase
      .from('classes').select('id, class_name, class_order')
      .eq('app_id', tenant.appId).order('class_order');
    setClasses(classRows || []);
    const highestOrder = Math.max(...(classRows || []).map((c) => c.class_order), 0);

    // The database returns at most 1,000 rows per request, so students and marks
    // are read page by page (marks in groups of exams). Without this a school with
    // more than 1,000 students would be promoted from a partial list.
    let studentRows, examRows, markRows;
    try {
      studentRows = await fetchAllPages((from, to) => supabase
        .from('students').select('id, full_name, sid, class_id, section, status')
        .eq('app_id', tenant.appId).eq('status', 'active').order('id').range(from, to));
      examRows = await fetchAllPages((from, to) => supabase
        .from('exams').select('id, class_id')
        .eq('app_id', tenant.appId).eq('academic_year', selectedYear).eq('exam_type', selectedExamType)
        .order('id').range(from, to));
      const examIds = (examRows || []).map((e) => e.id);
      markRows = examIds.length
        ? await fetchAllIn(examIds, (chunk, from, to) => supabase
            .from('marks').select('student_id, percentage, pass_fail')
            .in('exam_id', chunk).order('id').range(from, to))
        : [];
    } catch (e) {
      console.error('Loading promotion data failed:', e);
      setError(e.message || 'Could not load students and marks. Please try again.');
      setLoading(false);
      return;
    }

    const marksByStudent = {};
    (markRows || []).forEach((m) => {
      if (!marksByStudent[m.student_id]) marksByStudent[m.student_id] = [];
      marksByStudent[m.student_id].push(m);
    });

    const reviewRows = (studentRows || []).map((s) => {
      const cls = (classRows || []).find((c) => c.id === s.class_id);
      const marks = marksByStudent[s.id] || [];
      const failCount = marks.filter((m) => isFailLike(m.pass_fail)).length;
      const avgPct = marks.length
        ? Math.round(marks.reduce((sum, m) => sum + Number(m.percentage || 0), 0) / marks.length)
        : null;

      const isHighest = cls && cls.class_order === highestOrder;
      const nextClass = (classRows || []).find((c) => c.class_order === (cls?.class_order ?? -999) + 1);

      // The actual promotion rule now lives in shared/promotionLogic.js
      // — tested independently, including the deliberate "highest
      // class always graduates, even with failing marks" rule.
      const { decision, reason } = computeDecision({ isHighest, marksCount: marks.length, failCount });

      return {
        student: s,
        currentClass: cls,
        nextClass,
        marksCount: marks.length,
        failCount,
        avgPct,
        decision,
        reason,
      };
    });

    reviewRows.sort((a, b) => (a.currentClass?.class_order ?? 0) - (b.currentClass?.class_order ?? 0) || a.student.full_name.localeCompare(b.student.full_name));
    setStudents(reviewRows);
    setLoading(false);
    setStep('review');
  }

  function updateDecision(studentId, decision, reason) {
    setStudents((prev) => prev.map((r) => r.student.id === studentId ? { ...r, decision, reason } : r));
  }

  async function executeBatch() {
    if (!isPrincipal) return;
    if (!window.confirm(`Promote ${students.filter((s) => s.decision === 'promoted').length} students, retain ${students.filter((s) => s.decision === 'retained').length}, graduate ${students.filter((s) => s.decision === 'graduated').length}? This can be undone afterward if needed.`)) return;

    // A student marked "Promote" needs a next class to go to.
    const noNext = students.filter((r) => r.decision === 'promoted' && !r.nextClass?.id);
    if (noNext.length > 0) {
      setError(`${noNext.length} student(s) marked Promote have no next class set up (${noNext.slice(0, 5).map((r) => r.student.full_name).join(', ')}${noNext.length > 5 ? ', …' : ''}). Change their decision or add the next class under Manage Classes.`);
      return;
    }

    setExecuting(true);
    setError('');

    // One database step does the whole batch: it records every student's decision,
    // moves the class or marks the student passed out, and keeps the history. If
    // anything fails, nothing at all is changed.
    const rows = students.map((r) => ({
      student_id:     r.student.id,
      decision:       r.decision,
      to_class_id:    r.decision === 'promoted' ? r.nextClass.id : null,
      avg_percentage: r.avgPct,
      reason:         r.reason || null,
    }));
    const { error: execErr } = await supabase.rpc('execute_promotion', {
      p_from_year: selectedYear,
      p_to_year:   toYear,
      p_rows:      rows,
    });

    setExecuting(false);
    if (execErr) {
      console.error('Promotion failed:', execErr);
      setError(`Promotion was not done, and nothing was changed: ${execErr.message || 'please try again.'}`);
      return;
    }
    setStep('history');
  }

  async function loadBatches() {
    const { data: batchRows } = await supabase
      .from('promotion_batches').select('*')
      .eq('app_id', tenant.appId)
      .order('executed_at', { ascending: false });

    // Counted in the database per decision (a large batch passes 1,000 rows).
    const withCounts = await Promise.all((batchRows || []).map(async (b) => {
      const counts = { promoted: 0, retained: 0, graduated: 0 };
      await Promise.all(Object.keys(counts).map(async (d) => {
        const { count } = await supabase.from('promotion_records')
          .select('id', { count: 'exact', head: true }).eq('batch_id', b.id).eq('decision', d);
        counts[d] = count || 0;
      }));
      return { ...b, counts };
    }));

    setBatches(withCounts);
  }

  async function undoBatch(batchId) {
    if (!isPrincipal) return;
    if (!window.confirm('Undo this promotion batch? Every student in it will be restored to their previous class and status.')) return;

    setError('');
    // One database step restores every student of the batch and marks it reverted.
    // A student who has been changed since (for example given a TC) is left alone
    // and reported, not overwritten.
    const { data: res, error: undoErr } = await supabase.rpc('undo_promotion', { p_batch: batchId });
    if (undoErr) {
      console.error('Undo failed:', undoErr);
      setError(`Undo was not done: ${undoErr.message || 'please try again.'}`);
    } else if (res && Number(res.skipped) > 0) {
      setError(`Undone: ${res.restored} student(s) restored. ${res.skipped} student(s) were left as they are because they were changed after this promotion (for example a TC was issued).`);
    }

    loadBatches();
  }

  const summary = {
    promoted: students.filter((s) => s.decision === 'promoted').length,
    retained: students.filter((s) => s.decision === 'retained').length,
    graduated: students.filter((s) => s.decision === 'graduated').length,
  };

  return (
    <div style={S.page}>
      <style>{`@import url('https://fonts.googleapis.com/css2?family=Inter:wght@300;400;500;600;700&display=swap');`}</style>
      <div style={S.inner}>

        <div style={{ marginBottom: 24, display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start' }}>
          <div>
            <p style={{ fontSize: 11, color: 'rgba(255,255,255,0.3)', letterSpacing: '2px', textTransform: 'uppercase', marginBottom: 4 }}>Year-end · ప్రమోషన్</p>
            <h1 style={{ fontSize: 22, fontWeight: 600, color: '#fff', margin: 0 }}>Promote Students</h1>
          </div>
          <button onClick={() => setStep('history')}
            style={{ padding: '8px 14px', border: '1px solid rgba(255,255,255,0.1)', borderRadius: 8, background: 'transparent', color: 'rgba(255,255,255,0.5)', cursor: 'pointer', fontSize: 12, fontFamily: 'inherit' }}>
            📋 History
          </button>
        </div>

        {!isPrincipal && (
          <div style={{ background: 'rgba(232,160,32,0.06)', border: '1px solid rgba(232,160,32,0.15)', borderRadius: 10, padding: '12px 16px', marginBottom: 16 }}>
            <p style={{ margin: 0, fontSize: 12, color: '#E8A020' }}>
              You can review and prepare the promotion list, but only the Principal can execute it or undo a batch.
            </p>
          </div>
        )}

        {error && (
          <div style={{ background: 'rgba(224,90,90,0.08)', border: '1px solid rgba(224,90,90,0.2)', borderRadius: 10, padding: '10px 14px', marginBottom: 14, fontSize: 13, color: '#E05A5A' }}>
            ⚠️ {error}
          </div>
        )}

        {/* Setup */}
        {step === 'setup' && (
          <div style={S.card}>
            <p style={{ fontSize: 11, color: 'rgba(255,255,255,0.3)', letterSpacing: '2px', textTransform: 'uppercase', marginBottom: 16 }}>
              Which exam determines promotion?
            </p>
            {academicYears.length === 0 ? (
              <p style={{ fontSize: 13, color: 'rgba(255,255,255,0.4)' }}>No exams recorded yet — marks need to exist before students can be promoted based on results.</p>
            ) : (
              <>
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10, marginBottom: 14 }}>
                  <div>
                    <label htmlFor="promote-selected-year" style={S.label}>From academic year</label>
                    <select id="promote-selected-year" name="promote-selected-year" value={selectedYear} onChange={(e) => { setSelectedYear(e.target.value); setToYear(nextAcademicYear(e.target.value)); }} style={{ ...S.select, width: '100%' }}>
                      {academicYears.map((y) => <option key={y} value={y}>{y}</option>)}
                    </select>
                  </div>
                  <div>
                    <label htmlFor="promote-to-year" style={S.label}>To academic year</label>
                    <input id="promote-to-year" name="promote-to-year" value={toYear} onChange={(e) => setToYear(e.target.value)} style={{ ...S.input, width: '100%' }} />
                  </div>
                </div>
                <div style={{ marginBottom: 16 }}>
                  <label htmlFor="promote-selected-exam-type" style={S.label}>Determining exam</label>
                  <select id="promote-selected-exam-type" name="promote-selected-exam-type" value={selectedExamType} onChange={(e) => setSelectedExamType(e.target.value)} style={{ ...S.select, width: '100%' }}>
                    {examTypes.map((t) => <option key={t} value={t}>{t}</option>)}
                  </select>
                  <p style={{ fontSize: 11, color: 'rgba(255,255,255,0.25)', marginTop: 6 }}>
                    Only real exam types found in your {selectedYear} records are listed — pick whichever one represents your final/annual result.
                  </p>
                </div>
                <button onClick={loadReview} disabled={loading}
                  style={{ width: '100%', padding: 12, background: loading ? 'rgba(255,255,255,0.08)' : '#E8A020', color: '#111113', border: 'none', borderRadius: 8, fontSize: 14, fontWeight: 700, cursor: loading ? 'not-allowed' : 'pointer', fontFamily: 'inherit' }}>
                  {loading ? 'Loading...' : 'Load students for review →'}
                </button>
              </>
            )}
          </div>
        )}

        {/* Review */}
        {step === 'review' && (
          <>
            <div style={{ display: 'flex', gap: 8, marginBottom: 16 }}>
              <div style={{ flex: 1, background: 'rgba(106,170,144,0.08)', border: '1px solid rgba(106,170,144,0.2)', borderRadius: 10, padding: 12, textAlign: 'center' }}>
                <p style={{ margin: 0, fontSize: 20, fontWeight: 700, color: '#6AAA90' }}>{summary.promoted}</p>
                <p style={{ margin: 0, fontSize: 11, color: 'rgba(255,255,255,0.4)' }}>Promoted</p>
              </div>
              <div style={{ flex: 1, background: 'rgba(224,90,90,0.08)', border: '1px solid rgba(224,90,90,0.2)', borderRadius: 10, padding: 12, textAlign: 'center' }}>
                <p style={{ margin: 0, fontSize: 20, fontWeight: 700, color: '#E05A5A' }}>{summary.retained}</p>
                <p style={{ margin: 0, fontSize: 11, color: 'rgba(255,255,255,0.4)' }}>Retained</p>
              </div>
              <div style={{ flex: 1, background: 'rgba(232,160,32,0.08)', border: '1px solid rgba(232,160,32,0.2)', borderRadius: 10, padding: 12, textAlign: 'center' }}>
                <p style={{ margin: 0, fontSize: 20, fontWeight: 700, color: '#E8A020' }}>{summary.graduated}</p>
                <p style={{ margin: 0, fontSize: 11, color: 'rgba(255,255,255,0.4)' }}>Graduated</p>
              </div>
            </div>

            <div style={S.card}>
              {students.map((row) => {
                const cfg = DECISION_CONFIG[row.decision];
                return (
                  <div key={row.student.id} style={{ padding: '12px 0', borderBottom: '1px solid rgba(255,255,255,0.05)' }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: 8 }}>
                      <div>
                        <p style={{ margin: 0, fontSize: 13, fontWeight: 500, color: '#fff' }}>{row.student.full_name}</p>
                        <p style={{ margin: '2px 0 0', fontSize: 11, color: 'rgba(255,255,255,0.35)' }}>
                          {row.student.sid} · {row.currentClass?.class_name}{row.student.section ? `-${row.student.section}` : ''}
                          {row.marksCount > 0 ? ` · ${row.marksCount - row.failCount}/${row.marksCount} passed` : ' · No marks'}
                          {row.avgPct !== null ? ` · avg ${row.avgPct}%` : ''}
                        </p>
                      </div>
                      <select id="promote-decision" name="promote-decision" value={row.decision}
                        onChange={(e) => updateDecision(row.student.id, e.target.value, row.reason)}
                        style={{ ...S.select, fontSize: 12, padding: '6px 10px', color: cfg.color, borderColor: `${cfg.color}40` }}>
                        {Object.entries(DECISION_CONFIG).map(([key, c]) => <option key={key} value={key}>{c.label}</option>)}
                      </select>
                    </div>
                    <input id="promote-reason" name="promote-reason"
                      value={row.reason}
                      onChange={(e) => updateDecision(row.student.id, row.decision, e.target.value)}
                      placeholder="Reason (required for Retain, or any manual override)"
                      style={{ ...S.input, width: '100%', fontSize: 12, padding: '7px 10px' }}
                    />
                  </div>
                );
              })}
            </div>

            <div style={{ display: 'flex', gap: 10 }}>
              <button onClick={() => setStep('setup')}
                style={{ flex: 1, padding: 12, border: '1px solid rgba(255,255,255,0.1)', borderRadius: 8, background: 'transparent', color: 'rgba(255,255,255,0.5)', cursor: 'pointer', fontSize: 13, fontFamily: 'inherit' }}>
                ← Back
              </button>
              <button onClick={executeBatch} disabled={!isPrincipal || executing}
                style={{ flex: 2, padding: 12, border: 'none', borderRadius: 8, background: !isPrincipal || executing ? 'rgba(255,255,255,0.08)' : '#E8A020', color: !isPrincipal || executing ? 'rgba(255,255,255,0.3)' : '#111113', fontWeight: 700, cursor: !isPrincipal || executing ? 'not-allowed' : 'pointer', fontSize: 13, fontFamily: 'inherit' }}>
                {executing ? 'Executing...' : !isPrincipal ? '🔒 Principal approval required' : `✓ Execute promotion (${students.length} students)`}
              </button>
            </div>
          </>
        )}

        {/* History */}
        {step === 'history' && (
          <>
            <button onClick={() => setStep('setup')}
              style={{ marginBottom: 16, padding: '8px 14px', border: '1px solid rgba(255,255,255,0.1)', borderRadius: 8, background: 'transparent', color: 'rgba(255,255,255,0.5)', cursor: 'pointer', fontSize: 12, fontFamily: 'inherit' }}>
              ← New promotion
            </button>
            {batches.length === 0 ? (
              <div style={{ textAlign: 'center', padding: '40px 20px', background: '#161618', borderRadius: 12, border: '1px solid rgba(255,255,255,0.06)' }}>
                <p style={{ fontSize: 32, marginBottom: 12 }}>📋</p>
                <p style={{ fontSize: 14, color: 'rgba(255,255,255,0.4)' }}>No promotion batches yet.</p>
              </div>
            ) : (
              batches.map((b) => (
                <div key={b.id} style={{ ...S.card, opacity: b.status === 'reverted' ? 0.5 : 1 }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start' }}>
                    <div>
                      <p style={{ margin: 0, fontSize: 14, fontWeight: 600, color: '#fff' }}>
                        {b.from_academic_year} → {b.to_academic_year}
                        {b.status === 'reverted' && <span style={{ marginLeft: 8, fontSize: 11, color: '#E05A5A' }}>REVERTED</span>}
                      </p>
                      <p style={{ margin: '4px 0 0', fontSize: 12, color: 'rgba(255,255,255,0.4)' }}>
                        {new Date(b.executed_at).toLocaleString('en-IN')} · {b.counts.promoted || 0} promoted · {b.counts.retained || 0} retained · {b.counts.graduated || 0} graduated
                      </p>
                    </div>
                    {b.status === 'completed' && (
                      <button onClick={() => undoBatch(b.id)} disabled={!isPrincipal}
                        style={{ padding: '7px 14px', border: '1px solid rgba(224,90,90,0.3)', color: isPrincipal ? '#E05A5A' : 'rgba(224,90,90,0.3)', background: 'transparent', borderRadius: 7, cursor: isPrincipal ? 'pointer' : 'not-allowed', fontSize: 12, fontFamily: 'inherit', flexShrink: 0 }}>
                        {isPrincipal ? 'Undo' : '🔒 Undo'}
                      </button>
                    )}
                  </div>
                </div>
              ))
            )}
          </>
        )}

      </div>

      <SchoolNav />
      <BugReporter screenName="promote_students" />
    </div>
  );
}
