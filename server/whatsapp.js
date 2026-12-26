import crypto from 'node:crypto';
import {
  TABS,
  appendTabRow,
  getMembers,
  getMessages,
  getSettings,
  nextCode,
  updateCell,
} from './sheets.js';
import { normalizePhone } from './utils.js';

const TEMPLATE_ENV_MAP = {
  welcome: 'WHATSAPP_TEMPLATE_WELCOME',
  reminder_due_soon: 'WHATSAPP_TEMPLATE_DUE_SOON',
  reminder_overdue: 'WHATSAPP_TEMPLATE_OVERDUE',
  payment_link: 'WHATSAPP_TEMPLATE_PAYMENT_LINK',
  payment_receipt: 'WHATSAPP_TEMPLATE_RECEIPT',
};

export async function sendWhatsAppMessage({
  memberId = null,
  memberName = '',
  toPhone,
  messageType = 'custom',
  body,
  templateParams = [],
  dedupeKey = '',
  bypassConsent = false,
}) {
  const settings = await getSettings();
  const normalizedPhone = normalizePhone(toPhone, settings.default_country_code || '91');
  if (!normalizedPhone) return { ok: false, skipped: true, reason: 'Invalid phone number' };

  const messages = await getMessages();
  if (dedupeKey) {
    const dup = messages.find((m) => m.dedupe_key === dedupeKey && m.status !== 'failed');
    if (dup) return { ok: true, skipped: true, reason: 'Duplicate reminder skipped', existingId: dup.msg_id };
  }

  if (memberId && !bypassConsent) {
    const members = await getMembers();
    const member = members.find((m) => m.member_id === Number(memberId));
    if (member && !member.whatsapp_consent) {
      return { ok: false, skipped: true, reason: 'Member has not opted in to WhatsApp messages' };
    }
    if (!memberName && member) memberName = member.full_name;
  }

  const mode = String(settings.whatsapp_mode || process.env.WHATSAPP_MODE || 'simulator').toLowerCase();
  let status = 'delivered';
  let provider = 'simulator';
  let providerMessageId = `sim_${crypto.randomUUID().slice(0, 12)}`;
  let errorMessage = '';

  if (mode === 'cloud_api') {
    provider = 'cloud_api';
    const phoneId = process.env.WHATSAPP_PHONE_NUMBER_ID;
    const token = process.env.WHATSAPP_ACCESS_TOKEN;
    const ver = process.env.WHATSAPP_GRAPH_VERSION || 'v22.0';
    if (!phoneId || !token) {
      status = 'failed';
      errorMessage = 'Missing WHATSAPP_PHONE_NUMBER_ID or WHATSAPP_ACCESS_TOKEN in .env';
    } else {
      const useTemplates = process.env.WHATSAPP_USE_TEMPLATES === 'true' && Boolean(TEMPLATE_ENV_MAP[messageType]);
      const payload = { messaging_product: 'whatsapp', recipient_type: 'individual', to: normalizedPhone };
      if (useTemplates) {
        payload.type = 'template';
        payload.template = {
          name: process.env[TEMPLATE_ENV_MAP[messageType]] || `gym_${messageType}`,
          language: { code: process.env.WHATSAPP_TEMPLATE_LANG || 'en_US' },
        };
        if (templateParams.length) {
          payload.template.components = [
            { type: 'body', parameters: templateParams.map((p) => ({ type: 'text', text: String(p) })) },
          ];
        }
      } else {
        payload.type = 'text';
        payload.text = { preview_url: true, body: String(body || '') };
      }

      try {
        const res = await fetch(`https://graph.facebook.com/${ver}/${phoneId}/messages`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
        });
        const json = await res.json().catch(() => ({}));
        if (res.ok) {
          status = 'sent';
          providerMessageId = json?.messages?.[0]?.id || providerMessageId;
        } else {
          status = 'failed';
          errorMessage = json?.error?.message || `Graph API HTTP ${res.status}`;
        }
      } catch (err) {
        status = 'failed';
        errorMessage = err.message;
      }
    }
  }

  const msgId = nextCode(messages, 'msg_id', 'MSG-', 4);
  await appendTabRow(TABS.MESSAGES, [
    msgId,
    memberId || '',
    memberName,
    `'${normalizedPhone}`,
    'outbound',
    messageType,
    String(body || ''),
    provider,
    providerMessageId,
    status,
    errorMessage,
    dedupeKey,
    new Date().toISOString(),
  ]);

  return { ok: status !== 'failed', skipped: false, msg_id: msgId, provider, status, error_message: errorMessage };
}

export async function handleInboundWhatsAppMessage({ fromPhone, text, provider = 'simulator', providerMessageId = '' }) {
  const settings = await getSettings();
  const normalizedPhone = normalizePhone(fromPhone, settings.default_country_code || '91');
  const cleanText = String(text || '').trim();
  const now = new Date().toISOString();

  const [members, messages] = await Promise.all([getMembers(), getMessages()]);
  const member = members.find((m) => m.phone === normalizedPhone);
  const msgId = nextCode(messages, 'msg_id', 'MSG-', 4);

  await appendTabRow(TABS.MESSAGES, [
    msgId,
    member ? member.member_id : '',
    member ? member.full_name : '',
    `'${normalizedPhone}`,
    'inbound',
    'reply',
    cleanText,
    provider,
    providerMessageId || `in_${crypto.randomUUID().slice(0, 10)}`,
    'received',
    '',
    '',
    now,
  ]);

  let autoAction = null;
  const kw = cleanText.toUpperCase();
  if (member) {
    // Members tab col M (index 12) = whatsapp_consent, col N (13) = consent_at, col S (18) = updated_at
    if (['STOP', 'UNSUBSCRIBE', 'OPTOUT', 'OPT OUT'].includes(kw)) {
      await updateCell(TABS.MEMBERS, member._row, 12, 'NO');
      await updateCell(TABS.MEMBERS, member._row, 18, now);
      autoAction = 'opt_out';
    } else if (['START', 'YES', 'OPTIN', 'OPT IN', 'SUBSCRIBE'].includes(kw)) {
      await updateCell(TABS.MEMBERS, member._row, 12, 'YES');
      await updateCell(TABS.MEMBERS, member._row, 13, now);
      await updateCell(TABS.MEMBERS, member._row, 18, now);
      autoAction = 'opt_in';
    } else if (kw.includes('PAID')) {
      autoAction = 'payment_claim_flagged';
    }
  }

  return { msg_id: msgId, member_id: member?.member_id || null, member_name: member?.full_name || null, auto_action: autoAction };
}
