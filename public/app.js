const state = { tab: 'dashboard', settings: null, plans: [], members: [], activeWaId: null };
const esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const money = (v) => `${state.settings?.currency_symbol || '₹'}${Number(v || 0).toLocaleString('en-IN')}`;
const todayISO = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
const badge = (st) => `<span class="badge badge-${esc(st)}">${esc(st.replace('_', ' '))}</span>`;

function toast(msg, kind = 'ok') {
  const el = document.createElement('div');
  el.className = `toast ${kind === 'error' ? 'error' : ''}`;
  el.textContent = msg;
  document.getElementById('toasts').appendChild(el);
  setTimeout(() => el.remove(), 4000);
}

async function api(url, opts = {}) {
  const res = await fetch(url, { headers: { 'Content-Type': 'application/json' }, ...opts });
  if (res.status === 401) {
    location.replace('/login');
    throw new Error('Session expired. Redirecting to login...');
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
  return data;
}

function switchTab(tab) {
  state.tab = tab;
  document.querySelectorAll('.nav-item').forEach((b) => b.classList.toggle('active', b.dataset.tab === tab));
  document.querySelectorAll('.tab-panel').forEach((p) => p.classList.toggle('active', p.id === `tab-${tab}`));
  document.getElementById('pageTitle').textContent = tab[0].toUpperCase() + tab.slice(1);
  document.getElementById('sidebar').classList.remove('open');
  refresh();
}

async function refresh() {
  try {
    if (state.tab === 'dashboard') await loadDashboard();
    else if (state.tab === 'checkin') await loadVisits();
    else if (state.tab === 'members') await loadMembers();
    else if (state.tab === 'reminders') await loadReminders();
    else if (state.tab === 'payments') await loadPayments();
    else if (state.tab === 'whatsapp') await loadWhatsApp();
    else if (state.tab === 'settings') await loadSettings();
  } catch (err) {
    toast(err.message, 'error');
  }
}

async function loadDashboard() {
  const d = await api('/api/dashboard');
  state.settings = { currency_symbol: d.currency_symbol };
  document.getElementById('sidebarGymName').textContent = d.gym_name;
  document.getElementById('openSheetLink').href = d.spreadsheet_url;
  const ab = document.getElementById('navAlertBadge');
  ab.textContent = d.kpis.overdue_and_expired;
  ab.style.display = d.kpis.overdue_and_expired > 0 ? 'inline-flex' : 'none';

  document.getElementById('kpiGrid').innerHTML = `
    <div class="kpi wa"><div class="kpi-label">Active Members</div><div class="kpi-value">${d.kpis.active_members}</div><div class="kpi-meta">${d.counts.consented}/${d.counts.total} WhatsApp opt-in</div></div>
    <div class="kpi amber"><div class="kpi-label">Due Soon</div><div class="kpi-value">${d.kpis.due_soon}</div><div class="kpi-meta">Scheduled reminders</div></div>
    <div class="kpi rose"><div class="kpi-label">Overdue & Expired</div><div class="kpi-value">${d.kpis.overdue_and_expired}</div><div class="kpi-meta">Need follow-up</div></div>
    <div class="kpi"><div class="kpi-label">Check-Ins Today</div><div class="kpi-value">${d.kpis.checkins_today}</div><div class="kpi-meta">${d.kpis.blocked_today} blocked</div></div>
    <div class="kpi cyan"><div class="kpi-label">Total Revenue</div><div class="kpi-value">${money(d.kpis.total_revenue)}</div><div class="kpi-meta">${money(d.kpis.revenue_this_month)} this month</div></div>
  `;

  document.getElementById('liveFlowchart').innerHTML = `
    <button class="flow-node" data-goto="settings"><div class="flow-node-title">Set up gym, plans & WhatsApp</div><div class="flow-node-stat">${d.active_plans_count} plans · ${d.whatsapp_mode}</div></button>
    <div class="help-text">↓</div>
    <button class="flow-node ok" data-goto="members"><div class="flow-node-title">Members, consent & welcome</div><div class="flow-node-stat">${d.counts.total} saved · ${d.counts.consented} opted in</div></button>
    <div class="help-text">↙ ↓ ↘</div>
    <div class="flow-branches">
      <div class="flow-branch">
        <button class="flow-node" data-goto="checkin"><div class="flow-node-title">Member checks in?</div><div class="flow-node-stat">${d.kpis.checkins_today} ok · ${d.kpis.blocked_today} blocked</div></button>
      </div>
      <div class="flow-branch">
        <button class="flow-node warn" data-goto="reminders"><div class="flow-node-title">Payment due soon?</div><div class="flow-node-stat">${d.kpis.due_soon} due · ${d.kpis.overdue_and_expired} overdue</div></button>
        <button class="flow-node ok" data-goto="payments"><div class="flow-node-title">Confirmed → Receipt</div><div class="flow-node-stat">${d.kpis.receipts_sent} receipts sent</div></button>
      </div>
      <div class="flow-branch">
        <button class="flow-node" data-goto="payments"><div class="flow-node-title">Dashboard & Reports</div><div class="flow-node-stat">${money(d.kpis.total_revenue)}</div></button>
      </div>
    </div>
  `;

  const alerts = [...d.alerts.overdue, ...d.alerts.due_soon].map((m) => `
    <div class="alert-item ${m.effective_status === 'due_soon' ? 'warn' : 'bad'}">
      <div><strong>${esc(m.full_name)}</strong> ${badge(m.effective_status)}<div class="help-text">${esc(m.plan_name)} · Due ${esc(m.due_date)}</div></div>
      <div class="actions-row">
        <button class="btn btn-sm" data-send="${m.member_id}" data-type="${m.effective_status === 'due_soon' ? 'reminder_due_soon' : 'reminder_overdue'}" ${m.whatsapp_consent ? '' : 'disabled'}>Remind</button>
        <button class="btn btn-wa btn-sm" data-pay="${m.member_id}">Paid</button>
      </div>
    </div>`).join('');
  document.getElementById('dashboardAlerts').innerHTML = alerts || '<div class="empty-state">No pending alerts 🎉</div>';

  document.getElementById('dashboardPayments').innerHTML = d.recent_payments.map((p) => `
    <div class="alert-item"><div><strong>${esc(p.member_name)} · ${money(p.amount)}</strong><div class="help-text">${esc(p.receipt_no)} · ${esc(p.method)}</div></div><a class="btn btn-sm" href="/api/payments/${p.payment_id}/receipt" target="_blank">Receipt</a></div>`).join('') || '<div class="empty-state">No payments yet</div>';
}

async function loadVisits() {
  const list = await api('/api/visits');
  document.getElementById('visitsBody').innerHTML = list.map((v) => `<tr><td>${esc(v.checked_in_at.slice(0, 16).replace('T', ' '))}</td><td><strong>${esc(v.member_name)}</strong><div class="help-text">${esc(v.member_code)}</div></td><td>${badge(v.outcome)}</td><td>${esc(v.note)}</td></tr>`).join('') || '<tr><td colspan="4" class="empty-state">No visits</td></tr>';
}

async function loadMembers() {
  const q = document.getElementById('memberSearch').value.trim();
  const status = document.getElementById('memberStatusFilter').value;
  const list = await api(`/api/members?q=${encodeURIComponent(q)}&status=${status}`);
  state.members = list;
  document.getElementById('membersBody').innerHTML = list.map((m) => `
    <tr>
      <td><strong>${esc(m.full_name)}</strong><div class="help-text">${esc(m.member_code)} · +${esc(m.phone)}</div></td>
      <td>${esc(m.plan_name)}</td>
      <td>${esc(m.due_date)} (${m.days_until_due}d)</td>
      <td>${badge(m.effective_status)}</td>
      <td>${m.whatsapp_consent ? '<span class="badge badge-active">YES</span>' : '<span class="badge badge-neutral">NO</span>'}</td>
      <td><div class="actions-row"><button class="btn btn-wa btn-sm" data-pay="${m.member_id}">Pay</button><button class="btn btn-sm" data-wa="${m.member_id}">Chat</button></div></td>
    </tr>`).join('') || '<tr><td colspan="6" class="empty-state">No members found</td></tr>';
}

async function loadReminders() {
  const d = await api('/api/dashboard');
  const card = (m, t) => `<div class="alert-item ${t === 'due' ? 'warn' : 'bad'}"><div><strong>${esc(m.full_name)}</strong><div class="help-text">${esc(m.due_date)} · ${m.whatsapp_consent ? 'Opted in' : 'No consent'}</div></div><div class="actions-row"><button class="btn btn-sm" data-send="${m.member_id}" data-type="${t === 'due' ? 'reminder_due_soon' : 'reminder_overdue'}" ${m.whatsapp_consent ? '' : 'disabled'}>Send</button><button class="btn btn-wa btn-sm" data-pay="${m.member_id}">Paid</button></div></div>`;
  document.getElementById('remDueList').innerHTML = d.alerts.due_soon.map((m) => card(m, 'due')).join('') || '<div class="empty-state">None due soon</div>';
  document.getElementById('remOverdueList').innerHTML = d.alerts.overdue.map((m) => card(m, 'overdue')).join('') || '<div class="empty-state">None overdue</div>';
}

async function loadPayments() {
  const list = await api('/api/payments');
  document.getElementById('paymentsBody').innerHTML = list.map((p) => `<tr><td><strong>${esc(p.receipt_no)}</strong></td><td>${esc(p.member_name)}</td><td>${esc(p.plan_name)}</td><td>${money(p.amount)}</td><td>${esc(p.method)}</td><td class="help-text">${esc(p.period_start)} → ${esc(p.period_end)}</td><td><a class="btn btn-sm" href="/api/payments/${p.payment_id}/receipt" target="_blank">Receipt ↗</a></td></tr>`).join('');
}

async function loadWhatsApp() {
  const members = await api('/api/members');
  state.members = members;
  if (!state.activeWaId && members[0]) state.activeWaId = members[0].member_id;
  document.getElementById('waThreads').innerHTML = members.map((m) => `<button class="wa-thread ${m.member_id === state.activeWaId ? 'active' : ''}" data-select-wa="${m.member_id}"><strong>${esc(m.full_name)}</strong><div class="help-text">+${esc(m.phone)} · ${m.whatsapp_consent ? 'Consent ON' : 'OFF'}</div></button>`).join('');
  if (state.activeWaId) {
    const m = members.find((x) => x.member_id === state.activeWaId);
    document.getElementById('waHeader').textContent = m ? `${m.full_name} (+${m.phone})` : 'Chat';
    const msgs = await api(`/api/messages?member_id=${state.activeWaId}`);
    document.getElementById('waFeed').innerHTML = msgs.map((x) => `<div class="wa-bubble ${x.direction}"><div style="font-size:10px;opacity:.6">${esc(x.message_type)} · ${esc(x.status)}</div>${esc(x.body)}</div>`).join('') || '<div class="empty-state">No messages yet</div>';
  }
}

async function loadSettings() {
  const [{ settings }, plans] = await Promise.all([api('/api/settings'), api('/api/plans')]);
  state.settings = settings;
  state.plans = plans;
  document.getElementById('plansGrid').innerHTML = plans.map((p) => `<div class="kpi"><div class="kpi-label">${esc(p.name)}</div><div class="kpi-value">${money(p.price)}</div><div class="kpi-meta">${p.duration_days} days · ${p.member_count} enrolled</div></div>`).join('');
  ['gym_name', 'gym_phone', 'default_payment_link', 'whatsapp_mode', 'reminder_cron_time', 'template_welcome', 'template_reminder_due_soon', 'template_reminder_overdue', 'template_payment_receipt'].forEach((k) => {
    const el = document.getElementById(`s_${k}`);
    if (el) el.value = settings[k] ?? '';
  });
}

async function openMemberDialog() {
  state.plans = await api('/api/plans');
  document.getElementById('m_plan').innerHTML = state.plans.filter((p) => p.is_active).map((p) => `<option value="${p.plan_id}">${esc(p.name)} (${p.duration_days}d)</option>`).join('');
  document.getElementById('m_start').value = todayISO();
  document.getElementById('memberDialog').showModal();
}

async function openPayDialog(memberId = null, checkIn = false) {
  const [members, plans] = await Promise.all([api('/api/members'), api('/api/plans')]);
  state.members = members;
  state.plans = plans;
  document.getElementById('p_member').innerHTML = members.map((m) => `<option value="${m.member_id}" ${Number(memberId) === m.member_id ? 'selected' : ''}>${esc(m.full_name)} (${esc(m.member_code)})</option>`).join('');
  document.getElementById('p_plan').innerHTML = plans.filter((p) => p.is_active).map((p) => `<option value="${p.plan_id}" data-price="${p.price}">${esc(p.name)} — ${p.price}</option>`).join('');
  const mem = members.find((m) => m.member_id === Number(document.getElementById('p_member').value));
  if (mem) document.getElementById('p_plan').value = mem.plan_id;
  document.getElementById('p_amount').value = document.getElementById('p_plan').selectedOptions[0]?.dataset.price || '';
  document.getElementById('p_checkin').checked = checkIn;
  document.getElementById('payDialog').showModal();
}

// Events
document.querySelectorAll('.nav-item').forEach((b) => b.addEventListener('click', () => switchTab(b.dataset.tab)));
document.getElementById('mobileMenuBtn').addEventListener('click', () => document.getElementById('sidebar').classList.toggle('open'));
document.getElementById('topAddMemberBtn').addEventListener('click', openMemberDialog);
document.getElementById('membersAddBtn').addEventListener('click', openMemberDialog);
document.getElementById('payAddBtn').addEventListener('click', () => openPayDialog());
document.getElementById('dashRefreshBtn').addEventListener('click', refresh);
document.getElementById('memberSearch').addEventListener('input', loadMembers);
document.getElementById('memberStatusFilter').addEventListener('change', loadMembers);

const runSweep = async (force = false) => {
  try {
    const r = await api('/api/reminders/run', { method: 'POST', body: JSON.stringify({ force }) });
    toast(`Sweep done: ${r.due_soon_sent} due-soon, ${r.overdue_sent} overdue sent`);
    refresh();
  } catch (err) { toast(err.message, 'error'); }
};
document.getElementById('topRunRemindersBtn').addEventListener('click', () => runSweep(false));
document.getElementById('remRunBtn').addEventListener('click', () => runSweep(false));
document.getElementById('remForceBtn').addEventListener('click', () => runSweep(true));

document.getElementById('checkinForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  try {
    const r = await api('/api/checkin', { method: 'POST', body: JSON.stringify({ query: document.getElementById('checkinQuery').value.trim() }) });
    document.getElementById('checkinResult').innerHTML = r.allowed
      ? `<div class="checkin-result allowed"><div><strong>✅ Allowed: ${esc(r.member.full_name)}</strong> (${esc(r.member.member_code)})</div><button class="btn btn-wa btn-sm" data-pay="${r.member.member_id}">Renew Early</button></div>`
      : `<div class="checkin-result blocked"><div><strong>⛔ Blocked: ${esc(r.member.full_name)}</strong> — ${esc(r.message)}</div><div class="actions-row"><button class="btn btn-wa btn-sm" data-pay="${r.member.member_id}" data-ci="1">Pay & Check In</button><button class="btn btn-amber btn-sm" data-send="${r.member.member_id}" data-type="payment_link">Send Pay Link</button></div></div>`;
    loadVisits();
  } catch (err) { toast(err.message, 'error'); }
});

document.getElementById('memberForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  try {
    const r = await api('/api/members', {
      method: 'POST',
      body: JSON.stringify({
        full_name: document.getElementById('m_name').value.trim(),
        phone: document.getElementById('m_phone').value.trim(),
        email: document.getElementById('m_email').value.trim(),
        plan_id: Number(document.getElementById('m_plan').value),
        start_date: document.getElementById('m_start').value,
        whatsapp_consent: document.getElementById('m_consent').checked,
        record_initial_payment: document.getElementById('m_pay_now').checked,
      }),
    });
    document.getElementById('memberDialog').close();
    toast(`Saved ${r.member.member_code} to Google Sheets!`);
    refresh();
  } catch (err) { toast(err.message, 'error'); }
});

document.getElementById('payForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  try {
    const r = await api('/api/payments', {
      method: 'POST',
      body: JSON.stringify({
        member_id: Number(document.getElementById('p_member').value),
        plan_id: Number(document.getElementById('p_plan').value),
        amount: Number(document.getElementById('p_amount').value),
        method: document.getElementById('p_method').value,
        reference: document.getElementById('p_ref').value.trim(),
        send_receipt: document.getElementById('p_receipt').checked,
        check_in_now: document.getElementById('p_checkin').checked,
      }),
    });
    document.getElementById('payDialog').close();
    toast(`Payment ${r.payment.receipt_no} saved & receipt sent!`);
    refresh();
  } catch (err) { toast(err.message, 'error'); }
});

document.getElementById('settingsForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const payload = {};
  ['gym_name', 'gym_phone', 'default_payment_link', 'whatsapp_mode', 'reminder_cron_time', 'template_welcome', 'template_reminder_due_soon', 'template_reminder_overdue', 'template_payment_receipt'].forEach((k) => {
    payload[k] = document.getElementById(`s_${k}`).value;
  });
  try {
    await api('/api/settings', { method: 'PUT', body: JSON.stringify(payload) });
    toast('Settings saved to Google Sheets!');
  } catch (err) { toast(err.message, 'error'); }
});

document.getElementById('waSendBtn').addEventListener('click', async () => {
  if (!state.activeWaId) return;
  try {
    const r = await api('/api/messages/send', { method: 'POST', body: JSON.stringify({ member_id: state.activeWaId, type: document.getElementById('waType').value }) });
    toast(`Sent (${r.status})`);
    loadWhatsApp();
  } catch (err) { toast(err.message, 'error'); }
});

document.body.addEventListener('click', async (e) => {
  const closeId = e.target.closest('[data-close]')?.dataset.close;
  if (closeId) return document.getElementById(closeId)?.close();
  const goto = e.target.closest('[data-goto]')?.dataset.goto;
  if (goto) return switchTab(goto);
  const pay = e.target.closest('[data-pay]');
  if (pay) return openPayDialog(pay.dataset.pay, pay.dataset.ci === '1');
  const send = e.target.closest('[data-send]');
  if (send) {
    try {
      const r = await api('/api/messages/send', { method: 'POST', body: JSON.stringify({ member_id: Number(send.dataset.send), type: send.dataset.type }) });
      toast(`WhatsApp ${r.status}`);
    } catch (err) { toast(err.message, 'error'); }
    return;
  }
  const wa = e.target.closest('[data-wa]');
  if (wa) { state.activeWaId = Number(wa.dataset.wa); return switchTab('whatsapp'); }
  const sel = e.target.closest('[data-select-wa]');
  if (sel) { state.activeWaId = Number(sel.dataset.selectWa); return loadWhatsApp(); }
  const sim = e.target.closest('[data-sim]');
  if (sim && state.activeWaId) {
    const r = await api('/api/messages/simulate-inbound', { method: 'POST', body: JSON.stringify({ member_id: state.activeWaId, text: sim.dataset.sim }) });
    toast(`Simulated "${sim.dataset.sim}" (${r.auto_action || 'logged'})`);
    loadWhatsApp();
  }
});

document.getElementById('logoutBtn')?.addEventListener('click', async () => {
  await fetch('/api/auth/logout', { method: 'POST' });
  location.replace('/login');
});

(async function init() {
  try {
    const authRes = await fetch('/api/auth/me').then((r) => r.json());
    if (!authRes.authenticated) {
      location.replace('/login');
      return;
    }
    const userBadge = document.getElementById('staffUserBadge');
    if (userBadge) userBadge.textContent = `Signed in as ${authRes.user}`;
    const h = await api('/api/health');
    if (!h.sheets_configured) {
      const b = document.getElementById('setupBanner');
      b.style.display = 'block';
      b.innerHTML = `<strong>Google Sheets credentials not set yet:</strong> Copy <code>.env.example</code> to <code>.env</code>, add <code>GOOGLE_SERVICE_ACCOUNT_EMAIL</code> and <code>GOOGLE_PRIVATE_KEY</code>, share your sheet as Editor with that email, and restart.`;
    } else {
      await loadDashboard();
    }
  } catch (err) { toast(err.message, 'error'); }
})();
