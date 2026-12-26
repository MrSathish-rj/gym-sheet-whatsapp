import 'dotenv/config';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import {
  DEFAULT_TEMPLATES,
  TABS,
  appendTabRow,
  deleteTabRow,
  getMembers,
  getMessages,
  getNextRowCount,
  getPayments,
  getPlans,
  getSettings,
  getSpreadsheetId,
  getVisits,
  isSheetsConfigured,
  nextCode,
  saveSettings,
  updateCell,
  updateTabRow,
} from './sheets.js';
import {
  clearLoginFailures,
  clearSessionCookie,
  checkLoginRateLimit,
  createSessionToken,
  getSessionFromRequest,
  getStaffCredentials,
  recordLoginFailure,
  requireAuthApi,
  requireAuthPage,
  setSessionCookie,
  verifyCredentials,
} from './auth.js';
import { handleInboundWhatsAppMessage, sendWhatsAppMessage } from './whatsapp.js';
import { getSchedulerStatus, restartScheduler, runReminderSweep } from './scheduler.js';
import {
  addDays,
  buildTemplateVars,
  computeMemberState,
  csvEscape,
  diffDaysFromToday,
  normalizePhone,
  renderTemplate,
  toISODate,
} from './utils.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const publicDir = path.join(__dirname, '..', 'public');

const app = express();
app.use(express.json({ limit: '1mb' }));

// ---------- Auth Endpoints (Public) ----------
app.get('/login', (req, res) => {
  if (getSessionFromRequest(req)) return res.redirect('/');
  res.sendFile('login.html', { root: publicDir });
});

app.get('/api/auth/me', (req, res) => {
  const session = getSessionFromRequest(req);
  const { usingDefault } = getStaffCredentials();
  res.json({
    authenticated: Boolean(session),
    user: session?.user || null,
    using_default_password: usingDefault,
  });
});

app.post('/api/auth/login', (req, res) => {
  const ip = req.ip || req.socket?.remoteAddress || 'unknown';
  const rl = checkLoginRateLimit(ip);
  if (!rl.allowed) {
    return res.status(429).json({
      error: `Too many failed attempts. Please wait ${rl.retrySec} seconds and try again.`,
    });
  }
  const username = String(req.body?.username || '').trim();
  const password = String(req.body?.password || '');
  if (!verifyCredentials(username, password)) {
    recordLoginFailure(ip);
    return res.status(401).json({ error: 'Invalid username or password' });
  }
  clearLoginFailures(ip);
  const token = createSessionToken(username);
  setSessionCookie(res, token);
  res.json({ ok: true, user: username });
});

app.post('/api/auth/logout', (_req, res) => {
  clearSessionCookie(res);
  res.json({ ok: true });
});

// Protected staff dashboard assets
app.get('/', requireAuthPage, (_req, res) => {
  res.sendFile('index.html', { root: publicDir });
});
app.get('/index.html', requireAuthPage, (_req, res) => {
  res.sendFile('index.html', { root: publicDir });
});
app.get('/app.js', requireAuthPage, (_req, res) => {
  res.sendFile('app.js', { root: publicDir });
});

// Public static assets (styles.css, login.html, signup.html)
app.use(express.static(publicDir, { index: false }));

// Protect all staff API endpoints
app.use(
  [
    '/api/dashboard',
    '/api/settings',
    '/api/whatsapp',
    '/api/plans',
    '/api/members',
    '/api/checkin',
    '/api/visits',
    '/api/payments',
    '/api/messages',
    '/api/reminders',
    '/api/reports',
  ],
  requireAuthApi
);

// Async error helper for Express 5
const asyncHandler = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

function enrichMembers(members, visits, payments, dueSoonDays) {
  const cutoff30 = addDays(toISODate(new Date()), -30);
  return members.map((m) => {
    const state = computeMemberState(m, dueSoonDays);
    const mVisits = visits.filter((v) => v.member_id === m.member_id && v.outcome === 'allowed' && v.check_in_date >= cutoff30);
    const totalPaid = payments
      .filter((p) => p.member_id === m.member_id && p.status === 'confirmed')
      .reduce((acc, p) => acc + Number(p.amount || 0), 0);
    return {
      ...m,
      ...state,
      visits_last_30_days: mVisits.length,
      total_paid: totalPaid,
    };
  });
}

// ---------- Public Pages ----------
app.get('/signup', (_req, res) => {
  res.sendFile('signup.html', { root: publicDir });
});

app.get('/api/health', (_req, res) => {
  res.json({
    ok: true,
    storage: 'google_sheets',
    sheets_configured: isSheetsConfigured(),
    spreadsheet_id: getSpreadsheetId(),
    spreadsheet_url: `https://docs.google.com/spreadsheets/d/${getSpreadsheetId()}/edit`,
  });
});

// ---------- Public Signup ----------
app.get('/api/public/gym', asyncHandler(async (_req, res) => {
  const [settings, plans] = await Promise.all([getSettings(), getPlans()]);
  res.json({
    gym_name: settings.gym_name,
    gym_phone: settings.gym_phone,
    gym_address: settings.gym_address,
    currency_symbol: settings.currency_symbol,
    plans: plans.filter((p) => p.is_active),
  });
}));

async function createMemberAndWelcome(payload, source = 'admin') {
  const [settings, plans, members, payments] = await Promise.all([
    getSettings(),
    getPlans(),
    getMembers(),
    getPayments(),
  ]);

  const fullName = String(payload.full_name || '').trim();
  const phone = normalizePhone(payload.phone, settings.default_country_code || '91');
  const email = String(payload.email || '').trim();
  const plan = plans.find((p) => p.plan_id === Number(payload.plan_id));
  if (!fullName) throw new Error('Full name is required');
  if (!phone || phone.length < 8) throw new Error('Valid WhatsApp phone number is required');
  if (!plan) throw new Error('Please select a valid membership plan');

  const startDate = payload.start_date ? String(payload.start_date).slice(0, 10) : toISODate(new Date());
  const dueDate = payload.due_date ? String(payload.due_date).slice(0, 10) : addDays(startDate, plan.duration_days);
  const consent = Boolean(payload.whatsapp_consent);
  const now = new Date().toISOString();

  const memberId = members.length ? Math.max(...members.map((m) => m.member_id || 0)) + 1 : 1;
  const memberCode = nextCode(members, 'member_code', 'GYM-', 4);
  const rowNum = await getNextRowCount(TABS.MEMBERS);

  await appendTabRow(TABS.MEMBERS, [
    memberId,
    memberCode,
    fullName,
    `'${phone}`,
    email,
    plan.plan_id,
    plan.name,
    plan.price,
    startDate,
    dueDate,
    `=IF(J${rowNum}="","",J${rowNum}-TODAY())`,
    `=IF(O${rowNum}="YES","inactive",IF(K${rowNum}<-3,"expired",IF(K${rowNum}<0,"overdue",IF(K${rowNum}<=${settings.due_soon_days},"due_soon","active"))))`,
    consent ? 'YES' : 'NO',
    consent ? now : '',
    'NO',
    source,
    String(payload.notes || '').trim(),
    now,
    now,
  ]);

  let payment = null;
  if (payload.record_initial_payment) {
    const payId = payments.length ? Math.max(...payments.map((p) => p.payment_id || 0)) + 1 : 1;
    const receiptNo = nextCode(payments, 'receipt_no', `RCP-${new Date().getFullYear()}-`, 4);
    const amount = Number(payload.amount_paid ?? plan.price);
    const method = String(payload.payment_method || 'UPI');
    await appendTabRow(TABS.PAYMENTS, [
      payId,
      receiptNo,
      memberId,
      memberCode,
      fullName,
      plan.plan_id,
      plan.name,
      amount,
      method,
      String(payload.payment_reference || '').trim(),
      startDate,
      dueDate,
      'confirmed',
      'Initial signup payment',
      now,
    ]);
    payment = { payment_id: payId, receipt_no: receiptNo, amount, method };
  }

  const memberObj = {
    member_id: memberId,
    member_code: memberCode,
    full_name: fullName,
    phone,
    email,
    plan_id: plan.plan_id,
    plan_name: plan.name,
    plan_price: plan.price,
    start_date: startDate,
    due_date: dueDate,
    whatsapp_consent: consent,
    is_paused: false,
    source,
  };

  let welcomeMessage = { skipped: true, reason: 'No WhatsApp consent' };
  if (consent) {
    const vars = buildTemplateVars(memberObj, plan, settings, { due_date: dueDate });
    const body = renderTemplate(settings.template_welcome, vars);
    welcomeMessage = await sendWhatsAppMessage({
      memberId,
      memberName: fullName,
      toPhone: phone,
      messageType: 'welcome',
      body,
      templateParams: [vars.gym_name, vars.name, vars.plan_name, vars.member_code, vars.due_date, vars.amount],
      dedupeKey: `welcome:${memberId}`,
    });
  }

  return { member: { ...memberObj, ...computeMemberState(memberObj, settings.due_soon_days) }, payment, welcome_message: welcomeMessage };
}

app.post('/api/signup', asyncHandler(async (req, res) => {
  res.status(201).json(await createMemberAndWelcome(req.body, 'signup'));
}));

// ---------- Dashboard ----------
app.get('/api/dashboard', asyncHandler(async (_req, res) => {
  const [settings, rawMembers, plans, payments, visits, messages] = await Promise.all([
    getSettings(),
    getMembers(),
    getPlans(),
    getPayments(),
    getVisits(),
    getMessages(),
  ]);

  const today = toISODate(new Date());
  const monthPrefix = today.slice(0, 7);
  const members = enrichMembers(rawMembers, visits, payments, settings.due_soon_days);

  const counts = { total: members.length, active: 0, due_soon: 0, overdue: 0, expired: 0, inactive: 0, consented: 0 };
  const dueSoon = [];
  const overdue = [];

  for (const m of members) {
    if (counts[m.effective_status] !== undefined) counts[m.effective_status]++;
    if (m.whatsapp_consent) counts.consented++;
    if (m.effective_status === 'due_soon') dueSoon.push(m);
    if (m.effective_status === 'overdue' || m.effective_status === 'expired') overdue.push(m);
  }

  const checkinsToday = visits.filter((v) => v.check_in_date === today && v.outcome === 'allowed').length;
  const blockedToday = visits.filter((v) => v.check_in_date === today && v.outcome === 'blocked').length;
  const confirmedPayments = payments.filter((p) => p.status === 'confirmed');
  const revenueThisMonth = confirmedPayments
    .filter((p) => p.paid_at.slice(0, 7) === monthPrefix)
    .reduce((s, p) => s + p.amount, 0);
  const totalRevenue = confirmedPayments.reduce((s, p) => s + p.amount, 0);

  const outbound = messages.filter((m) => m.direction === 'outbound');
  const messagesSentToday = outbound.filter((m) => m.created_at.slice(0, 10) === today).length;
  const messagesFailed = outbound.filter((m) => m.status === 'failed').length;
  const remindersSent = outbound.filter((m) => ['reminder_due_soon', 'reminder_overdue', 'payment_link'].includes(m.message_type)).length;
  const receiptsSent = outbound.filter((m) => m.message_type === 'payment_receipt').length;

  const paidClaims = messages
    .filter((m) => m.direction === 'inbound' && m.body.toUpperCase().includes('PAID'))
    .slice(-5)
    .reverse();

  // 7-day check-in trend
  const checkinTrend = [];
  for (let i = 6; i >= 0; i--) {
    const d = addDays(today, -i);
    checkinTrend.push({
      date: d,
      allowed: visits.filter((v) => v.check_in_date === d && v.outcome === 'allowed').length,
      blocked: visits.filter((v) => v.check_in_date === d && v.outcome === 'blocked').length,
    });
  }

  // 6-month revenue trend
  const revenueTrend = [];
  const now = new Date();
  for (let i = 5; i >= 0; i--) {
    const dt = new Date(now.getFullYear(), now.getMonth() - i, 1);
    const ym = `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}`;
    revenueTrend.push({
      month: ym,
      label: dt.toLocaleDateString('en-IN', { month: 'short' }),
      amount: confirmedPayments.filter((p) => p.paid_at.slice(0, 7) === ym).reduce((s, p) => s + p.amount, 0),
    });
  }

  res.json({
    gym_name: settings.gym_name,
    currency_symbol: settings.currency_symbol,
    whatsapp_mode: settings.whatsapp_mode,
    cloud_api_configured: settings.cloud_api_configured,
    spreadsheet_url: settings.spreadsheet_url,
    active_plans_count: plans.filter((p) => p.is_active).length,
    counts,
    kpis: {
      active_members: counts.active + counts.due_soon,
      due_soon: counts.due_soon,
      overdue_and_expired: counts.overdue + counts.expired,
      checkins_today: checkinsToday,
      blocked_today: blockedToday,
      revenue_this_month: revenueThisMonth,
      total_revenue: totalRevenue,
      messages_sent_today: messagesSentToday,
      messages_sent_total: outbound.length,
      messages_failed: messagesFailed,
      reminders_sent: remindersSent,
      receipts_sent: receiptsSent,
    },
    alerts: { due_soon: dueSoon, overdue, paid_claims: paidClaims },
    trends: { checkins: checkinTrend, revenue: revenueTrend },
    recent_payments: [...confirmedPayments].sort((a, b) => b.paid_at.localeCompare(a.paid_at)).slice(0, 6),
    scheduler: await getSchedulerStatus(),
  });
}));

// ---------- Settings ----------
app.get('/api/settings', asyncHandler(async (_req, res) => {
  res.json({ settings: await getSettings(), default_templates: DEFAULT_TEMPLATES });
}));

app.put('/api/settings', asyncHandler(async (req, res) => {
  const settings = await saveSettings(req.body || {});
  await restartScheduler();
  res.json({ settings, scheduler: await getSchedulerStatus() });
}));

app.post('/api/whatsapp/test', asyncHandler(async (req, res) => {
  const settings = await getSettings();
  const phone = String(req.body?.phone || settings.gym_phone || '').trim();
  const result = await sendWhatsAppMessage({
    toPhone: phone,
    messageType: 'test',
    body: String(req.body?.body || `Test message from *${settings.gym_name}* Google Sheets Automation ✅`),
    bypassConsent: true,
  });
  res.status(result.ok ? 200 : 400).json(result);
}));

// ---------- Plans ----------
app.get('/api/plans', asyncHandler(async (_req, res) => {
  const [plans, members] = await Promise.all([getPlans(), getMembers()]);
  res.json(
    plans.map((p) => ({ ...p, member_count: members.filter((m) => m.plan_id === p.plan_id).length }))
  );
}));

app.post('/api/plans', asyncHandler(async (req, res) => {
  const plans = await getPlans();
  const name = String(req.body?.name || '').trim();
  const durationDays = Number(req.body?.duration_days);
  const price = Number(req.body?.price);
  if (!name || durationDays < 1 || Number.isNaN(price) || price < 0) {
    return res.status(400).json({ error: 'Valid plan name, duration, and price required' });
  }
  const planId = plans.length ? Math.max(...plans.map((p) => p.plan_id || 0)) + 1 : 1;
  await appendTabRow(TABS.PLANS, [planId, name, durationDays, price, String(req.body?.description || ''), 'YES', new Date().toISOString()]);
  res.status(201).json({ plan_id: planId, name, duration_days: durationDays, price, is_active: true });
}));

app.put('/api/plans/:id', asyncHandler(async (req, res) => {
  const plans = await getPlans();
  const p = plans.find((x) => x.plan_id === Number(req.params.id));
  if (!p) return res.status(404).json({ error: 'Plan not found' });
  const updated = [
    p.plan_id,
    String(req.body?.name ?? p.name).trim(),
    Math.max(1, Number(req.body?.duration_days ?? p.duration_days)),
    Math.max(0, Number(req.body?.price ?? p.price)),
    String(req.body?.description ?? p.description).trim(),
    req.body?.is_active !== undefined ? (req.body.is_active ? 'YES' : 'NO') : p.is_active ? 'YES' : 'NO',
    p.created_at,
  ];
  await updateTabRow(TABS.PLANS, p._row, updated);
  res.json({ plan_id: p.plan_id, updated: true });
}));

app.delete('/api/plans/:id', asyncHandler(async (req, res) => {
  const [plans, members] = await Promise.all([getPlans(), getMembers()]);
  const p = plans.find((x) => x.plan_id === Number(req.params.id));
  if (!p) return res.status(404).json({ error: 'Plan not found' });
  if (members.some((m) => m.plan_id === p.plan_id)) {
    await updateCell(TABS.PLANS, p._row, 5, 'NO');
    return res.json({ deactivated: true, message: 'Plan is in use, so it was archived in Google Sheets.' });
  }
  await deleteTabRow(TABS.PLANS, p._row);
  res.json({ deleted: true });
}));

// ---------- Members ----------
app.get('/api/members', asyncHandler(async (req, res) => {
  const [settings, rawMembers, visits, payments] = await Promise.all([
    getSettings(),
    getMembers(),
    getVisits(),
    getPayments(),
  ]);
  let list = enrichMembers(rawMembers, visits, payments, settings.due_soon_days);
  const q = String(req.query.q || '').trim().toLowerCase();
  const status = String(req.query.status || 'all');
  const consent = String(req.query.consent || 'all');

  if (q) {
    list = list.filter(
      (m) =>
        m.full_name.toLowerCase().includes(q) ||
        m.phone.includes(q) ||
        m.member_code.toLowerCase().includes(q) ||
        m.email.toLowerCase().includes(q)
    );
  }
  if (status !== 'all') {
    list = status === 'overdue_or_expired'
      ? list.filter((m) => m.effective_status === 'overdue' || m.effective_status === 'expired')
      : list.filter((m) => m.effective_status === status);
  }
  if (consent === 'yes') list = list.filter((m) => m.whatsapp_consent);
  if (consent === 'no') list = list.filter((m) => !m.whatsapp_consent);

  res.json(list);
}));

app.get('/api/members/:id', asyncHandler(async (req, res) => {
  const [settings, members, payments, visits, messages] = await Promise.all([
    getSettings(),
    getMembers(),
    getPayments(),
    getVisits(),
    getMessages(),
  ]);
  const raw = members.find((m) => m.member_id === Number(req.params.id));
  if (!raw) return res.status(404).json({ error: 'Member not found' });
  res.json({
    member: enrichMembers([raw], visits, payments, settings.due_soon_days)[0],
    payments: payments.filter((p) => p.member_id === raw.member_id).reverse(),
    visits: visits.filter((v) => v.member_id === raw.member_id).reverse().slice(0, 30),
    messages: messages.filter((m) => m.member_id === raw.member_id),
  });
}));

app.post('/api/members', asyncHandler(async (req, res) => {
  res.status(201).json(await createMemberAndWelcome(req.body, 'admin'));
}));

app.put('/api/members/:id', asyncHandler(async (req, res) => {
  const [settings, members, plans] = await Promise.all([getSettings(), getMembers(), getPlans()]);
  const m = members.find((x) => x.member_id === Number(req.params.id));
  if (!m) return res.status(404).json({ error: 'Member not found' });

  const plan = plans.find((p) => p.plan_id === Number(req.body?.plan_id ?? m.plan_id)) || {
    plan_id: m.plan_id,
    name: m.plan_name,
    price: m.plan_price,
  };
  const now = new Date().toISOString();
  const consent = req.body?.whatsapp_consent !== undefined ? Boolean(req.body.whatsapp_consent) : m.whatsapp_consent;
  const paused = req.body?.is_paused !== undefined ? Boolean(req.body.is_paused) : m.is_paused;

  await updateTabRow(TABS.MEMBERS, m._row, [
    m.member_id,
    m.member_code,
    String(req.body?.full_name ?? m.full_name).trim(),
    `'${normalizePhone(req.body?.phone ?? m.phone, settings.default_country_code || '91')}`,
    String(req.body?.email ?? m.email).trim(),
    plan.plan_id,
    plan.name,
    plan.price,
    String(req.body?.start_date ?? m.start_date).slice(0, 10),
    String(req.body?.due_date ?? m.due_date).slice(0, 10),
    `=IF(J${m._row}="","",J${m._row}-TODAY())`,
    `=IF(O${m._row}="YES","inactive",IF(K${m._row}<-3,"expired",IF(K${m._row}<0,"overdue",IF(K${m._row}<=${settings.due_soon_days},"due_soon","active"))))`,
    consent ? 'YES' : 'NO',
    consent && !m.whatsapp_consent ? now : m.consent_at,
    paused ? 'YES' : 'NO',
    m.source,
    String(req.body?.notes ?? m.notes).trim(),
    m.created_at,
    now,
  ]);
  res.json({ member_id: m.member_id, updated: true });
}));

app.delete('/api/members/:id', asyncHandler(async (req, res) => {
  const members = await getMembers();
  const m = members.find((x) => x.member_id === Number(req.params.id));
  if (!m) return res.status(404).json({ error: 'Member not found' });
  await deleteTabRow(TABS.MEMBERS, m._row);
  res.json({ deleted: true });
}));

// ---------- Check-In Desk ----------
app.post('/api/checkin', asyncHandler(async (req, res) => {
  const [settings, rawMembers, visits, payments] = await Promise.all([
    getSettings(),
    getMembers(),
    getVisits(),
    getPayments(),
  ]);
  const query = String(req.body?.query || '').trim();
  const cleanDigits = normalizePhone(query, settings.default_country_code || '91');
  let raw = null;

  if (req.body?.member_id) {
    raw = rawMembers.find((m) => m.member_id === Number(req.body.member_id));
  } else if (query) {
    raw =
      rawMembers.find((m) => m.member_code.toUpperCase() === query.toUpperCase()) ||
      rawMembers.find((m) => cleanDigits && m.phone === cleanDigits) ||
      rawMembers.find((m) => m.full_name.toLowerCase().includes(query.toLowerCase()));
  }

  if (!raw) return res.status(404).json({ error: 'No matching member found in Google Sheets' });

  const member = enrichMembers([raw], visits, payments, settings.due_soon_days)[0];
  const allowOverride = Boolean(req.body?.allow_override);
  const visitId = nextCode(visits, 'visit_id', 'VST-', 4);
  const now = new Date().toISOString();
  const today = toISODate(new Date());

  if (member.can_check_in || allowOverride) {
    const note = allowOverride
      ? 'Override check-in granted at front desk'
      : member.effective_status === 'due_soon'
        ? `Allowed (due in ${member.days_until_due}d)`
        : 'Active and paid';
    await appendTabRow(TABS.VISITS, [visitId, member.member_id, member.member_code, member.full_name, now, today, 'allowed', note]);
    return res.json({ allowed: true, outcome: 'allowed', visit_id: visitId, member });
  }

  await appendTabRow(TABS.VISITS, [visitId, member.member_id, member.member_code, member.full_name, now, today, 'blocked', member.reason]);
  res.json({
    allowed: false,
    outcome: 'blocked',
    visit_id: visitId,
    message: member.reason,
    member,
    renewal_options: { plan_id: member.plan_id, plan_name: member.plan_name, amount: member.plan_price, payment_link: settings.default_payment_link },
  });
}));

app.get('/api/visits', asyncHandler(async (_req, res) => {
  const visits = await getVisits();
  res.json([...visits].reverse().slice(0, 80));
}));

// ---------- Payments & Receipts ----------
app.get('/api/payments', asyncHandler(async (_req, res) => {
  const payments = await getPayments();
  res.json([...payments].reverse().slice(0, 150));
}));

app.post('/api/payments', asyncHandler(async (req, res) => {
  const [settings, members, plans, payments, visits] = await Promise.all([
    getSettings(),
    getMembers(),
    getPlans(),
    getPayments(),
    getVisits(),
  ]);
  const member = members.find((m) => m.member_id === Number(req.body?.member_id));
  if (!member) return res.status(404).json({ error: 'Member not found' });
  const plan = plans.find((p) => p.plan_id === Number(req.body?.plan_id || member.plan_id));
  if (!plan) return res.status(400).json({ error: 'Invalid plan' });

  const amount = Number(req.body?.amount ?? plan.price);
  const method = String(req.body?.method || 'UPI');
  const reference = String(req.body?.reference || '').trim();
  const extendFrom = String(req.body?.extend_from || 'auto');
  const today = toISODate(new Date());
  const periodStart =
    extendFrom === 'due_date' || (extendFrom === 'auto' && diffDaysFromToday(member.due_date) >= 0)
      ? member.due_date
      : today;
  const periodEnd = addDays(periodStart, plan.duration_days);
  const payId = payments.length ? Math.max(...payments.map((p) => p.payment_id || 0)) + 1 : 1;
  const receiptNo = nextCode(payments, 'receipt_no', `RCP-${new Date().getFullYear()}-`, 4);
  const now = new Date().toISOString();

  await appendTabRow(TABS.PAYMENTS, [
    payId,
    receiptNo,
    member.member_id,
    member.member_code,
    member.full_name,
    plan.plan_id,
    plan.name,
    amount,
    method,
    reference,
    periodStart,
    periodEnd,
    'confirmed',
    String(req.body?.notes || '').trim(),
    now,
  ]);

  // Update member row in Google Sheets (plan, price, due_date, unpause, updated_at)
  await updateCell(TABS.MEMBERS, member._row, 5, plan.plan_id);
  await updateCell(TABS.MEMBERS, member._row, 6, plan.name);
  await updateCell(TABS.MEMBERS, member._row, 7, plan.price);
  await updateCell(TABS.MEMBERS, member._row, 9, periodEnd);
  await updateCell(TABS.MEMBERS, member._row, 14, 'NO');
  await updateCell(TABS.MEMBERS, member._row, 18, now);

  if (req.body?.check_in_now) {
    const visitId = nextCode(visits, 'visit_id', 'VST-', 4);
    await appendTabRow(TABS.VISITS, [visitId, member.member_id, member.member_code, member.full_name, now, today, 'allowed', `Renewed & checked in (${receiptNo})`]);
  }

  let receiptMessage = { skipped: true, reason: 'Receipt sending disabled or no consent' };
  if (req.body?.send_receipt !== false && member.whatsapp_consent) {
    const vars = buildTemplateVars(member, plan, settings, { amount, due_date: periodEnd, receipt_no: receiptNo, payment_method: method });
    receiptMessage = await sendWhatsAppMessage({
      memberId: member.member_id,
      memberName: member.full_name,
      toPhone: member.phone,
      messageType: 'payment_receipt',
      body: renderTemplate(settings.template_payment_receipt, vars),
      templateParams: [vars.first_name, vars.gym_name, vars.receipt_no, vars.plan_name, vars.amount, vars.payment_method, vars.due_date],
      dedupeKey: `receipt:${receiptNo}`,
    });
  }

  res.status(201).json({ payment: { payment_id: payId, receipt_no: receiptNo, amount, period_end: periodEnd }, member: { ...member, due_date: periodEnd }, receipt_message: receiptMessage });
}));

app.get('/api/payments/:id/receipt', asyncHandler(async (req, res) => {
  const [settings, payments] = await Promise.all([getSettings(), getPayments()]);
  const pay = payments.find((p) => p.payment_id === Number(req.params.id));
  if (!pay) return res.status(404).send('Receipt not found');
  const esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  res.send(`<!DOCTYPE html><html lang="en"><head><meta charset="UTF-8"><title>Receipt ${esc(pay.receipt_no)}</title>
<style>body{font-family:system-ui,sans-serif;background:#f1f5f9;padding:32px}.card{max-width:520px;margin:auto;background:#fff;padding:28px;border-radius:14px;box-shadow:0 8px 24px rgba(0,0,0,.08)}table{width:100%;border-collapse:collapse;margin:16px 0}th,td{padding:9px 0;border-bottom:1px solid #e2e8f0;text-align:left}td{text-align:right;font-weight:600}@media print{body{background:#fff;padding:0}.card{box-shadow:none}button{display:none}}</style></head>
<body><div class="card"><h2>${esc(settings.gym_name)}</h2><div style="color:#64748b">${esc(settings.gym_address)} · ${esc(settings.gym_phone)}</div>
<table><tr><th>Receipt No</th><td>${esc(pay.receipt_no)}</td></tr><tr><th>Member</th><td>${esc(pay.member_name)} (${esc(pay.member_code)})</td></tr>
<tr><th>Plan</th><td>${esc(pay.plan_name)}</td></tr><tr><th>Period</th><td>${esc(pay.period_start)} → ${esc(pay.period_end)}</td></tr>
<tr><th>Method</th><td>${esc(pay.method)} ${esc(pay.reference)}</td></tr><tr><th>Amount Paid</th><td>${esc(settings.currency_symbol)}${esc(pay.amount)}</td></tr></table>
<button onclick="window.print()">Print / Save PDF</button></div></body></html>`);
}));

// ---------- WhatsApp Messages ----------
app.get('/api/messages', asyncHandler(async (req, res) => {
  const messages = await getMessages();
  if (req.query.member_id) {
    return res.json(messages.filter((m) => m.member_id === Number(req.query.member_id)));
  }
  res.json([...messages].reverse().slice(0, 200));
}));

app.post('/api/messages/send', asyncHandler(async (req, res) => {
  const [settings, members, plans] = await Promise.all([getSettings(), getMembers(), getPlans()]);
  const member = members.find((m) => m.member_id === Number(req.body?.member_id));
  if (!member) return res.status(404).json({ error: 'Member not found' });
  const plan = plans.find((p) => p.plan_id === member.plan_id) || { name: member.plan_name, price: member.plan_price };
  const type = String(req.body?.type || 'reminder_due_soon');
  const daysLeft = diffDaysFromToday(member.due_date);
  const vars = buildTemplateVars(member, plan, settings, { days_left: Math.max(0, daysLeft), days_overdue: Math.max(0, -daysLeft) });
  const body =
    String(req.body?.body || '').trim() ||
    renderTemplate(settings[`template_${type}`] || settings.template_reminder_due_soon, vars);

  const result = await sendWhatsAppMessage({
    memberId: member.member_id,
    memberName: member.full_name,
    toPhone: member.phone,
    messageType: type,
    body,
    templateParams: [vars.first_name, vars.gym_name, vars.plan_name, vars.amount, vars.due_date, vars.payment_link],
  });
  res.status(result.ok ? 200 : result.skipped ? 409 : 400).json(result);
}));

app.post('/api/messages/simulate-inbound', asyncHandler(async (req, res) => {
  let phone = req.body?.phone;
  if (!phone && req.body?.member_id) {
    const m = (await getMembers()).find((x) => x.member_id === Number(req.body.member_id));
    if (m) phone = m.phone;
  }
  if (!phone || !String(req.body?.text || '').trim()) {
    return res.status(400).json({ error: 'Phone/member and text required' });
  }
  res.status(201).json(await handleInboundWhatsAppMessage({ fromPhone: phone, text: req.body.text, provider: 'simulator' }));
}));

// ---------- Reminders ----------
app.get('/api/reminders/status', asyncHandler(async (_req, res) => res.json(await getSchedulerStatus())));
app.post('/api/reminders/run', asyncHandler(async (req, res) => res.json(await runReminderSweep({ force: Boolean(req.body?.force), trigger: 'manual' }))));

// ---------- Meta Webhook ----------
app.get('/api/webhooks/whatsapp', (req, res) => {
  const expected = process.env.WHATSAPP_WEBHOOK_VERIFY_TOKEN || 'gym-reminder-verify-token';
  if (req.query['hub.mode'] === 'subscribe' && req.query['hub.verify_token'] === expected) {
    return res.status(200).send(req.query['hub.challenge']);
  }
  return res.sendStatus(403);
});

app.post('/api/webhooks/whatsapp', asyncHandler(async (req, res) => {
  for (const entry of req.body?.entry || []) {
    for (const change of entry.changes || []) {
      const value = change.value || {};
      for (const msg of value.messages || []) {
        if (msg.type === 'text' && msg.text?.body) {
          await handleInboundWhatsAppMessage({
            fromPhone: msg.from,
            text: msg.text.body,
            provider: 'cloud_api',
            providerMessageId: msg.id,
          });
        }
      }
    }
  }
  res.sendStatus(200);
}));

// ---------- CSV Exports ----------
app.get('/api/reports/export/members.csv', asyncHandler(async (_req, res) => {
  const members = await getMembers();
  const header = ['Member Code', 'Full Name', 'Phone', 'Email', 'Plan', 'Price', 'Start Date', 'Due Date', 'Status', 'WhatsApp Consent', 'Source'];
  const lines = [
    header.map(csvEscape).join(','),
    ...members.map((m) => [m.member_code, m.full_name, `+${m.phone}`, m.email, m.plan_name, m.plan_price, m.start_date, m.due_date, m.sheet_status, m.whatsapp_consent ? 'YES' : 'NO', m.source].map(csvEscape).join(',')),
  ];
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', 'attachment; filename="gym-members.csv"');
  res.send(lines.join('\n'));
}));

app.get('/api/reports/export/payments.csv', asyncHandler(async (_req, res) => {
  const payments = await getPayments();
  const header = ['Receipt No', 'Member Code', 'Member Name', 'Plan', 'Amount', 'Method', 'Reference', 'Period Start', 'Period End', 'Paid At'];
  const lines = [
    header.map(csvEscape).join(','),
    ...payments.map((p) => [p.receipt_no, p.member_code, p.member_name, p.plan_name, p.amount, p.method, p.reference, p.period_start, p.period_end, p.paid_at].map(csvEscape).join(',')),
  ];
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', 'attachment; filename="gym-payments.csv"');
  res.send(lines.join('\n'));
}));

// Global JSON error handler
app.use((err, _req, res, _next) => {
  console.error('[API Error]', err.message);
  res.status(500).json({ error: err.message || 'Internal server error' });
});

const port = Number(process.env.PORT || 3000);
app.listen(port, () => {
  restartScheduler();
  console.log(`\n💪 GymPulse (Google Sheets Backend) running at http://localhost:${port}`);
  console.log(`   Spreadsheet: https://docs.google.com/spreadsheets/d/${getSpreadsheetId()}/edit`);
  console.log(`   Public Signup: http://localhost:${port}/signup`);
  console.log(`   Staff Login:   http://localhost:${port}/login`);
  const creds = getStaffCredentials();
  if (creds.usingDefault) {
    console.log(`   Default Login: ${creds.username} / gympulse123 (change STAFF_PASSWORD in .env!)`);
  }
  console.log(`   Sheets API Configured: ${isSheetsConfigured() ? 'YES' : 'NO (add credentials to .env)'}\n`);
});
