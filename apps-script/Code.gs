/**
 * GymPulse — Google Sheets + WhatsApp Reminder Automation (Apps Script)
 * ---------------------------------------------------------------------
 * Paste this entire file into your Google Sheet:
 *   Extensions -> Apps Script -> Code.gs -> Save -> Reload Sheet
 *
 * Implements the full flowchart directly inside Google Sheets:
 *   1. Set up gym, plans, and WhatsApp (Settings & Plans tabs)
 *   2. Add member or receive signup (Menu + Web App doPost/doGet)
 *   3. Save contact, plan, consent, and due date (Members tab)
 *   4. Send welcome message (Meta WhatsApp Cloud API)
 *   5. Track membership, payments, and visits:
 *      - Check-in dialog (active -> record visit; overdue -> renewal prompt)
 *      - Daily time-driven trigger -> scheduled due-soon & overdue reminders
 *      - Confirm payment -> receipt no, extend due date, WhatsApp receipt
 *      - Dashboard tab live formulas & alerts
 *
 * To go live with Meta WhatsApp Cloud API, go to:
 *   Project Settings -> Script Properties -> Add:
 *     WHATSAPP_MODE = cloud_api          (or "simulator" for dry-run logging)
 *     WHATSAPP_PHONE_NUMBER_ID = <your Meta Phone Number ID>
 *     WHATSAPP_ACCESS_TOKEN = <your Meta Permanent Access Token>
 *     WHATSAPP_GRAPH_VERSION = v22.0
 *     WHATSAPP_VERIFY_TOKEN = gym-reminder-verify-token
 *     WHATSAPP_USE_TEMPLATES = false     (set true if using approved templates)
 */

const TABS = {
  DASHBOARD: 'Dashboard',
  SETTINGS: 'Settings',
  PLANS: 'Plans',
  MEMBERS: 'Members',
  PAYMENTS: 'Payments',
  VISITS: 'Visits',
  MESSAGES: 'WhatsApp_Messages',
};

function onOpen() {
  SpreadsheetApp.getUi()
    .createMenu('💪 GymPulse WhatsApp')
    .addItem('➕ Add New Member (+ Welcome)', 'promptAddMember')
    .addItem('✅ Check In Member', 'promptCheckIn')
    .addItem('💳 Confirm Payment (+ Receipt)', 'promptConfirmPayment')
    .addSeparator()
    .addItem('⏰ Run Reminder Sweep Now', 'runReminderSweep')
    .addItem('⚡ Force Send All Due/Overdue', 'runReminderSweepForce')
    .addSeparator()
    .addItem('🕒 Install Daily Auto-Trigger (9 AM)', 'installDailyTrigger')
    .addItem('📨 Send Test WhatsApp Message', 'promptTestMessage')
    .addToUi();
}

// ---------- Helpers ----------
function getSheet(name) {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const sh = ss.getSheetByName(name);
  if (!sh) throw new Error('Missing tab: ' + name);
  return sh;
}

function getRowsAsObjects(tabName) {
  const sh = getSheet(tabName);
  const values = sh.getDataRange().getValues();
  if (values.length < 2) return [];
  const headers = values[0].map(String);
  return values.slice(1).map((row, i) => {
    const obj = { _row: i + 2 };
    headers.forEach((h, c) => (obj[h] = row[c]));
    return obj;
  });
}

function getSettingsMap() {
  const rows = getRowsAsObjects(TABS.SETTINGS);
  const map = {};
  rows.forEach((r) => {
    if (r.key) map[String(r.key).trim()] = r.value;
  });
  return map;
}

function normalizePhone(raw, defaultCC) {
  const digits = String(raw || '').replace(/\D/g, '');
  if (!digits) return '';
  if (String(raw).trim().startsWith('+')) return digits;
  if (digits.length === 10 && defaultCC) return String(defaultCC) + digits;
  if (digits.startsWith('0') && digits.length === 11 && defaultCC) return String(defaultCC) + digits.slice(1);
  return digits;
}

function toISODate(d) {
  return Utilities.formatDate(d instanceof Date ? d : new Date(d), Session.getScriptTimeZone(), 'yyyy-MM-dd');
}

function addDays(isoOrDate, days) {
  const d = isoOrDate instanceof Date ? new Date(isoOrDate) : new Date(String(isoOrDate) + 'T00:00:00');
  d.setDate(d.getDate() + Number(days));
  return toISODate(d);
}

function diffDaysFromToday(dueVal) {
  const todayStr = toISODate(new Date());
  const dueStr = dueVal instanceof Date ? toISODate(dueVal) : String(dueVal).slice(0, 10);
  const t = new Date(todayStr + 'T00:00:00Z').getTime();
  const d = new Date(dueStr + 'T00:00:00Z').getTime();
  return Math.round((d - t) / 86400000);
}

function renderTemplate(tpl, vars) {
  return String(tpl || '').replace(/\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g, (_, k) =>
    vars[k] !== undefined && vars[k] !== null ? String(vars[k]) : ''
  );
}

function nextCode(tabName, colName, prefix, pad) {
  const rows = getRowsAsObjects(tabName);
  let max = 0;
  rows.forEach((r) => {
    const m = String(r[colName] || '').match(/(\d+)$/);
    if (m) max = Math.max(max, parseInt(m[1], 10));
  });
  return prefix + String(max + 1).padStart(pad, '0');
}

// ---------- WhatsApp Sender (Simulator + Meta Cloud API) ----------
function sendWhatsAppMessage(opts) {
  const props = PropertiesService.getScriptProperties();
  const settings = getSettingsMap();
  const mode = (props.getProperty('WHATSAPP_MODE') || settings.whatsapp_mode || 'simulator').toLowerCase();
  const phone = normalizePhone(opts.toPhone, settings.default_country_code || '91');
  const msgSh = getSheet(TABS.MESSAGES);
  const nowIso = new Date().toISOString();

  // Dedupe check
  if (opts.dedupeKey) {
    const existing = getRowsAsObjects(TABS.MESSAGES).find(
      (r) => r.dedupe_key === opts.dedupeKey && r.status !== 'failed'
    );
    if (existing) {
      return { ok: true, skipped: true, reason: 'Duplicate skipped' };
    }
  }

  let status = 'delivered';
  let provider = 'simulator';
  let providerMsgId = 'sim_' + Utilities.getUuid().slice(0, 12);
  let errorMessage = '';

  if (mode === 'cloud_api') {
    provider = 'cloud_api';
    const phoneId = props.getProperty('WHATSAPP_PHONE_NUMBER_ID');
    const token = props.getProperty('WHATSAPP_ACCESS_TOKEN');
    const ver = props.getProperty('WHATSAPP_GRAPH_VERSION') || 'v22.0';
    if (!phoneId || !token) {
      status = 'failed';
      errorMessage = 'Missing WHATSAPP_PHONE_NUMBER_ID or WHATSAPP_ACCESS_TOKEN in Script Properties';
    } else {
      const payload = {
        messaging_product: 'whatsapp',
        recipient_type: 'individual',
        to: phone,
        type: 'text',
        text: { preview_url: true, body: String(opts.body || '') },
      };
      try {
        const res = UrlFetchApp.fetch(`https://graph.facebook.com/${ver}/${phoneId}/messages`, {
          method: 'post',
          contentType: 'application/json',
          headers: { Authorization: 'Bearer ' + token },
          payload: JSON.stringify(payload),
          muteHttpExceptions: true,
        });
        const json = JSON.parse(res.getContentText() || '{}');
        if (res.getResponseCode() >= 200 && res.getResponseCode() < 300) {
          status = 'sent';
          providerMsgId = (json.messages && json.messages[0] && json.messages[0].id) || providerMsgId;
        } else {
          status = 'failed';
          errorMessage = (json.error && json.error.message) || 'HTTP ' + res.getResponseCode();
        }
      } catch (e) {
        status = 'failed';
        errorMessage = e.message;
      }
    }
  }

  const msgId = nextCode(TABS.MESSAGES, 'msg_id', 'MSG-', 4);
  msgSh.appendRow([
    msgId,
    opts.memberId || '',
    opts.memberName || '',
    "'" + phone,
    'outbound',
    opts.messageType || 'custom',
    String(opts.body || ''),
    provider,
    providerMsgId,
    status,
    errorMessage,
    opts.dedupeKey || '',
    nowIso,
  ]);
  return { ok: status !== 'failed', skipped: false, status, errorMessage, msgId };
}

// ---------- Core Automation: Add Member + Welcome ----------
function addMemberRecord(input) {
  const settings = getSettingsMap();
  const plans = getRowsAsObjects(TABS.PLANS);
  const plan = plans.find((p) => String(p.plan_id) === String(input.plan_id) || p.name === input.plan_name);
  if (!plan) throw new Error('Plan not found');

  const membersSh = getSheet(TABS.MEMBERS);
  const rows = getRowsAsObjects(TABS.MEMBERS);
  const memberId = rows.length ? Math.max(...rows.map((r) => Number(r.member_id) || 0)) + 1 : 1;
  const memberCode = nextCode(TABS.MEMBERS, 'member_code', 'GYM-', 4);
  const phone = normalizePhone(input.phone, settings.default_country_code || '91');
  const startDate = input.start_date || toISODate(new Date());
  const dueDate = input.due_date || addDays(startDate, plan.duration_days);
  const consent = input.whatsapp_consent ? 'YES' : 'NO';
  const nowIso = new Date().toISOString();
  const nextRow = membersSh.getLastRow() + 1;

  membersSh.appendRow([
    memberId,
    memberCode,
    input.full_name,
    "'" + phone,
    input.email || '',
    plan.plan_id,
    plan.name,
    plan.price,
    startDate,
    dueDate,
    `=IF(J${nextRow}="","",J${nextRow}-TODAY())`,
    `=IF(O${nextRow}="YES","inactive",IF(K${nextRow}<-3,"expired",IF(K${nextRow}<0,"overdue",IF(K${nextRow}<=5,"due_soon","active"))))`,
    consent,
    consent === 'YES' ? nowIso : '',
    'NO',
    input.source || 'sheet',
    input.notes || '',
    nowIso,
    nowIso,
  ]);

  let welcome = { skipped: true, reason: 'No consent' };
  if (consent === 'YES') {
    const body = renderTemplate(settings.template_welcome, {
      gym_name: settings.gym_name,
      name: input.full_name,
      first_name: String(input.full_name).split(/\s+/)[0],
      plan_name: plan.name,
      member_code: memberCode,
      due_date: dueDate,
      amount: (settings.currency_symbol || '₹') + plan.price,
    });
    welcome = sendWhatsAppMessage({
      memberId,
      memberName: input.full_name,
      toPhone: phone,
      messageType: 'welcome',
      body,
      dedupeKey: `welcome:${memberId}`,
    });
  }
  return { member_id: memberId, member_code: memberCode, due_date: dueDate, welcome };
}

// ---------- Core Automation: Scheduled Reminder Sweep ----------
function runReminderSweepForce() {
  return runReminderSweep(true);
}

function runReminderSweep(force) {
  const settings = getSettingsMap();
  const members = getRowsAsObjects(TABS.MEMBERS);
  const dueSchedule = String(settings.reminder_days_before || '5,3,1,0')
    .split(',')
    .map((s) => parseInt(s.trim(), 10))
    .filter((n) => !isNaN(n));
  const dueSoonWindow = Number(settings.due_soon_days || 5);
  const today = toISODate(new Date());
  const overdueInterval = Math.max(1, Number(settings.overdue_followup_days || 2));
  const msgs = getRowsAsObjects(TABS.MESSAGES);

  let dueSent = 0;
  let overdueSent = 0;
  let skipped = 0;

  members.forEach((m) => {
    if (String(m.is_paused).toUpperCase() === 'YES') return;
    if (String(m.whatsapp_consent).toUpperCase() !== 'YES') {
      skipped++;
      return;
    }
    const daysLeft = diffDaysFromToday(m.due_date);
    const vars = {
      name: m.full_name,
      first_name: String(m.full_name).split(/\s+/)[0],
      gym_name: settings.gym_name,
      plan_name: m.plan_name,
      amount: (settings.currency_symbol || '₹') + m.plan_price,
      due_date: m.due_date instanceof Date ? toISODate(m.due_date) : String(m.due_date).slice(0, 10),
      payment_link: settings.default_payment_link,
      days_left: Math.max(0, daysLeft),
      days_overdue: Math.max(0, -daysLeft),
    };

    if (daysLeft >= 0 && (dueSchedule.includes(daysLeft) || (force && daysLeft <= dueSoonWindow))) {
      const key = force ? `due_force:${m.member_id}:${today}` : `due_soon:${m.member_id}:${vars.due_date}:${daysLeft}`;
      const res = sendWhatsAppMessage({
        memberId: m.member_id,
        memberName: m.full_name,
        toPhone: m.phone,
        messageType: 'reminder_due_soon',
        body: renderTemplate(settings.template_reminder_due_soon, vars),
        dedupeKey: key,
      });
      if (res.ok && !res.skipped) dueSent++;
      else skipped++;
    } else if (daysLeft < 0) {
      if (!force) {
        const last = msgs
          .filter((x) => String(x.member_id) === String(m.member_id) && x.message_type === 'reminder_overdue' && x.status !== 'failed')
          .sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)))[0];
        if (last) {
          const hrs = (Date.now() - new Date(last.created_at).getTime()) / 3600000;
          if (hrs < overdueInterval * 24 - 1) {
            skipped++;
            return;
          }
        }
      }
      const key = force ? `overdue_force:${m.member_id}:${Date.now()}` : `overdue:${m.member_id}:${today}`;
      const res = sendWhatsAppMessage({
        memberId: m.member_id,
        memberName: m.full_name,
        toPhone: m.phone,
        messageType: 'reminder_overdue',
        body: renderTemplate(settings.template_reminder_overdue, vars),
        dedupeKey: key,
      });
      if (res.ok && !res.skipped) overdueSent++;
      else skipped++;
    }
  });

  try {
    SpreadsheetApp.getUi().alert(`Reminder sweep complete!\nDue soon sent: ${dueSent}\nOverdue sent: ${overdueSent}\nSkipped: ${skipped}`);
  } catch (_) {}
  return { dueSent, overdueSent, skipped };
}

// ---------- Core Automation: Confirm Payment & Send Receipt ----------
function confirmPayment(memberCodeOrPhone, method, ref) {
  const settings = getSettingsMap();
  const membersSh = getSheet(TABS.MEMBERS);
  const members = getRowsAsObjects(TABS.MEMBERS);
  const plans = getRowsAsObjects(TABS.PLANS);
  const q = String(memberCodeOrPhone).trim().toUpperCase();
  const m = members.find(
    (x) => String(x.member_code).toUpperCase() === q || String(x.phone).replace(/\D/g, '').endsWith(q.replace(/\D/g, '') || '___')
  );
  if (!m) throw new Error('Member not found: ' + memberCodeOrPhone);

  const plan = plans.find((p) => String(p.plan_id) === String(m.plan_id)) || { name: m.plan_name, price: m.plan_price, duration_days: 30 };
  const daysLeft = diffDaysFromToday(m.due_date);
  const periodStart = daysLeft >= 0 ? (m.due_date instanceof Date ? toISODate(m.due_date) : String(m.due_date).slice(0, 10)) : toISODate(new Date());
  const periodEnd = addDays(periodStart, plan.duration_days);
  const receiptNo = nextCode(TABS.PAYMENTS, 'receipt_no', `RCP-${new Date().getFullYear()}-`, 4);
  const nowIso = new Date().toISOString();

  const paySh = getSheet(TABS.PAYMENTS);
  const payRows = getRowsAsObjects(TABS.PAYMENTS);
  const payId = payRows.length ? Math.max(...payRows.map((r) => Number(r.payment_id) || 0)) + 1 : 1;

  paySh.appendRow([
    payId,
    receiptNo,
    m.member_id,
    m.member_code,
    m.full_name,
    plan.plan_id,
    plan.name,
    plan.price,
    method || 'UPI',
    ref || '',
    periodStart,
    periodEnd,
    'confirmed',
    'Confirmed via GymPulse',
    nowIso,
  ]);

  // Update member due date & unpause (cols J=10, O=15, S=19)
  membersSh.getRange(m._row, 10).setValue(periodEnd);
  membersSh.getRange(m._row, 15).setValue('NO');
  membersSh.getRange(m._row, 19).setValue(nowIso);

  if (String(m.whatsapp_consent).toUpperCase() === 'YES') {
    const body = renderTemplate(settings.template_payment_receipt, {
      first_name: String(m.full_name).split(/\s+/)[0],
      gym_name: settings.gym_name,
      receipt_no: receiptNo,
      plan_name: plan.name,
      amount: (settings.currency_symbol || '₹') + plan.price,
      payment_method: method || 'UPI',
      due_date: periodEnd,
    });
    sendWhatsAppMessage({
      memberId: m.member_id,
      memberName: m.full_name,
      toPhone: m.phone,
      messageType: 'payment_receipt',
      body,
      dedupeKey: `receipt:${receiptNo}`,
    });
  }
  return { receiptNo, periodEnd, memberName: m.full_name };
}

// ---------- UI Menu Prompts ----------
function promptAddMember() {
  const ui = SpreadsheetApp.getUi();
  const name = ui.prompt('Add Member (1/3)', 'Full Name:', ui.ButtonSet.OK_CANCEL);
  if (name.getSelectedButton() !== ui.Button.OK) return;
  const phone = ui.prompt('Add Member (2/3)', 'WhatsApp Phone (with or without +91):', ui.ButtonSet.OK_CANCEL);
  if (phone.getSelectedButton() !== ui.Button.OK) return;
  const plans = getRowsAsObjects(TABS.PLANS).filter((p) => String(p.is_active).toUpperCase() === 'YES');
  const planList = plans.map((p) => `${p.plan_id}: ${p.name} (${p.price})`).join('\n');
  const planRes = ui.prompt('Add Member (3/3)', 'Enter Plan ID:\n' + planList, ui.ButtonSet.OK_CANCEL);
  if (planRes.getSelectedButton() !== ui.Button.OK) return;

  const res = addMemberRecord({
    full_name: name.getResponseText().trim(),
    phone: phone.getResponseText().trim(),
    plan_id: planRes.getResponseText().trim(),
    whatsapp_consent: true,
    source: 'sheet_menu',
  });
  ui.alert(`Added ${res.member_code}!\nDue: ${res.due_date}\nWelcome message: ${res.welcome.status || res.welcome.reason}`);
}

function promptCheckIn() {
  const ui = SpreadsheetApp.getUi();
  const qRes = ui.prompt('Check In Member', 'Enter Member Code (e.g. GYM-1001) or phone:', ui.ButtonSet.OK_CANCEL);
  if (qRes.getSelectedButton() !== ui.Button.OK) return;
  const q = qRes.getResponseText().trim().toUpperCase();
  const m = getRowsAsObjects(TABS.MEMBERS).find(
    (x) => String(x.member_code).toUpperCase() === q || String(x.phone).replace(/\D/g, '').endsWith(q.replace(/\D/g, '') || '___')
  );
  if (!m) return ui.alert('Member not found.');

  const days = diffDaysFromToday(m.due_date);
  const allowed = String(m.is_paused).toUpperCase() !== 'YES' && days >= 0;
  const visitsSh = getSheet(TABS.VISITS);
  const visitId = nextCode(TABS.VISITS, 'visit_id', 'VST-', 4);
  visitsSh.appendRow([
    visitId,
    m.member_id,
    m.member_code,
    m.full_name,
    new Date().toISOString(),
    toISODate(new Date()),
    allowed ? 'allowed' : 'blocked',
    allowed ? (days <= 5 ? `Due soon (${days}d)` : 'Active and paid') : `Overdue/Expired (${days}d)`,
  ]);

  if (allowed) {
    ui.alert(`✅ Check-In Approved!\n${m.full_name} (${m.member_code})\nDue in ${days} day(s).`);
  } else {
    ui.alert(`⛔ Check-In Blocked — Renewal Needed!\n${m.full_name} (${m.member_code})\nPayment is overdue by ${Math.abs(days)} day(s).\nUse "Confirm Payment (+ Receipt)" menu item to renew.`);
  }
}

function promptConfirmPayment() {
  const ui = SpreadsheetApp.getUi();
  const code = ui.prompt('Confirm Payment (1/2)', 'Member Code (e.g. GYM-1003):', ui.ButtonSet.OK_CANCEL);
  if (code.getSelectedButton() !== ui.Button.OK) return;
  const method = ui.prompt('Confirm Payment (2/2)', 'Method (UPI / Cash / Card):', ui.ButtonSet.OK_CANCEL);
  if (method.getSelectedButton() !== ui.Button.OK) return;
  const res = confirmPayment(code.getResponseText(), method.getResponseText() || 'UPI', '');
  ui.alert(`Payment Confirmed!\nReceipt: ${res.receiptNo}\nNew Due Date: ${res.periodEnd}\nWhatsApp receipt queued.`);
}

function promptTestMessage() {
  const ui = SpreadsheetApp.getUi();
  const phone = ui.prompt('Send Test WhatsApp', 'Enter destination phone:', ui.ButtonSet.OK_CANCEL);
  if (phone.getSelectedButton() !== ui.Button.OK) return;
  const res = sendWhatsAppMessage({
    toPhone: phone.getResponseText(),
    messageType: 'test',
    body: 'Test message from GymPulse Google Sheets Automation ✅',
  });
  ui.alert(`Result: ${res.status}${res.errorMessage ? '\nError: ' + res.errorMessage : ''}`);
}

function installDailyTrigger() {
  ScriptApp.getProjectTriggers()
    .filter((t) => t.getHandlerFunction() === 'runReminderSweep')
    .forEach((t) => ScriptApp.deleteTrigger(t));
  ScriptApp.newTrigger('runReminderSweep').timeBased().everyDays(1).atHour(9).create();
  SpreadsheetApp.getUi().alert('Daily WhatsApp reminder trigger installed (9:00 AM daily)!');
}

// ---------- Meta WhatsApp Webhook (Optional Web App Deployment) ----------
function doGet(e) {
  const props = PropertiesService.getScriptProperties();
  const expected = props.getProperty('WHATSAPP_VERIFY_TOKEN') || 'gym-reminder-verify-token';
  if (e.parameter['hub.mode'] === 'subscribe' && e.parameter['hub.verify_token'] === expected) {
    return ContentService.createTextOutput(e.parameter['hub.challenge']);
  }
  return ContentService.createTextOutput('GymPulse Apps Script Webhook OK');
}

function doPost(e) {
  try {
    const body = JSON.parse(e.postData.contents || '{}');
    if (body.action === 'signup') {
      return ContentService.createTextOutput(JSON.stringify(addMemberRecord(body))).setMimeType(ContentService.MimeType.JSON);
    }
    const entries = body.entry || [];
    entries.forEach((en) => {
      (en.changes || []).forEach((ch) => {
        const msgs = (ch.value && ch.value.messages) || [];
        msgs.forEach((msg) => {
          if (msg.type === 'text' && msg.text && msg.text.body) {
            const text = msg.text.body.trim();
            const phone = normalizePhone(msg.from, '91');
            const membersSh = getSheet(TABS.MEMBERS);
            const m = getRowsAsObjects(TABS.MEMBERS).find((x) => String(x.phone).replace(/\D/g, '') === phone);
            getSheet(TABS.MESSAGES).appendRow([
              nextCode(TABS.MESSAGES, 'msg_id', 'MSG-', 4),
              m ? m.member_id : '',
              m ? m.full_name : '',
              "'" + phone,
              'inbound',
              'reply',
              text,
              'cloud_api',
              msg.id || '',
              'received',
              '',
              '',
              new Date().toISOString(),
            ]);
            if (m && text.toUpperCase() === 'STOP') membersSh.getRange(m._row, 13).setValue('NO');
            if (m && text.toUpperCase() === 'START') membersSh.getRange(m._row, 13).setValue('YES');
          }
        });
      });
    });
  } catch (err) {
    console.error(err);
  }
  return ContentService.createTextOutput('EVENT_RECEIVED');
}
