// shared/feeYearRollover.test.js — NEW (10-12-2026)
import { describe, it, expect } from 'vitest';
import {
  roundToStep, adjustAmount, shiftDateOneYear, parseRupees,
  buildNextYearLines, lineProblem, nextYearInsertRows, buildChangeLines, changeUpdates, promotionDoneFor,
  amountLooksOff, feeDuesRisk,
} from './feeYearRollover';

describe('adjustAmount', () => {
  it('raises by a percent', () => {
    expect(adjustAmount(10000, { mode: 'percent', direction: 'increase', value: 10, step: 1 })).toBe(11000);
    expect(adjustAmount(15000, { mode: 'percent', direction: 'increase', value: 5, step: 1 })).toBe(15750);
  });
  it('lowers by a percent', () => {
    expect(adjustAmount(10000, { mode: 'percent', direction: 'decrease', value: 10, step: 1 })).toBe(9000);
  });
  it('adds and takes off a fixed amount', () => {
    expect(adjustAmount(10000, { mode: 'amount', direction: 'increase', value: 500, step: 1 })).toBe(10500);
    expect(adjustAmount(10000, { mode: 'amount', direction: 'decrease', value: 500, step: 1 })).toBe(9500);
  });
  it('rounds to the chosen step', () => {
    expect(adjustAmount(12345, { mode: 'percent', direction: 'increase', value: 5, step: 1 })).toBe(12962);
    expect(adjustAmount(12345, { mode: 'percent', direction: 'increase', value: 5, step: 10 })).toBe(12960);
    expect(adjustAmount(12345, { mode: 'percent', direction: 'increase', value: 5, step: 5 })).toBe(12960);
  });
  it('is not thrown off by floating point (10000 + 10% is exactly 11000)', () => {
    expect(adjustAmount(10000, { mode: 'percent', direction: 'increase', value: 10, step: 1 })).toBe(11000);
    expect(adjustAmount(1100, { mode: 'percent', direction: 'increase', value: 10, step: 1 })).toBe(1210);
  });
  it('refuses a change that cannot be worked out', () => {
    expect(adjustAmount(10000, { mode: 'percent', direction: 'increase', value: '', step: 1 })).toBeNull();
    expect(adjustAmount(10000, { mode: 'percent', direction: 'increase', value: 0, step: 1 })).toBeNull();
    expect(adjustAmount(10000, { mode: 'percent', direction: 'increase', value: -5, step: 1 })).toBeNull();
    expect(adjustAmount(10000, { mode: 'percent', direction: 'decrease', value: 100, step: 1 })).toBeNull();
    expect(adjustAmount(10000, { mode: 'amount', direction: 'decrease', value: 10000, step: 1 })).toBeNull();
    expect(adjustAmount(10000, { mode: 'amount', direction: 'decrease', value: 20000, step: 1 })).toBeNull();
    expect(adjustAmount(0, { mode: 'percent', direction: 'increase', value: 10, step: 1 })).toBeNull();
    expect(adjustAmount(10000, { mode: 'other', direction: 'increase', value: 10, step: 1 })).toBeNull();
  });
  it('unknown rounding steps fall back to whole rupees', () => {
    expect(roundToStep(12.4, 7)).toBe(12);
  });
});

describe('shiftDateOneYear', () => {
  it('moves a date forward one year', () => { expect(shiftDateOneYear('2026-07-15')).toBe('2027-07-15'); });
  it('keeps a missing date missing', () => {
    expect(shiftDateOneYear(null)).toBeNull();
    expect(shiftDateOneYear('')).toBeNull();
    expect(shiftDateOneYear('not a date')).toBeNull();
  });
  it('29 February becomes 28 February', () => { expect(shiftDateOneYear('2028-02-29')).toBe('2029-02-28'); });
});

describe('parseRupees', () => {
  it('reads digits only', () => {
    expect(parseRupees('11000')).toBe(11000);
    expect(parseRupees('')).toBeNull();
    expect(parseRupees('0')).toBeNull();
    expect(parseRupees(null)).toBeNull();
  });
});

const CH = { mode: 'percent', direction: 'increase', value: 10, step: 1 };
const base = [
  { id: 's1', fee_type: 'Tuition Fee', class_id: 'c5', classes: { class_name: 'Class 5' }, amount: 10000, due_date: '2026-07-10', academic_year: '2026-27', category: 'tuition', frequency: 'yearly', applies_to: 'all', pricing: 'fixed', active: true },
  { id: 's2', fee_type: 'Hostel Fee', class_id: null, classes: null, amount: 0, due_date: '2026-07-10', academic_year: '2026-27', category: 'hostel', frequency: 'yearly', applies_to: 'hostel', pricing: 'hostel_room', active: true },
  { id: 's3', fee_type: 'Old switched-off fee', class_id: null, classes: null, amount: 500, due_date: null, academic_year: '2026-27', category: 'other', frequency: 'one_time', applies_to: 'all', pricing: 'fixed', active: false },
  { id: 's4', fee_type: 'Tuition Fee', class_id: 'c5', classes: { class_name: 'Class 5' }, amount: 9000, due_date: '2025-07-10', academic_year: '2025-26', category: 'tuition', frequency: 'yearly', applies_to: 'all', pricing: 'fixed', active: true },
];

describe('buildNextYearLines', () => {
  it('copies only the active fees of this year, with the change applied to fixed fees', () => {
    const lines = buildNextYearLines(base, { fromYear: '2026-27', toYear: '2027-28', change: CH });
    expect(lines.map((l) => l.fee_type)).toEqual(['Tuition Fee', 'Hostel Fee']);
    const t = lines[0];
    expect(t.oldAmount).toBe(10000);
    expect(t.newAmount).toBe('11000');
    expect(t.due_date).toBe('2027-07-10');
    expect(t.status).toBe('new');
    expect(t.picked).toBe(true);
  });
  it('copies a rate-list fee without an amount of its own', () => {
    const h = buildNextYearLines(base, { fromYear: '2026-27', toYear: '2027-28', change: CH })[1];
    expect(h.fixed).toBe(false);
    expect(h.newAmount).toBe('');
    expect(lineProblem(h)).toBe('');
  });
  it('marks a fee that already exists next year and does not copy it again', () => {
    const withNext = [...base, { id: 'n1', fee_type: ' tuition  FEE ', class_id: 'c5', amount: 11000, academic_year: '2027-28', active: true, pricing: 'fixed' }];
    const lines = buildNextYearLines(withNext, { fromYear: '2026-27', toYear: '2027-28', change: CH });
    expect(lines[0].status).toBe('exists');
    expect(lines[0].picked).toBe(false);
    expect(nextYearInsertRows(lines, { appId: 'A', toYear: '2027-28' }).map((r) => r.fee_type)).toEqual(['Hostel Fee']);
  });
  it('an "all classes" fee next year also blocks the class-specific copy (they would bill twice)', () => {
    const withNext = [...base, { id: 'n1', fee_type: 'Tuition Fee', class_id: null, amount: 11000, academic_year: '2027-28', active: true, pricing: 'fixed' }];
    expect(buildNextYearLines(withNext, { fromYear: '2026-27', toYear: '2027-28', change: CH })[0].status).toBe('exists');
  });
  it('a change that cannot be worked out keeps the old amount, ready to edit', () => {
    const lines = buildNextYearLines(base, { fromYear: '2026-27', toYear: '2027-28', change: { ...CH, value: '' } });
    expect(lines[0].newAmount).toBe('10000');
  });
  it('does not touch last year or the source rows', () => {
    const copy = JSON.parse(JSON.stringify(base));
    buildNextYearLines(base, { fromYear: '2026-27', toYear: '2027-28', change: CH });
    expect(base).toEqual(copy);
  });
});

describe('nextYearInsertRows', () => {
  const lines = buildNextYearLines(base, { fromYear: '2026-27', toYear: '2027-28', change: CH });
  it('builds the rows with the new year, the edited amount and shifted date', () => {
    lines[0].newAmount = '11500';
    const rows = nextYearInsertRows(lines, { appId: 'A', toYear: '2027-28' });
    expect(rows[0]).toEqual({
      app_id: 'A', class_id: 'c5', fee_type: 'Tuition Fee', amount: 11500, due_date: '2027-07-10',
      academic_year: '2027-28', category: 'tuition', frequency: 'yearly', applies_to: 'all', pricing: 'fixed',
    });
    expect(rows[1].amount).toBe(0);
    expect(rows[1].pricing).toBe('hostel_room');
  });
  it('leaves out unticked lines and lines with a bad amount', () => {
    const l2 = buildNextYearLines(base, { fromYear: '2026-27', toYear: '2027-28', change: CH });
    l2[0].newAmount = '';
    expect(lineProblem(l2[0])).toBe('Enter the amount');
    expect(nextYearInsertRows(l2, { appId: 'A', toYear: '2027-28' }).map((r) => r.fee_type)).toEqual(['Hostel Fee']);
    l2[1].picked = false;
    expect(nextYearInsertRows(l2, { appId: 'A', toYear: '2027-28' })).toEqual([]);
  });
});

describe('mid-year change', () => {
  it('lists only active fixed fees of the year, and only ticks those that change', () => {
    const lines = buildChangeLines(base, { year: '2026-27', change: CH });
    expect(lines.map((l) => l.id)).toEqual(['s1']);
    expect(lines[0].newAmount).toBe('11000');
    expect(changeUpdates(lines)).toEqual([{ id: 's1', amount: 11000 }]);
  });
  it('an edited amount is used, an unchanged or bad one is not saved', () => {
    const lines = buildChangeLines(base, { year: '2026-27', change: CH });
    lines[0].newAmount = '10800';
    expect(changeUpdates(lines)).toEqual([{ id: 's1', amount: 10800 }]);
    lines[0].newAmount = '10000';
    expect(changeUpdates(lines)).toEqual([]);
    lines[0].newAmount = '';
    expect(changeUpdates(lines)).toEqual([]);
  });
  it('with no usable change nothing is ticked', () => {
    const lines = buildChangeLines(base, { year: '2026-27', change: { ...CH, value: '' } });
    expect(lines[0].picked).toBe(false);
  });
});

describe('promotionDoneFor', () => {
  it('is done only for a batch to that year that has not been reverted', () => {
    expect(promotionDoneFor([{ to_academic_year: '2027-28', status: 'completed' }], '2027-28')).toBe(true);
    expect(promotionDoneFor([{ to_academic_year: '2027-28', status: 'reverted' }], '2027-28')).toBe(false);
    expect(promotionDoneFor([{ to_academic_year: '2026-27', status: 'completed' }], '2027-28')).toBe(false);
    expect(promotionDoneFor([{ to_academic_year: ' 2027-28 ', status: null }], '2027-28')).toBe(true);
    expect(promotionDoneFor([], '2027-28')).toBe(false);
  });
});

describe('amountLooksOff (typing slips)', () => {
  it('flags more than 50% up or down, not ordinary rises', () => {
    expect(amountLooksOff(10000, '11000')).toBe(false);
    expect(amountLooksOff(10000, '15000')).toBe(false);
    expect(amountLooksOff(10000, '110000')).toBe(true);
    expect(amountLooksOff(10000, '1100')).toBe(true);
    expect(amountLooksOff(10000, '4900')).toBe(true);
    expect(amountLooksOff(10000, '')).toBe(false);
    expect(amountLooksOff(0, '500')).toBe(false);
  });
});

describe('feeDuesRisk', () => {
  it('a fee of an ended year is risky', () => {
    expect(feeDuesRisk({ feeYear: '2025-26', thisYear: '2026-27', promotionDone: false })).toBe('past_year');
  });
  it("this year's fee is risky once students are promoted", () => {
    expect(feeDuesRisk({ feeYear: '2026-27', thisYear: '2026-27', promotionDone: true })).toBe('promoted');
  });
  it('this year before promotion, and next year, are fine', () => {
    expect(feeDuesRisk({ feeYear: '2026-27', thisYear: '2026-27', promotionDone: false })).toBe('');
    expect(feeDuesRisk({ feeYear: '2026-27', thisYear: '2026-27', promotionDone: null })).toBe('');
    expect(feeDuesRisk({ feeYear: '2027-28', thisYear: '2026-27', promotionDone: true })).toBe('');
  });
  it('missing years are not flagged', () => {
    expect(feeDuesRisk({ feeYear: '', thisYear: '2026-27', promotionDone: true })).toBe('');
  });
});
