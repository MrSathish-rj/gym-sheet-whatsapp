import cron from 'node-cron';
import { getMembers, getMessages, getPlans, getSettings, isSheetsConfigured } from './sheets.js';
import { sendWhatsAppMessage } from './whatsapp.js';
import { buildTemplateVars, diffDaysFromToday, renderTemplate, toISODate } from './utils.js';

let activeCronTask = null;
let lastSweepSummary = null;

export async function getSchedulerStatus() {
  if (!isSheetsConfigured()) {
    return { enabled: false, cron_time: '09:00', last_sweep: lastSweepSummary, configured: false };
  }
  const settings = await getSettings();
  return {
    enabled: Boolean(settings.auto_scheduler_enabled),
    cron_time: settings.reminder_cron_time || '09:00',
    last_sweep: lastSweepSummary,
    configured: true,
  };
}

export async function runReminderSweep({ force = false, trigger = 'manual' } = {}) {
  const [settings, members, plans, messages] = await Promise.all([
    getSettings(),
    getMembers(),
    getPlans(),
    getMessages(),
  ]);
  const planById = new Map(plans.map((p) => [p.plan_id, p]));
  const today = toISODate(new Date());
  const dueSchedule = String(settings.reminder_days_before || '5,3,1,0')
    .split(',')
    .map((s) => parseInt(s.trim(), 10))
    .filter((n) => !Number.isNaN(n) && n >= 0);
  const overdueInterval = Math.max(1, Number(settings.overdue_followup_days || 2));

  const results = {
    trigger,
    ran_at: new Date().toISOString(),
    evaluated: 0,
    due_soon_sent: 0,
    overdue_sent: 0,
    skipped_no_consent: 0,
    skipped_duplicate: 0,
    failed: 0,
    details: [],
  };

  for (const m of members) {
    if (m.is_paused) continue;
    results.evaluated++;
    const daysLeft = diffDaysFromToday(m.due_date);
    const plan = planById.get(m.plan_id) || { name: m.plan_name, price: m.plan_price };

    const isDueSoon = daysLeft >= 0 && (dueSchedule.includes(daysLeft) || (force && daysLeft <= Number(settings.due_soon_days || 5)));
    const isOverdue = daysLeft < 0;
    if (!isDueSoon && !isOverdue) continue;

    if (!m.whatsapp_consent) {
      results.skipped_no_consent++;
      results.details.push({ member_id: m.member_id, name: m.full_name, outcome: 'skipped', reason: 'No WhatsApp consent' });
      continue;
    }

    if (daysLeft >= 0) {
      const dedupeKey = force ? `due_force:${m.member_id}:${today}` : `due_soon:${m.member_id}:${m.due_date}:${daysLeft}`;
      const vars = buildTemplateVars(m, plan, settings, { days_left: daysLeft });
      const body = renderTemplate(settings.template_reminder_due_soon, vars);
      const res = await sendWhatsAppMessage({
        memberId: m.member_id,
        memberName: m.full_name,
        toPhone: m.phone,
        messageType: 'reminder_due_soon',
        body,
        templateParams: [vars.first_name, vars.gym_name, vars.plan_name, vars.amount, vars.due_date, vars.payment_link],
        dedupeKey,
      });
      if (res.skipped) results.skipped_duplicate++;
      else if (res.ok) results.due_soon_sent++;
      else results.failed++;
    } else {
      const daysOverdue = Math.abs(daysLeft);
      if (!force) {
        const last = messages
          .filter((x) => x.member_id === m.member_id && x.message_type === 'reminder_overdue' && x.status !== 'failed')
          .sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)))[0];
        if (last && (Date.now() - new Date(last.created_at).getTime()) / 3600000 < overdueInterval * 24 - 1) {
          results.skipped_duplicate++;
          continue;
        }
      }
      const dedupeKey = force ? `overdue_force:${m.member_id}:${Date.now()}` : `overdue:${m.member_id}:${today}`;
      const vars = buildTemplateVars(m, plan, settings, { days_overdue: daysOverdue });
      const body = renderTemplate(settings.template_reminder_overdue, vars);
      const res = await sendWhatsAppMessage({
        memberId: m.member_id,
        memberName: m.full_name,
        toPhone: m.phone,
        messageType: 'reminder_overdue',
        body,
        templateParams: [vars.first_name, vars.gym_name, String(daysOverdue), vars.plan_name, vars.amount, vars.payment_link],
        dedupeKey,
      });
      if (res.skipped) results.skipped_duplicate++;
      else if (res.ok) results.overdue_sent++;
      else results.failed++;
    }
  }

  lastSweepSummary = results;
  return results;
}

export async function restartScheduler() {
  if (activeCronTask) {
    activeCronTask.stop();
    activeCronTask = null;
  }
  if (!isSheetsConfigured()) return;
  try {
    const settings = await getSettings();
    if (!settings.auto_scheduler_enabled) return;
    const match = String(settings.reminder_cron_time || '09:00').match(/^(\d{1,2}):(\d{2})$/);
    const hour = match ? Math.min(23, Math.max(0, Number(match[1]))) : 9;
    const minute = match ? Math.min(59, Math.max(0, Number(match[2]))) : 0;
    activeCronTask = cron.schedule(`${minute} ${hour} * * *`, () => {
      runReminderSweep({ force: false, trigger: 'cron' }).catch((e) => console.error('[Scheduler]', e));
    });
  } catch (err) {
    console.warn('[Scheduler] Could not start cron yet:', err.message);
  }
}
