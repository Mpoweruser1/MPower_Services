// shared/feeStructureLogic.test.js — UPDATED (duplicates are refused; overlap with 'all classes' counts)
import { describe, it, expect } from 'vitest';
import { findDuplicateFeeStructure, duplicateFeeMessage, normalizeFeeName, buildDueRows } from './feeStructureLogic';

describe('findDuplicateFeeStructure', () => {
  const existing = [
    { id: 'a', fee_type: 'Term 1 Tuition', class_id: null, academic_year: '2026-27', active: true },
    { id: 'b', fee_type: 'Transport Fee', class_id: 'class-8-id', academic_year: '2026-27', active: true },
    { id: 'c', fee_type: 'Admission fee', class_id: 'class-6-id', academic_year: '2026-27', active: false },
  ];

  it('catches an exact re-entry of the same fee', () => {
    const form = { fee_type: 'Term 1 Tuition', class_id: null, academic_year: '2026-27' };
    expect(findDuplicateFeeStructure(existing, form)).toBeDefined();
  });

  it('catches a duplicate regardless of casing — a real office worker will not always type it identically', () => {
    const form = { fee_type: '  TERM 1 TUITION  ', class_id: null, academic_year: '2026-27' };
    expect(findDuplicateFeeStructure(existing, form)).toBeDefined();
  });

  it('catches a duplicate even when the spaces inside the name differ', () => {
    const form = { fee_type: 'Term  1   Tuition', class_id: null, academic_year: '2026-27' };
    expect(findDuplicateFeeStructure(existing, form)).toBeDefined();
  });

  it('does NOT flag a genuinely different fee type as a duplicate', () => {
    const form = { fee_type: 'Term 2 Tuition', class_id: null, academic_year: '2026-27' };
    expect(findDuplicateFeeStructure(existing, form)).toBeUndefined();
  });

  it('does NOT flag the same fee name for a different academic year — re-billing next year is expected, not a mistake', () => {
    const form = { fee_type: 'Term 1 Tuition', class_id: null, academic_year: '2027-28' };
    expect(findDuplicateFeeStructure(existing, form)).toBeUndefined();
  });

  it('treats null, undefined and an empty string as the same "applies to all classes" — the exact bug a naive === check would miss', () => {
    expect(findDuplicateFeeStructure(existing, { fee_type: 'Term 1 Tuition', class_id: undefined, academic_year: '2026-27' })).toBeDefined();
    expect(findDuplicateFeeStructure(existing, { fee_type: 'Term 1 Tuition', class_id: '', academic_year: '2026-27' })).toBeDefined();
  });

  it('the same fee name for a DIFFERENT single class is allowed (each class has its own fee)', () => {
    const form = { fee_type: 'Transport Fee', class_id: 'class-9-id', academic_year: '2026-27' };
    expect(findDuplicateFeeStructure(existing, form)).toBeUndefined();
  });

  it('a class-specific fee clashes with the same-named fee for ALL classes — those students would be billed twice', () => {
    const form = { fee_type: 'Term 1 Tuition', class_id: 'class-6-id', academic_year: '2026-27' };
    expect(findDuplicateFeeStructure(existing, form)?.id).toBe('a');
  });

  it('an all-classes fee clashes with the same-named fee for one class — the reverse of the case above', () => {
    const form = { fee_type: 'Transport Fee', class_id: null, academic_year: '2026-27' };
    expect(findDuplicateFeeStructure(existing, form)?.id).toBe('b');
  });

  it('a fee that is turned off still counts — it must be turned back on, not created again beside itself', () => {
    const form = { fee_type: 'Admission fee', class_id: 'class-6-id', academic_year: '2026-27' };
    expect(findDuplicateFeeStructure(existing, form)?.id).toBe('c');
  });

  it('a fee being edited is never a duplicate of itself', () => {
    const form = { fee_type: 'Term 1 Tuition', class_id: null, academic_year: '2026-27' };
    expect(findDuplicateFeeStructure(existing, form, 'a')).toBeUndefined();
  });

  it('renaming a fee to the name of ANOTHER fee is caught when editing', () => {
    const form = { fee_type: 'transport fee', class_id: 'class-8-id', academic_year: '2026-27' };
    expect(findDuplicateFeeStructure(existing, form, 'a')?.id).toBe('b');
  });

  it('an empty list never reports a duplicate', () => {
    expect(findDuplicateFeeStructure([], { fee_type: 'X', class_id: null, academic_year: '2026-27' })).toBeUndefined();
  });
});

describe('normalizeFeeName', () => {
  it('trims, collapses spaces and lowercases', () => {
    expect(normalizeFeeName('  Term   1  TUITION ')).toBe('term 1 tuition');
  });
  it('copes with a missing name', () => {
    expect(normalizeFeeName(undefined)).toBe('');
    expect(normalizeFeeName(null)).toBe('');
  });
});

describe('duplicateFeeMessage', () => {
  const form = { fee_type: 'Admission fee', class_id: 'class-6-id', academic_year: '2026-27' };

  it('same class: says where the fee already exists and to use Edit', () => {
    const msg = duplicateFeeMessage({ id: 'x', fee_type: 'Admission fee', class_id: 'class-6-id', classes: { class_name: 'Class 6' }, active: true }, form);
    expect(msg).toContain('"Admission fee" already exists for Class 6 in 2026-27.');
    expect(msg).toContain('Edit');
    expect(msg).not.toContain('billed twice');
  });

  it('turned-off fee: tells the person to turn it on', () => {
    const msg = duplicateFeeMessage({ id: 'x', fee_type: 'Admission fee', class_id: 'class-6-id', classes: { class_name: 'Class 6' }, active: false }, form);
    expect(msg).toContain('Turn on');
    expect(msg).not.toContain('Edit');
  });

  it('overlap with an all-classes fee: explains that students would be billed twice', () => {
    const msg = duplicateFeeMessage({ id: 'x', fee_type: 'Admission fee', class_id: null, classes: null, active: true }, form);
    expect(msg).toContain('already exists for all classes in 2026-27');
    expect(msg).toContain('billed twice');
  });

  it('uses the name as typed, trimmed', () => {
    const msg = duplicateFeeMessage({ id: 'x', fee_type: 'Admission fee', class_id: 'class-6-id', classes: { class_name: 'Class 6' }, active: true }, { ...form, fee_type: '  Admission fee ' });
    expect(msg.startsWith('"Admission fee"')).toBe(true);
  });
});

describe('buildDueRows', () => {
  const students = [{ id: 'stu-1' }, { id: 'stu-2' }, { id: 'stu-3' }];
  const form = { fee_type: 'Term 1 Tuition', amount: '15000', due_date: '2026-07-15' };

  it('creates exactly one due row per matched student', () => {
    const rows = buildDueRows(students, 'structure-1', form);
    expect(rows).toHaveLength(3);
  });

  it('every row carries the correct fee_structure_id — this is what links the due back to its definition', () => {
    const rows = buildDueRows(students, 'structure-1', form);
    rows.forEach((r) => expect(r.fee_structure_id).toBe('structure-1'));
  });

  it('amount is coerced to a real number, not left as the form string — a string "15000" would break downstream sum/aggregate math', () => {
    const rows = buildDueRows(students, 'structure-1', form);
    expect(typeof rows[0].amount_due).toBe('number');
    expect(rows[0].amount_due).toBe(15000);
  });

  it('every new due starts as pending, never pre-marked paid', () => {
    const rows = buildDueRows(students, 'structure-1', form);
    rows.forEach((r) => expect(r.status).toBe('pending'));
  });

  it('a fee created with no due date produces null, not the string "undefined" or an empty string', () => {
    const rows = buildDueRows(students, 'structure-1', { ...form, due_date: '' });
    expect(rows[0].due_date).toBeNull();
  });

  it('an empty matching-student list produces an empty row set, not an error', () => {
    expect(buildDueRows([], 'structure-1', form)).toEqual([]);
  });
});
