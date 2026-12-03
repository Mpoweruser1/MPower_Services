// shared/feeStructureLogic.js — UPDATED (duplicates are refused, not just warned about)
//
// Pulled from ManageFeeStructure.jsx. Two pieces of real logic here
// that are easy to get subtly wrong and hard to notice when you have:
//
// 1. Duplicate-fee detection — this is what stops a school office
//    from accidentally re-creating the same term's tuition fee twice
//    (e.g. re-entering "Term 1 Tuition" for 2026-27 a second time by
//    mistake), which would double-bill every matching student. The
//    database's unique constraint on dues only catches a duplicate due
//    for the SAME fee_structure_id — it can't catch a brand new
//    fee_structure row that happens to describe the same real-world
//    fee. This check catches that on screen, and
//    fee_structure_no_duplicates.sql enforces the same rule in the
//    database, so it can no longer be forced through.
//
// 2. Due-row generation — turning a fee definition into one row per
//    matching student. A silently wrong amount or a lost due_date here
//    means real families get billed the wrong amount, or a fee with no
//    deadline.

/**
 * Finds an existing fee that the new (or renamed) fee would clash with.
 *
 * Two fees clash when they have the same name (ignoring capitals and extra
 * spaces) in the same academic year AND their classes overlap:
 *   - the same class, or
 *   - one of them is "all classes" (a class-specific fee next to an
 *     all-classes fee of the same name would bill those students twice).
 * A missing class_id (null / undefined / '') always means "all classes" — a
 * naive strict-equality check would treat null and undefined as different.
 * Turned-off fees count too, so a fee that was switched off is never quietly
 * re-created next to itself.
 *
 * The same rule is enforced again by the database (fee_structure_no_duplicates.sql),
 * so a duplicate cannot get in even if this check is bypassed.
 *
 * @param {Array} structures - existing fee_structure rows already loaded
 * @param {{fee_type: string, class_id: string|null, academic_year: string}} form
 * @param {string} [ignoreId] - a fee being edited: it is never a duplicate of itself
 * @returns {object|undefined} the matching existing structure, if any
 */
export function findDuplicateFeeStructure(structures, form, ignoreId) {
  const name = normalizeFeeName(form.fee_type);
  const classId = form.class_id || null;
  return structures.find((s) =>
    s.id !== ignoreId &&
    normalizeFeeName(s.fee_type) === name &&
    s.academic_year === form.academic_year &&
    (!(s.class_id || null) || !classId || (s.class_id || null) === classId)
  );
}

export function normalizeFeeName(name) {
  return String(name || '').trim().replace(/\s+/g, ' ').toLowerCase();
}

/**
 * The words shown to the person when a fee is refused as a duplicate.
 *
 * @param {object} existing - what findDuplicateFeeStructure returned
 * @param {{fee_type: string, class_id: string|null, academic_year: string}} form
 */
export function duplicateFeeMessage(existing, form) {
  const name = String(form.fee_type || '').trim();
  const existingClass = existing.classes?.class_name || (existing.class_id ? 'one class' : null);
  const year = form.academic_year;
  const sameScope = (existing.class_id || null) === (form.class_id || null);
  const tail = existing.active === false
    ? ' That fee is turned off — use "Turn on" on it instead.'
    : ' Use "Edit" on that fee instead, or give this one a different name if it is a different fee.';
  if (sameScope) {
    return `"${name}" already exists for ${existingClass || 'all classes'} in ${year}.${tail}`;
  }
  return `"${name}" already exists for ${existingClass || 'all classes'} in ${year}, so some students would be billed twice.${tail}`;
}

/**
 * @param {Array<{id: string}>} students - matching active students
 * @param {string} structureId - the newly created fee_structure.id
 * @param {{fee_type: string, amount: string|number, due_date: string|null}} form
 * @returns {Array} rows ready for fee_dues upsert
 */
export function buildDueRows(students, structureId, form) {
  return students.map((s) => ({
    student_id: s.id,
    fee_structure_id: structureId,
    fee_type: form.fee_type.trim(),
    amount_due: Number(form.amount),
    due_date: form.due_date || null,
    status: 'pending',
  }));
}
