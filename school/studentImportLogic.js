// school/studentImportLogic.js — NEW
// Everything the student import needs that is not screen code:
// the column list, the Excel template, reading .xlsx / .csv files,
// and the same checks the single admission form uses.
// ExcelJS is loaded only when needed so the rest of the site stays light.
import { validators } from '../shared/useFormValidation';

export const MAX_ROWS = 500;
export const MAX_FILE_BYTES = 2 * 1024 * 1024;

const GENDERS      = ['Male', 'Female', 'Other'];
const CATEGORIES   = ['OC', 'BC-A', 'BC-B', 'BC-C', 'BC-D', 'BC-E', 'SC', 'ST', 'EWS', 'Other'];
const MEDIUMS      = ['Telugu Medium', 'English Medium', 'Hindi Medium', 'Urdu Medium'];
const BLOOD_GROUPS = ['A+', 'A-', 'B+', 'B-', 'AB+', 'AB-', 'O+', 'O-', 'Unknown'];
const RELIGIONS    = ['Hindu', 'Muslim', 'Christian', 'Sikh', 'Buddhist', 'Jain', 'Other'];
const TYPE_LABELS  = ['Day Scholar', 'Hostel'];

// key = field sent to the database function; label = heading in the template
export const COLUMNS = [
  { key: 'full_name',        label: 'Full name',                   required: true, alias: ['fullname', 'name', 'studentname', 'fullnameenglish'] },
  { key: 'full_name_telugu', label: 'Full name (Telugu)',          alias: ['teluguname', 'fullnametelugu'], textual: true },
  { key: 'dob',              label: 'Date of birth (DD-MM-YYYY)',  required: true, alias: ['dob', 'dateofbirth'], date: true },
  { key: 'gender',           label: 'Gender',                      required: true, list: GENDERS },
  { key: 'admission_no',     label: 'Admission number',            required: true, alias: ['admissionno', 'admno'], textual: true },
  { key: 'admission_date',   label: 'Admission date (DD-MM-YYYY)', alias: ['admissiondate'], date: true },
  { key: 'class_name',       label: 'Class',                       required: true, alias: ['classname'] },
  { key: 'section',          label: 'Section',                     textual: true },
  { key: 'medium',           label: 'Medium',                      list: MEDIUMS },
  { key: 'student_type',     label: 'Student type',                list: TYPE_LABELS },
  { key: 'father_name',      label: "Father's name",               required: true, alias: ['fathername'] },
  { key: 'mother_name',      label: "Mother's name",               alias: ['mothername'] },
  { key: 'parent_phone',     label: 'Parent phone',                required: true, alias: ['phone', 'phonenumber', 'whatsappphonenumber', 'mobile', 'parentmobile'], textual: true },
  { key: 'blood_group',      label: 'Blood group',                 list: BLOOD_GROUPS },
  { key: 'caste_category',   label: 'Caste category',              alias: ['category', 'caste'], list: CATEGORIES },
  { key: 'religion',         label: 'Religion',                    list: RELIGIONS },
  { key: 'annual_income',    label: 'Annual income',               alias: ['annualfamilyincome', 'income'] },
  { key: 'village_name',     label: 'Village / Town',              alias: ['village', 'town', 'villagetown'] },
  { key: 'mandal_name',      label: 'Mandal',                      alias: ['mandal'] },
  { key: 'district_name',    label: 'District',                    alias: ['district'] },
  { key: 'state',            label: 'State' },
  { key: 'apaar_id',         label: 'APAAR ID',                    alias: ['apaar', 'apaarid'], textual: true },
];

const FIELD_LABEL = Object.fromEntries(COLUMNS.map((c) => [c.key, c.label.replace(/\s*\(.*\)\s*$/, '')]));

function normHeader(s) {
  return String(s ?? '').toLowerCase().replace(/\*/g, '').replace(/[^a-z0-9]/g, '');
}

const HEADER_LOOKUP = (() => {
  const m = new Map();
  COLUMNS.forEach((c) => {
    m.set(normHeader(c.label), c.key);
    m.set(normHeader(c.key), c.key);
    (c.alias || []).forEach((a) => m.set(a, c.key));
  });
  return m;
})();

// ─────────────────────────────────────────────────────────────
// Template
// ─────────────────────────────────────────────────────────────
function colLetter(i) { return String.fromCharCode(65 + i); }

export async function buildTemplateBlob(classNames) {
  const ExcelJS = (await import('exceljs')).default;
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('Students');
  ws.columns = COLUMNS.map((c) => ({
    header: c.label + (c.required ? ' *' : ''),
    key: c.key,
    width: Math.max(16, c.label.length + 6),
  }));
  ws.getRow(1).eachCell((cell, n) => {
    const required = COLUMNS[n - 1]?.required;
    cell.font = { bold: true, color: { argb: 'FF111113' } };
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: required ? 'FFE8A020' : 'FFD9D9D9' } };
  });
  ws.views = [{ state: 'frozen', ySplit: 1 }];

  const LAST = MAX_ROWS + 1;
  COLUMNS.forEach((c, i) => {
    const col = ws.getColumn(c.key);
    if (c.textual) col.numFmt = '@';
    if (c.date) col.numFmt = 'dd-mm-yyyy';
    const L = colLetter(i);
    if (c.list) {
      ws.dataValidations.add(`${L}2:${L}${LAST}`, {
        type: 'list', allowBlank: true, showErrorMessage: true,
        formulae: [`"${c.list.join(',')}"`],
      });
    }
    if (c.key === 'class_name') {
      const end = Math.max(2, classNames.length + 1);
      ws.dataValidations.add(`${L}2:${L}${LAST}`, {
        type: 'list', allowBlank: true, showErrorMessage: true,
        formulae: [`'Your classes'!$A$2:$A$${end}`],
      });
    }
  });

  const cs = wb.addWorksheet('Your classes');
  cs.getCell('A1').value = 'Class names (copy exactly)';
  cs.getCell('A1').font = { bold: true };
  cs.getColumn(1).width = 30;
  classNames.forEach((n, i) => { cs.getCell(`A${i + 2}`).value = n; });

  const info = wb.addWorksheet('How to fill');
  info.getColumn(1).width = 110;
  [
    'HOW TO FILL THIS SHEET',
    '1. Fill the "Students" sheet, one student per row, starting at row 2. Do not change the headings.',
    '2. Orange headings are required. Grey headings are optional and can stay empty.',
    '3. Dates are DD-MM-YYYY, for example 05-06-2015.',
    '4. Class must match one of the names in the "Your classes" sheet.',
    '5. Gender: Male, Female or Other. Student type: Day Scholar or Hostel.',
    '6. Admission number must be different for every student.',
    `7. At most ${MAX_ROWS} students per file. For more, make a second file.`,
    '8. Save the file, then upload it on the Student Admission page. You will see a preview before anything is saved.',
    '',
    'Example row (do not copy this into the sheet):',
    'Ravi Kumar | 05-06-2015 | Male | 2025-010 | Class 1 | A | Suresh Kumar | 9876543210',
  ].forEach((t, i) => { info.getCell(`A${i + 1}`).value = t; });
  info.getCell('A1').font = { bold: true };

  const buf = await wb.xlsx.writeBuffer();
  return new Blob([buf], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
}

// ─────────────────────────────────────────────────────────────
// Reading files → [{ n: sheetRowNumber, cells: [...] }]
// ─────────────────────────────────────────────────────────────
function parseCsv(text) {
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
  const firstLine = text.split(/\r?\n/, 1)[0] || '';
  const delim = (firstLine.match(/;/g) || []).length > (firstLine.match(/,/g) || []).length ? ';' : ',';
  const rows = [];
  let row = [], cur = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (q) {
      if (ch === '"') {
        if (text[i + 1] === '"') { cur += '"'; i++; } else q = false;
      } else cur += ch;
    } else if (ch === '"') q = true;
    else if (ch === delim) { row.push(cur); cur = ''; }
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      row.push(cur); rows.push(row); row = []; cur = '';
    } else cur += ch;
  }
  if (cur !== '' || row.length) { row.push(cur); rows.push(row); }
  return rows.map((cells, i) => ({ n: i + 1, cells }));
}

function cellValue(v) {
  if (v === null || v === undefined) return '';
  if (v instanceof Date) return v;
  if (typeof v === 'object') {
    if (v.richText) return v.richText.map((t) => t.text).join('');
    if (v.result !== undefined) return cellValue(v.result);
    if (v.text !== undefined) return String(v.text);
    return '';
  }
  return v;
}

async function readXlsx(buffer) {
  const ExcelJS = (await import('exceljs')).default;
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(buffer);
  const ws = wb.getWorksheet('Students') || wb.worksheets[0];
  if (!ws) return [];
  const rows = [];
  ws.eachRow({ includeEmpty: false }, (row, n) => {
    const vals = Array.isArray(row.values) ? row.values.slice(1) : [];
    rows.push({ n, cells: vals.map(cellValue) });
  });
  return rows;
}

export async function readFileRows(file) {
  const name = (file.name || '').toLowerCase();
  if (name.endsWith('.xlsx')) return readXlsx(await file.arrayBuffer());
  if (name.endsWith('.csv') || name.endsWith('.txt')) {
    const text = new TextDecoder('utf-8').decode(await file.arrayBuffer());
    return parseCsv(text);
  }
  throw new Error('Please choose an Excel (.xlsx) or CSV (.csv) file.');
}

// ─────────────────────────────────────────────────────────────
// Turning raw cells into clean values
// ─────────────────────────────────────────────────────────────
function asText(v) {
  if (v instanceof Date) return '';
  if (v === null || v === undefined) return '';
  if (typeof v === 'number') return Number.isFinite(v) ? String(v) : '';
  return String(v).trim();
}

// returns '' (blank), 'YYYY-MM-DD' (good) or the original text (bad)
export function toIsoDate(v) {
  if (v === '' || v === null || v === undefined) return '';
  const real = (y, m, d) => {
    const dt = new Date(Date.UTC(y, m - 1, d));
    return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
  };
  const iso = (y, m, d) => `${String(y).padStart(4, '0')}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
  if (v instanceof Date) {
    if (isNaN(v.getTime())) return 'invalid date';
    return v.toISOString().slice(0, 10);
  }
  if (typeof v === 'number') {
    if (v < 1 || v > 80000) return String(v);
    return new Date(Math.round((v - 25569) * 86400000)).toISOString().slice(0, 10);
  }
  const s = String(v).trim();
  let m = s.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})$/);
  if (m && real(+m[3], +m[2], +m[1])) return iso(+m[3], +m[2], +m[1]);
  m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
  if (m && real(+m[1], +m[2], +m[3])) return iso(+m[1], +m[2], +m[3]);
  return s;
}

function pickFromList(list, v) {
  const s = asText(v);
  if (!s) return '';
  const hit = list.find((x) => x.toLowerCase() === s.toLowerCase());
  return hit || s;
}

function pickMedium(v) {
  const s = asText(v);
  if (!s) return '';
  const low = s.toLowerCase();
  const hit = MEDIUMS.find((m) => m.toLowerCase() === low || m.toLowerCase().replace(' medium', '') === low);
  return hit || s;
}

function pickType(v) {
  const s = asText(v);
  if (!s) return '';
  const low = s.toLowerCase().replace(/[\s_-]+/g, '');
  if (low === 'dayscholar' || low === 'day') return 'day_scholar';
  if (low === 'hostel' || low === 'hosteller') return 'hostel';
  return s;
}

// Finds the heading row (within the first 10 rows) and returns { headerIndex, colMap, missing }
export function findHeaders(rawRows) {
  for (let i = 0; i < Math.min(rawRows.length, 10); i++) {
    const map = {};
    rawRows[i].cells.forEach((cell, idx) => {
      const key = HEADER_LOOKUP.get(normHeader(asText(cell)));
      if (key && map[key] === undefined) map[key] = idx;
    });
    if (Object.keys(map).length >= 3) {
      const missing = COLUMNS.filter((c) => c.required && map[c.key] === undefined).map((c) => FIELD_LABEL[c.key]);
      return { headerIndex: i, colMap: map, missing };
    }
  }
  return null;
}

export function extractRows(rawRows, headerIndex, colMap) {
  const out = [];
  for (let i = headerIndex + 1; i < rawRows.length; i++) {
    const { n, cells } = rawRows[i];
    const get = (key) => (colMap[key] === undefined ? '' : cells[colMap[key]]);
    const anyValue = Object.values(colMap).some((idx) => asText(cells[idx]) !== '' || cells[idx] instanceof Date);
    if (!anyValue) continue;
    const d = {};
    COLUMNS.forEach((c) => {
      const raw = get(c.key);
      if (c.date) d[c.key] = toIsoDate(raw);
      else if (c.key === 'gender') d[c.key] = pickFromList(GENDERS, raw);
      else if (c.key === 'blood_group') d[c.key] = pickFromList(BLOOD_GROUPS, raw);
      else if (c.key === 'caste_category') d[c.key] = pickFromList(CATEGORIES, raw);
      else if (c.key === 'religion') d[c.key] = pickFromList(RELIGIONS, raw);
      else if (c.key === 'medium') d[c.key] = pickMedium(raw);
      else if (c.key === 'student_type') d[c.key] = pickType(raw);
      else if (c.key === 'annual_income') d[c.key] = asText(raw).replace(/[₹,\s]/g, '');
      else d[c.key] = asText(raw);
    });
    out.push({ row: n, data: d });
  }
  return out;
}

// ─────────────────────────────────────────────────────────────
// Same checks as the admission form (plus the dropdown lists)
// ─────────────────────────────────────────────────────────────
const CHECKS = [
  ['full_name',    [validators.required, validators.nameField, validators.minLength(2)]],
  ['dob',          [validators.required, validators.pastDate, validators.maxAge(25)]],
  ['gender',       [validators.required]],
  ['father_name',  [validators.required, validators.nameField]],
  ['parent_phone', [validators.required, validators.phone]],
  ['admission_no', [validators.required, validators.admissionNo]],
  ['admission_date', [validators.notFutureDate]],
  ['section',      [validators.maxLength(3)]],
  ['apaar_id',     [validators.apaar]],
  ['annual_income', [validators.amount]],
];

const ISO = /^\d{4}-\d{2}-\d{2}$/;

export function checkRow(data, classNameSet) {
  const errs = [];
  const add = (key, message) => errs.push({ field: FIELD_LABEL[key] || key, message });

  for (const [key, rules] of CHECKS) {
    let v = data[key];
    if ((key === 'dob' || key === 'admission_date') && v && !ISO.test(v)) { add(key, 'Enter a valid date (DD-MM-YYYY)'); continue; }
    for (const rule of rules) {
      const e = rule(v);
      if (e) { add(key, e); break; }
    }
  }
  if (data.mother_name) {
    const e = validators.nameField(data.mother_name);
    if (e) add('mother_name', e);
  }
  if (data.annual_income && !/^\d+(\.\d{1,2})?$/.test(data.annual_income)) add('annual_income', 'Enter a valid amount');
  if (data.gender && !GENDERS.includes(data.gender)) add('gender', 'Must be Male, Female or Other');
  if (data.medium && !MEDIUMS.includes(data.medium)) add('medium', 'Not one of the allowed values');
  if (data.student_type && !['day_scholar', 'hostel'].includes(data.student_type)) add('student_type', 'Must be Day Scholar or Hostel');
  if (data.blood_group && !BLOOD_GROUPS.includes(data.blood_group)) add('blood_group', 'Not one of the allowed values');
  if (data.caste_category && !CATEGORIES.includes(data.caste_category)) add('caste_category', 'Not one of the allowed values');
  if (data.religion && !RELIGIONS.includes(data.religion)) add('religion', 'Not one of the allowed values');
  if (!data.class_name) add('class_name', 'This field is required');
  else if (!classNameSet.has(data.class_name.toLowerCase())) add('class_name', `Class "${data.class_name.slice(0, 40)}" not found in your school`);
  return errs;
}

// rows: [{row, data}] → adds .errors to each; flags admission numbers repeated inside the file
export function checkAll(rows, classNames) {
  const set = new Set(classNames.map((c) => c.trim().toLowerCase()));
  const seen = new Map();
  return rows.map((r) => {
    const errors = checkRow(r.data, set);
    const key = (r.data.admission_no || '').trim().toLowerCase();
    if (key) {
      if (seen.has(key)) errors.push({ field: 'Admission number', message: `Same number as row ${seen.get(key)} in this file` });
      else seen.set(key, r.row);
    }
    return { ...r, errors };
  });
}

export function toServerRows(rows) {
  return rows.map((r) => ({ row: r.row, ...r.data }));
}

export const FIELD_LABELS = FIELD_LABEL;
