// Shared date, phone, template, currency, and member-state helpers

export function toISODate(date = new Date()) {
  const d = date instanceof Date ? date : new Date(date);
  const year = d.getFullYear();
  const month = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

export function addDays(isoDate, days) {
  const [y, m, d] = String(isoDate).slice(0, 10).split('-').map(Number);
  const dt = new Date(y, m - 1, d);
  dt.setDate(dt.getDate() + Number(days));
  return toISODate(dt);
}

export function diffDaysFromToday(isoDate) {
  if (!isoDate) return 0;
  const todayStr = toISODate(new Date());
  const [ty, tm, td] = todayStr.split('-').map(Number);
  const [dy, dm, dd] = String(isoDate).slice(0, 10).split('-').map(Number);
  return Math.round((Date.UTC(dy, dm - 1, dd) - Date.UTC(ty, tm - 1, td)) / 86400000);
}

export function formatDisplayDate(isoDate) {
  if (!isoDate) return '-';
  const [y, m, d] = String(isoDate).slice(0, 10).split('-').map(Number);
  return new Date(y, m - 1, d).toLocaleDateString('en-IN', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
  });
}

export function normalizePhone(rawPhone, defaultCountryCode = '91') {
  const digits = String(rawPhone || '').replace(/\D/g, '');
  if (!digits) return '';
  if (String(rawPhone).trim().startsWith('+')) return digits;
  if (digits.length === 10 && defaultCountryCode) return `${defaultCountryCode}${digits}`;
  if (digits.startsWith('0') && digits.length === 11 && defaultCountryCode) {
    return `${defaultCountryCode}${digits.slice(1)}`;
  }
  return digits;
}

export function formatMoney(amount, symbol = '₹') {
  const num = Number(amount || 0);
  const formatted = num.toLocaleString('en-IN', {
    minimumFractionDigits: num % 1 === 0 ? 0 : 2,
    maximumFractionDigits: 2,
  });
  return `${symbol}${formatted}`;
}

export function renderTemplate(template, vars = {}) {
  return String(template || '').replace(/\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g, (_, key) => {
    const val = vars[key];
    return val !== undefined && val !== null && val !== '' ? String(val) : '';
  });
}

export function computeMemberState(member, dueSoonDays = 5) {
  const paused = member.is_paused === true || String(member.is_paused).toUpperCase() === 'YES';
  if (paused) {
    return {
      effective_status: 'inactive',
      days_until_due: diffDaysFromToday(member.due_date),
      can_check_in: false,
      reason: 'Membership is inactive/paused',
    };
  }
  const daysUntilDue = diffDaysFromToday(member.due_date);
  if (daysUntilDue < -3) {
    return {
      effective_status: 'expired',
      days_until_due: daysUntilDue,
      can_check_in: false,
      reason: `Membership expired ${Math.abs(daysUntilDue)} day(s) ago`,
    };
  }
  if (daysUntilDue < 0) {
    return {
      effective_status: 'overdue',
      days_until_due: daysUntilDue,
      can_check_in: false,
      reason: `Payment overdue by ${Math.abs(daysUntilDue)} day(s)`,
    };
  }
  if (daysUntilDue <= Number(dueSoonDays)) {
    return {
      effective_status: 'due_soon',
      days_until_due: daysUntilDue,
      can_check_in: true,
      reason: daysUntilDue === 0 ? 'Payment due today' : `Payment due in ${daysUntilDue} day(s)`,
    };
  }
  return {
    effective_status: 'active',
    days_until_due: daysUntilDue,
    can_check_in: true,
    reason: 'Active and paid',
  };
}

export function buildTemplateVars(member, plan, settings, extra = {}) {
  const symbol = settings.currency_symbol || '₹';
  const amount = extra.amount !== undefined ? extra.amount : plan?.price ?? member.plan_price ?? 0;
  const dueDate = extra.due_date || member.due_date;
  return {
    name: member.full_name,
    first_name: String(member.full_name || '').trim().split(/\s+/)[0] || 'Member',
    member_code: member.member_code,
    gym_name: settings.gym_name || 'IronPulse Fitness',
    gym_phone: settings.gym_phone || '',
    plan_name: plan?.name || member.plan_name || 'Membership',
    amount: formatMoney(amount, symbol),
    due_date: formatDisplayDate(dueDate),
    payment_link: extra.payment_link || settings.default_payment_link || 'Pay at front desk',
    receipt_no: extra.receipt_no || '',
    payment_method: extra.payment_method || '',
    days_left: extra.days_left !== undefined ? String(extra.days_left) : '',
    days_overdue: extra.days_overdue !== undefined ? String(extra.days_overdue) : '',
  };
}

export function csvEscape(value) {
  const str = String(value ?? '');
  if (/[",\n\r]/.test(str)) return `"${str.replace(/"/g, '""')}"`;
  return str;
}

export function isYes(val) {
  return val === true || val === 1 || String(val || '').trim().toUpperCase() === 'YES' || String(val).toLowerCase() === 'true';
}
