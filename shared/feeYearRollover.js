// shared/feeYearRollover.js — NEW (10-12-2026)
//
// The calculations behind the "New academic year" panel on the Fee Structure screen:
//   - working out a new fee amount from a percent or an amount change, rounded the way the school wants
//   - copying this year's fee lines into next year (due dates move forward one year)
//   - the lines of a mid-year change to this year's fees
// Nothing here talks to the database; the screen reads and writes. Kept separate so it can be tested.
import { findDuplicateFeeStructure } from './feeStructureLogic';

export const ROUND_STEPS = [1, 5, 10];

/** Round to the nearest `step` (1, 5 or 10 rupees). */
export function roundToStep(value, step = 1) {
  const s = ROUND_STEPS.includes(Number(step)) ? Number(step) : 1;
  return Math.round(Number(value) / s) * s;
}

/**
 * The new amount for one fee.
 * change = { mode: 'percent' | 'amount', direction: 'increase' | 'decrease', value, step }
 * Returns a whole number of rupees, or null when the change cannot be worked out
 * (no/invalid value, or a decrease that would take the fee to zero or below).
 */
export function adjustAmount(oldAmount, change) {
  const old = Number(oldAmount);
  const v = Number(change?.value);
  if (!Number.isFinite(old) || old <= 0) return null;
  if (!Number.isFinite(v) || v <= 0) return null;
  const sign = change.direction === 'decrease' ? -1 : 1;
  let next;
  if (change.mode === 'percent') {
    if (sign < 0 && v >= 100) return null;
    next = old * (1 + (sign * v) / 100);
  } else if (change.mode === 'amount') {
    next = old + sign * v;
  } else {
    return null;
  }
  const rounded = roundToStep(next, change.step);
  return rounded > 0 ? rounded : null;
}

/** 'YYYY-MM-DD' moved forward one year (29 Feb becomes 28 Feb). Empty stays empty. */
export function shiftDateOneYear(dateStr) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(dateStr || ''));
  if (!m) return null;
  const y = Number(m[1]) + 1;
  let day = Number(m[3]);
  if (m[2] === '02' && day === 29) day = 28; // next year is never a leap year when this one was
  return `${y}-${m[2]}-${String(day).padStart(2, '0')}`;
}

/** Amount text typed on the screen -> whole rupees, or null. */
export function parseRupees(text) {
  const t = String(text ?? '').replace(/\D/g, '');
  if (!t) return null;
  const n = Number(t);
  return n > 0 ? n : null;
}

/**
 * Lines for "create next year's fees".
 * structures: the school's fee_structure rows. Only ACTIVE fees of fromYear are copied.
 * A fee that already exists in toYear (same name, overlapping class) is marked 'exists' and not copied again.
 * Fees priced from a rate list (hostel / transport) are copied as they are: their amounts come from the rate lists.
 */
export function buildNextYearLines(structures, { fromYear, toYear, change }) {
  const list = structures || [];
  return list
    .filter((s) => s.academic_year === fromYear && s.active)
    .map((s) => {
      const fixed = s.pricing === 'fixed';
      const proposed = fixed ? adjustAmount(s.amount, change) : 0;
      const exists = !!findDuplicateFeeStructure(
        list.filter((x) => x.academic_year === toYear),
        { fee_type: s.fee_type, class_id: s.class_id || null, academic_year: toYear },
      );
      return {
        sourceId: s.id,
        fee_type: s.fee_type,
        class_id: s.class_id || null,
        className: s.classes?.class_name || null,
        category: s.category,
        frequency: s.frequency,
        applies_to: s.applies_to,
        pricing: s.pricing,
        fixed,
        oldAmount: Number(s.amount) || 0,
        newAmount: fixed ? (proposed == null ? String(Math.round(Number(s.amount) || 0)) : String(proposed)) : '',
        due_date: shiftDateOneYear(s.due_date),
        status: exists ? 'exists' : 'new',
        picked: !exists,
      };
    });
}

/** Why a line cannot be saved yet, or '' when it is fine. */
export function lineProblem(line) {
  if (line.status === 'exists') return '';
  if (line.fixed && parseRupees(line.newAmount) == null) return 'Enter the amount';
  return '';
}

/** Database rows for the ticked, valid lines. */
export function nextYearInsertRows(lines, { appId, toYear }) {
  return (lines || [])
    .filter((l) => l.picked && l.status === 'new' && !lineProblem(l))
    .map((l) => ({
      app_id: appId,
      class_id: l.class_id,
      fee_type: l.fee_type,
      amount: l.fixed ? parseRupees(l.newAmount) : 0,
      due_date: l.due_date,
      academic_year: toYear,
      category: l.category, frequency: l.frequency, applies_to: l.applies_to, pricing: l.pricing,
    }));
}

/** Lines for "change this year's fees": active fixed-amount fees of the year. */
export function buildChangeLines(structures, { year, change }) {
  return (structures || [])
    .filter((s) => s.academic_year === year && s.active && s.pricing === 'fixed')
    .map((s) => {
      const proposed = adjustAmount(s.amount, change);
      return {
        id: s.id,
        fee_type: s.fee_type,
        className: s.classes?.class_name || null,
        oldAmount: Number(s.amount) || 0,
        newAmount: proposed == null ? String(Math.round(Number(s.amount) || 0)) : String(proposed),
        picked: proposed != null && proposed !== Math.round(Number(s.amount) || 0),
      };
    });
}

/** Ticked lines whose amount actually changes and is valid: [{ id, amount }]. */
export function changeUpdates(lines) {
  return (lines || [])
    .filter((l) => l.picked && parseRupees(l.newAmount) != null && parseRupees(l.newAmount) !== Math.round(l.oldAmount))
    .map((l) => ({ id: l.id, amount: parseRupees(l.newAmount) }));
}

/** Is a promotion to `toYear` done? batches: promotion_batches rows (status may be 'completed' or 'reverted'). */
export function promotionDoneFor(batches, toYear) {
  const want = String(toYear || '').trim();
  return (batches || []).some((b) => String(b.to_academic_year || '').trim() === want && b.status !== 'reverted');
}

/** True when a new amount is more than 50% above or below the old one: probably a typing slip (an extra zero). */
export function amountLooksOff(oldAmount, newAmountText) {
  const o = Number(oldAmount);
  const n = parseRupees(newAmountText);
  if (!Number.isFinite(o) || o <= 0 || n == null) return false;
  const ratio = n / o;
  return ratio > 1.5 || ratio < 0.5;
}

/**
 * Is it risky to run "Update dues" on this fee now?  Dues are made for each student's CURRENT class, so:
 *   - a fee of a year that has already ended would bill today's students at last year's rates ('past_year');
 *   - once students have been promoted to next year, this year's fee would bill them (now in their new class)
 *     at the new class's fee for this year ('promoted').
 * Year labels look like '2026-27', so they compare correctly as text.
 */
export function feeDuesRisk({ feeYear, thisYear, promotionDone }) {
  if (!feeYear || !thisYear) return '';
  if (feeYear < thisYear) return 'past_year';
  if (feeYear === thisYear && promotionDone === true) return 'promoted';
  return '';
}
