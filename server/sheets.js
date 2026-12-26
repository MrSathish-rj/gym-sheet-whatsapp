// Google Sheets API v4 Database Layer for GymPulse
// Reads & writes directly to the 7 tabs in your Google Spreadsheet:
//   Dashboard | Settings | Plans | Members | Payments | Visits | WhatsApp_Messages
//
// Required env vars:
//   GOOGLE_SHEET_ID=1kJhLjK994tydfd0Jsa8FgVk-PfJ6T_FdM0jSVtBvJds
//   GOOGLE_SERVICE_ACCOUNT_EMAIL=your-service-account@project.iam.gserviceaccount.com
//   GOOGLE_PRIVATE_KEY="-----BEGIN PRIVATE KEY-----\n...\n-----END PRIVATE KEY-----\n"

import { google } from 'googleapis';

export const TABS = {
  DASHBOARD: 'Dashboard',
  SETTINGS: 'Settings',
  PLANS: 'Plans',
  MEMBERS: 'Members',
  PAYMENTS: 'Payments',
  VISITS: 'Visits',
  MESSAGES: 'WhatsApp_Messages',
};

export const HEADERS = {
  Settings: ['key', 'value', 'description'],
  Plans: ['plan_id', 'name', 'duration_days', 'price', 'description', 'is_active', 'created_at'],
  Members: [
    'member_id', 'member_code', 'full_name', 'phone', 'email',
    'plan_id', 'plan_name', 'plan_price', 'start_date', 'due_date',
    'days_until_due', 'status', 'whatsapp_consent', 'consent_at',
    'is_paused', 'source', 'notes', 'created_at', 'updated_at',
  ],
  Payments: [
    'payment_id', 'receipt_no', 'member_id', 'member_code', 'member_name',
    'plan_id', 'plan_name', 'amount', 'method', 'reference',
    'period_start', 'period_end', 'status', 'notes', 'paid_at',
  ],
  Visits: [
    'visit_id', 'member_id', 'member_code', 'member_name',
    'checked_in_at', 'check_in_date', 'outcome', 'note',
  ],
  WhatsApp_Messages: [
    'msg_id', 'member_id', 'member_name', 'phone', 'direction',
    'message_type', 'body', 'provider', 'provider_message_id',
    'status', 'error_message', 'dedupe_key', 'created_at',
  ],
};

let sheetsClient = null;

export function getSpreadsheetId() {
  return (process.env.GOOGLE_SHEET_ID || '1kJhLjK994tydfd0Jsa8FgVk-PfJ6T_FdM0jSVtBvJds').trim();
}

export function isSheetsConfigured() {
  return Boolean(
    getSpreadsheetId() &&
      process.env.GOOGLE_SERVICE_ACCOUNT_EMAIL &&
      process.env.GOOGLE_PRIVATE_KEY
  );
}

function getClient() {
  if (sheetsClient) return sheetsClient;
  if (!isSheetsConfigured()) {
    throw new Error(
      'Google Sheets API credentials missing. Set GOOGLE_SHEET_ID, GOOGLE_SERVICE_ACCOUNT_EMAIL, and GOOGLE_PRIVATE_KEY in .env (and share the sheet with the service account email as Editor).'
    );
  }
  const auth = new google.auth.JWT({
    email: process.env.GOOGLE_SERVICE_ACCOUNT_EMAIL,
    key: process.env.GOOGLE_PRIVATE_KEY.replace(/\\n/g, '\n'),
    scopes: ['https://www.googleapis.com/auth/spreadsheets'],
  });
  sheetsClient = google.sheets({ version: 'v4', auth });
  return sheetsClient;
}

function colLetter(indexZeroBased) {
  let n = indexZeroBased + 1;
  let out = '';
  while (n > 0) {
    const rem = (n - 1) % 26;
    out = String.fromCharCode(65 + rem) + out;
    n = Math.floor((n - 1) / 26);
  }
  return out;
}

export async function readTabRows(tabName) {
  const api = getClient();
  const spreadsheetId = getSpreadsheetId();
  const res = await api.spreadsheets.values.get({
    spreadsheetId,
    range: `${tabName}!A1:Z`,
    valueRenderOption: 'FORMATTED_VALUE',
  });
  const values = res.data.values || [];
  if (values.length < 2) return [];
  const headers = values[0].map(String);
  return values.slice(1).map((row, idx) => {
    const obj = { _row: idx + 2 };
    headers.forEach((h, c) => {
      obj[h] = row[c] !== undefined ? row[c] : '';
    });
    return obj;
  });
}

export async function appendTabRow(tabName, rowArray) {
  const api = getClient();
  const spreadsheetId = getSpreadsheetId();
  const res = await api.spreadsheets.values.append({
    spreadsheetId,
    range: `${tabName}!A1`,
    valueInputOption: 'USER_ENTERED',
    insertDataOption: 'INSERT_ROWS',
    requestBody: { values: [rowArray] },
  });
  const updatedRange = res.data.updates?.updatedRange || '';
  const match = updatedRange.match(/(\d+)$/);
  return match ? Number(match[1]) : null;
}

export async function updateTabRow(tabName, rowNumber, rowArray) {
  const api = getClient();
  const spreadsheetId = getSpreadsheetId();
  const endCol = colLetter(rowArray.length - 1);
  await api.spreadsheets.values.update({
    spreadsheetId,
    range: `${tabName}!A${rowNumber}:${endCol}${rowNumber}`,
    valueInputOption: 'USER_ENTERED',
    requestBody: { values: [rowArray] },
  });
}

export async function updateCell(tabName, rowNumber, colIndexZeroBased, value) {
  const api = getClient();
  const spreadsheetId = getSpreadsheetId();
  const col = colLetter(colIndexZeroBased);
  await api.spreadsheets.values.update({
    spreadsheetId,
    range: `${tabName}!${col}${rowNumber}`,
    valueInputOption: 'USER_ENTERED',
    requestBody: { values: [[value]] },
  });
}

export async function deleteTabRow(tabName, rowNumber) {
  const api = getClient();
  const spreadsheetId = getSpreadsheetId();
  const meta = await api.spreadsheets.get({ spreadsheetId, fields: 'sheets.properties' });
  const sheet = (meta.data.sheets || []).find((s) => s.properties.title === tabName);
  if (!sheet) throw new Error(`Tab not found: ${tabName}`);
  await api.spreadsheets.batchUpdate({
    spreadsheetId,
    requestBody: {
      requests: [
        {
          deleteDimension: {
            range: {
              sheetId: sheet.properties.sheetId,
              dimension: 'ROWS',
              startIndex: rowNumber - 1,
              endIndex: rowNumber,
            },
          },
        },
      ],
    },
  });
}

export async function getNextRowCount(tabName) {
  const api = getClient();
  const spreadsheetId = getSpreadsheetId();
  const res = await api.spreadsheets.values.get({
    spreadsheetId,
    range: `${tabName}!A:A`,
  });
  return (res.data.values || []).length + 1;
}

// ---------- Typed Domain Helpers ----------
export const DEFAULT_TEMPLATES = {
  template_welcome:
    'Welcome to {{gym_name}}, {{name}}! Your *{{plan_name}}* membership ({{member_code}}) is active. Next payment due: *{{due_date}}* ({{amount}}). Reply STOP anytime to opt out.',
  template_reminder_due_soon:
    'Hi {{first_name}}, friendly reminder from *{{gym_name}}*! Your *{{plan_name}}* ({{amount}}) is due on *{{due_date}}* ({{days_left}} day(s) left). Renew here: {{payment_link}}',
  template_reminder_overdue:
    'Hi {{first_name}}, your *{{gym_name}}* payment is overdue by {{days_overdue}} day(s). Plan: *{{plan_name}}* ({{amount}}). Pay now to restore access: {{payment_link}}',
  template_payment_link:
    'Hi {{first_name}}, here is your renewal link for *{{gym_name}}* ({{plan_name}} - {{amount}}): {{payment_link}}. Reply PAID once done!',
  template_payment_receipt:
    'Payment received — thank you, {{first_name}}! Receipt: *{{receipt_no}}* | Plan: *{{plan_name}}* | Paid: *{{amount}}* ({{payment_method}}) | New Due Date: *{{due_date}}*',
};

export async function getSettings() {
  const rows = await readTabRows(TABS.SETTINGS);
  const map = {
    gym_name: 'IronPulse Fitness',
    gym_phone: '+91 98765 43210',
    gym_address: '42 MG Road, Indiranagar',
    currency_symbol: '₹',
    default_payment_link: 'https://pay.example.com/ironpulse',
    due_soon_days: '5',
    reminder_days_before: '5,3,1,0',
    overdue_followup_days: '2',
    reminder_cron_time: '09:00',
    auto_scheduler_enabled: 'YES',
    whatsapp_mode: process.env.WHATSAPP_MODE || 'simulator',
    default_country_code: process.env.DEFAULT_COUNTRY_CODE || '91',
    ...DEFAULT_TEMPLATES,
  };
  for (const r of rows) {
    if (r.key) map[String(r.key).trim()] = r.value;
  }
  return {
    ...map,
    due_soon_days: Number(map.due_soon_days || 5),
    overdue_followup_days: Number(map.overdue_followup_days || 2),
    auto_scheduler_enabled: String(map.auto_scheduler_enabled || 'YES').toUpperCase() !== 'NO',
    cloud_api_configured: Boolean(process.env.WHATSAPP_PHONE_NUMBER_ID && process.env.WHATSAPP_ACCESS_TOKEN),
    spreadsheet_id: getSpreadsheetId(),
    spreadsheet_url: `https://docs.google.com/spreadsheets/d/${getSpreadsheetId()}/edit`,
  };
}

export async function saveSettings(updates) {
  const rows = await readTabRows(TABS.SETTINGS);
  const byKey = new Map(rows.map((r) => [String(r.key).trim(), r]));
  for (const [k, v] of Object.entries(updates)) {
    const valStr = typeof v === 'boolean' ? (v ? 'YES' : 'NO') : String(v ?? '');
    if (byKey.has(k)) {
      const existing = byKey.get(k);
      await updateCell(TABS.SETTINGS, existing._row, 1, valStr);
    } else {
      await appendTabRow(TABS.SETTINGS, [k, valStr, 'Custom setting']);
    }
  }
  return getSettings();
}

export async function getPlans() {
  const rows = await readTabRows(TABS.PLANS);
  return rows.map((r) => ({
    _row: r._row,
    plan_id: Number(r.plan_id),
    name: r.name,
    duration_days: Number(r.duration_days || 30),
    price: Number(r.price || 0),
    description: r.description || '',
    is_active: String(r.is_active || 'YES').toUpperCase() === 'YES',
    created_at: r.created_at || '',
  }));
}

export async function getMembers() {
  const rows = await readTabRows(TABS.MEMBERS);
  return rows.map((r) => ({
    _row: r._row,
    member_id: Number(r.member_id),
    member_code: r.member_code,
    full_name: r.full_name,
    phone: String(r.phone || '').replace(/\D/g, ''),
    email: r.email || '',
    plan_id: Number(r.plan_id),
    plan_name: r.plan_name,
    plan_price: Number(r.plan_price || 0),
    start_date: String(r.start_date || '').slice(0, 10),
    due_date: String(r.due_date || '').slice(0, 10),
    days_until_due: Number(r.days_until_due || 0),
    sheet_status: r.status || '',
    whatsapp_consent: String(r.whatsapp_consent || '').toUpperCase() === 'YES',
    consent_at: r.consent_at || '',
    is_paused: String(r.is_paused || '').toUpperCase() === 'YES',
    source: r.source || 'admin',
    notes: r.notes || '',
    created_at: r.created_at || '',
    updated_at: r.updated_at || '',
  }));
}

export async function getPayments() {
  const rows = await readTabRows(TABS.PAYMENTS);
  return rows.map((r) => ({
    _row: r._row,
    payment_id: Number(r.payment_id),
    receipt_no: r.receipt_no,
    member_id: Number(r.member_id),
    member_code: r.member_code,
    member_name: r.member_name,
    plan_id: Number(r.plan_id),
    plan_name: r.plan_name,
    amount: Number(r.amount || 0),
    method: r.method || 'UPI',
    reference: r.reference || '',
    period_start: String(r.period_start || '').slice(0, 10),
    period_end: String(r.period_end || '').slice(0, 10),
    status: r.status || 'confirmed',
    notes: r.notes || '',
    paid_at: r.paid_at || '',
  }));
}

export async function getVisits() {
  const rows = await readTabRows(TABS.VISITS);
  return rows.map((r) => ({
    _row: r._row,
    visit_id: r.visit_id,
    member_id: Number(r.member_id),
    member_code: r.member_code,
    member_name: r.member_name,
    checked_in_at: r.checked_in_at || '',
    check_in_date: String(r.check_in_date || '').slice(0, 10),
    outcome: r.outcome || 'allowed',
    note: r.note || '',
  }));
}

export async function getMessages() {
  const rows = await readTabRows(TABS.MESSAGES);
  return rows.map((r) => ({
    _row: r._row,
    msg_id: r.msg_id,
    member_id: r.member_id ? Number(r.member_id) : null,
    member_name: r.member_name || '',
    phone: String(r.phone || '').replace(/\D/g, ''),
    direction: r.direction || 'outbound',
    message_type: r.message_type || 'custom',
    body: r.body || '',
    provider: r.provider || 'simulator',
    provider_message_id: r.provider_message_id || '',
    status: r.status || 'sent',
    error_message: r.error_message || '',
    dedupe_key: r.dedupe_key || '',
    created_at: r.created_at || '',
  }));
}

export function nextCode(items, field, prefix, pad = 4) {
  let max = 0;
  for (const item of items) {
    const match = String(item[field] || '').match(/(\d+)$/);
    if (match) max = Math.max(max, parseInt(match[1], 10));
  }
  return `${prefix}${String(max + 1).padStart(pad, '0')}`;
}
