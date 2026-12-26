// Generates raw_structure.json (tabs, headers, formatting, widths, freeze, data validation)
// and batch_data.json (live formulas + seeded realistic gym data) for GymPulse Google Sheet.
import fs from 'node:fs';
import path from 'node:path';

const outDir = path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'));

function addDays(base, days) {
  const d = new Date(base);
  d.setDate(d.getDate() + days);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

const today = new Date();
const todayISO = addDays(today, 0);
const nowISO = today.toISOString();
const year = today.getFullYear();

// Fixed clean sheet IDs (0 is default Sheet1, renamed to Dashboard)
const IDS = {
  Dashboard: 0,
  Settings: 101,
  Plans: 102,
  Members: 103,
  Payments: 104,
  Visits: 105,
  WhatsApp_Messages: 106,
};

const hex = (h) => {
  const s = h.replace('#', '');
  return {
    red: parseInt(s.slice(0, 2), 16) / 255,
    green: parseInt(s.slice(2, 4), 16) / 255,
    blue: parseInt(s.slice(4, 6), 16) / 255,
  };
};

const navy = hex('#0F3057');
const darkHeader = hex('#0B192C');
const greenBg = hex('#DCFCE7');
const greenFg = hex('#166534');
const amberBg = hex('#FEF3C7');
const amberFg = hex('#92400E');
const roseBg = hex('#FFE4E6');
const roseFg = hex('#9F1239');
const white = hex('#FFFFFF');
const lightSlate = hex('#F8FAFC');

function headerFormatReq(sheetId, numCols) {
  return [
    {
      repeatCell: {
        range: { sheetId, startRowIndex: 0, endRowIndex: 1, startColumnIndex: 0, endColumnIndex: numCols },
        cell: {
          userEnteredFormat: {
            backgroundColor: navy,
            textFormat: { bold: true, foregroundColor: white, fontSize: 10 },
            horizontalAlignment: 'CENTER',
            verticalAlignment: 'MIDDLE',
            wrapStrategy: 'WRAP',
          },
        },
        fields: 'userEnteredFormat(backgroundColor,textFormat,horizontalAlignment,verticalAlignment,wrapStrategy)',
      },
    },
    {
      updateSheetProperties: {
        properties: { sheetId, gridProperties: { frozenRowCount: 1 } },
        fields: 'gridProperties.frozenRowCount',
      },
    },
    {
      updateDimensionProperties: {
        range: { sheetId, dimension: 'ROWS', startIndex: 0, endIndex: 1 },
        properties: { pixelSize: 36 },
        fields: 'pixelSize',
      },
    },
  ];
}

function statusCondFormat(sheetId, colIndex, text, bg, fg) {
  return {
    addConditionalFormatRule: {
      index: 0,
      rule: {
        ranges: [{ sheetId, startRowIndex: 1, endRowIndex: 1000, startColumnIndex: colIndex, endColumnIndex: colIndex + 1 }],
        booleanRule: {
          condition: { type: 'TEXT_EQ', values: [{ userEnteredValue: text }] },
          format: { backgroundColor: bg, textFormat: { bold: true, foregroundColor: fg } },
        },
      },
    },
  };
}

const structureRequests = [
  // Rename default sheet 0 -> Dashboard
  {
    updateSheetProperties: {
      properties: { sheetId: IDS.Dashboard, title: 'Dashboard', tabColorStyle: { rgbColor: hex('#16A34A') } },
      fields: 'title,tabColorStyle',
    },
  },
  // Add remaining 6 tabs
  ...Object.entries(IDS)
    .filter(([k]) => k !== 'Dashboard')
    .map(([title, sheetId], i) => ({
      addSheet: {
        properties: {
          sheetId,
          title,
          index: i + 1,
          gridProperties: { rowCount: title === 'WhatsApp_Messages' || title === 'Visits' ? 1000 : 500, columnCount: 22 },
          tabColorStyle: {
            rgbColor: hex(['#3B82F6', '#6366F1', '#0EA5E9', '#22C55E', '#F59E0B', '#10B981'][i]),
          },
        },
      },
    })),

  // Header styling + freeze rows
  ...headerFormatReq(IDS.Settings, 3),
  ...headerFormatReq(IDS.Plans, 7),
  ...headerFormatReq(IDS.Members, 19),
  ...headerFormatReq(IDS.Payments, 15),
  ...headerFormatReq(IDS.Visits, 8),
  ...headerFormatReq(IDS.WhatsApp_Messages, 13),

  // Dashboard hero styling
  {
    mergeCells: {
      range: { sheetId: IDS.Dashboard, startRowIndex: 0, endRowIndex: 1, startColumnIndex: 0, endColumnIndex: 4 },
      mergeType: 'MERGE_ALL',
    },
  },
  {
    repeatCell: {
      range: { sheetId: IDS.Dashboard, startRowIndex: 0, endRowIndex: 1, startColumnIndex: 0, endColumnIndex: 4 },
      cell: {
        userEnteredFormat: {
          backgroundColor: darkHeader,
          textFormat: { bold: true, foregroundColor: white, fontSize: 15 },
          horizontalAlignment: 'LEFT',
          verticalAlignment: 'MIDDLE',
        },
      },
      fields: 'userEnteredFormat(backgroundColor,textFormat,horizontalAlignment,verticalAlignment)',
    },
  },
  {
    updateDimensionProperties: {
      range: { sheetId: IDS.Dashboard, dimension: 'ROWS', startIndex: 0, endIndex: 1 },
      properties: { pixelSize: 46 },
      fields: 'pixelSize',
    },
  },
  {
    repeatCell: {
      range: { sheetId: IDS.Dashboard, startRowIndex: 2, endRowIndex: 3, startColumnIndex: 0, endColumnIndex: 3 },
      cell: {
        userEnteredFormat: {
          backgroundColor: navy,
          textFormat: { bold: true, foregroundColor: white, fontSize: 10 },
          horizontalAlignment: 'CENTER',
        },
      },
      fields: 'userEnteredFormat(backgroundColor,textFormat,horizontalAlignment)',
    },
  },
  {
    repeatCell: {
      range: { sheetId: IDS.Dashboard, startRowIndex: 3, endRowIndex: 15, startColumnIndex: 0, endColumnIndex: 3 },
      cell: {
        userEnteredFormat: { backgroundColor: lightSlate, textFormat: { fontSize: 11 } },
      },
      fields: 'userEnteredFormat(backgroundColor,textFormat)',
    },
  },
  {
    repeatCell: {
      range: { sheetId: IDS.Dashboard, startRowIndex: 3, endRowIndex: 15, startColumnIndex: 1, endColumnIndex: 2 },
      cell: {
        userEnteredFormat: {
          textFormat: { bold: true, fontSize: 12 },
          horizontalAlignment: 'CENTER',
        },
      },
      fields: 'userEnteredFormat(textFormat,horizontalAlignment)',
    },
  },

  // Column widths (key readable widths)
  { updateDimensionProperties: { range: { sheetId: IDS.Dashboard, dimension: 'COLUMNS', startIndex: 0, endIndex: 1 }, properties: { pixelSize: 270 }, fields: 'pixelSize' } },
  { updateDimensionProperties: { range: { sheetId: IDS.Dashboard, dimension: 'COLUMNS', startIndex: 1, endIndex: 2 }, properties: { pixelSize: 140 }, fields: 'pixelSize' } },
  { updateDimensionProperties: { range: { sheetId: IDS.Dashboard, dimension: 'COLUMNS', startIndex: 2, endIndex: 3 }, properties: { pixelSize: 320 }, fields: 'pixelSize' } },
  { updateDimensionProperties: { range: { sheetId: IDS.Settings, dimension: 'COLUMNS', startIndex: 0, endIndex: 1 }, properties: { pixelSize: 220 }, fields: 'pixelSize' } },
  { updateDimensionProperties: { range: { sheetId: IDS.Settings, dimension: 'COLUMNS', startIndex: 1, endIndex: 2 }, properties: { pixelSize: 430 }, fields: 'pixelSize' } },
  { updateDimensionProperties: { range: { sheetId: IDS.Settings, dimension: 'COLUMNS', startIndex: 2, endIndex: 3 }, properties: { pixelSize: 260 }, fields: 'pixelSize' } },
  { updateDimensionProperties: { range: { sheetId: IDS.Members, dimension: 'COLUMNS', startIndex: 2, endIndex: 5 }, properties: { pixelSize: 170 }, fields: 'pixelSize' } },
  { updateDimensionProperties: { range: { sheetId: IDS.WhatsApp_Messages, dimension: 'COLUMNS', startIndex: 6, endIndex: 7 }, properties: { pixelSize: 380 }, fields: 'pixelSize' } },

  // Conditional formatting for Members status (col L = index 11) and WhatsApp consent (col M = index 12)
  statusCondFormat(IDS.Members, 11, 'active', greenBg, greenFg),
  statusCondFormat(IDS.Members, 11, 'due_soon', amberBg, amberFg),
  statusCondFormat(IDS.Members, 11, 'overdue', roseBg, roseFg),
  statusCondFormat(IDS.Members, 11, 'expired', roseBg, roseFg),
  statusCondFormat(IDS.Members, 12, 'YES', greenBg, greenFg),
  statusCondFormat(IDS.Members, 12, 'NO', roseBg, roseFg),
  // Visits outcome (col G = index 6)
  statusCondFormat(IDS.Visits, 6, 'allowed', greenBg, greenFg),
  statusCondFormat(IDS.Visits, 6, 'blocked', roseBg, roseFg),
  // Messages status (col J = index 9)
  statusCondFormat(IDS.WhatsApp_Messages, 9, 'delivered', greenBg, greenFg),
  statusCondFormat(IDS.WhatsApp_Messages, 9, 'read', greenBg, greenFg),
  statusCondFormat(IDS.WhatsApp_Messages, 9, 'received', amberBg, amberFg),
  statusCondFormat(IDS.WhatsApp_Messages, 9, 'failed', roseBg, roseFg),

  // Dropdown data validation
  {
    setDataValidation: {
      range: { sheetId: IDS.Members, startRowIndex: 1, endRowIndex: 500, startColumnIndex: 12, endColumnIndex: 13 },
      rule: {
        condition: { type: 'ONE_OF_LIST', values: [{ userEnteredValue: 'YES' }, { userEnteredValue: 'NO' }] },
        showCustomUi: true,
        strict: true,
      },
    },
  },
  {
    setDataValidation: {
      range: { sheetId: IDS.Payments, startRowIndex: 1, endRowIndex: 500, startColumnIndex: 8, endColumnIndex: 9 },
      rule: {
        condition: {
          type: 'ONE_OF_LIST',
          values: [
            { userEnteredValue: 'UPI' },
            { userEnteredValue: 'Cash' },
            { userEnteredValue: 'Card' },
            { userEnteredValue: 'Online Link' },
            { userEnteredValue: 'Bank Transfer' },
          ],
        },
        showCustomUi: true,
      },
    },
  },
];

// ---------- Data Rows (with live Google Sheets formulas!) ----------
const memberSeed = [
  [1, 'GYM-1001', 'Aarav Sharma', "'919820112233", 'aarav.sharma@example.com', 1, 'Monthly Basic', 1500, addDays(today, -12), addDays(today, 18), 'YES', nowISO, 'NO', 'admin', 'Morning slot 6 AM'],
  [2, 'GYM-1002', 'Priya Nair', "'919845099887", 'priya.nair@example.com', 2, 'Quarterly Strength', 4000, addDays(today, -87), addDays(today, 3), 'YES', nowISO, 'NO', 'signup', 'Joined via QR signup'],
  [3, 'GYM-1003', 'Rohan Verma', "'919711223344", 'rohan.verma@example.com', 1, 'Monthly Basic', 1500, addDays(today, -32), addDays(today, -2), 'YES', nowISO, 'NO', 'admin', 'Will renew by UPI'],
  [4, 'GYM-1004', 'Meera Iyer', "'919900445566", 'meera.iyer@example.com', 4, 'Annual Pro', 13500, addDays(today, -120), addDays(today, 245), 'YES', nowISO, 'NO', 'admin', 'Annual VIP locker'],
  [5, 'GYM-1005', 'Kabir Patel', "'919810776655", 'kabir.patel@example.com', 1, 'Monthly Basic', 1500, addDays(today, -37), addDays(today, -7), 'YES', nowISO, 'NO', 'signup', 'Travelling last week'],
  [6, 'GYM-1006', 'Ananya Deshmukh', "'919833221100", 'ananya.d@example.com', 1, 'Monthly Basic', 1500, addDays(today, -29), addDays(today, 1), 'YES', nowISO, 'NO', 'admin', 'Evening strength batch'],
  [7, 'GYM-1007', 'Vikram Singh', "'919955443322", 'vikram.s@example.com', 2, 'Quarterly Strength', 4000, addDays(today, -20), addDays(today, 70), 'NO', '', 'NO', 'admin', 'In-person reminders only'],
];

const memberRows = memberSeed.map((m, idx) => {
  const r = idx + 2;
  return [
    m[0], m[1], m[2], m[3], m[4], m[5], m[6], m[7], m[8], m[9],
    `=IF(J${r}="","",J${r}-TODAY())`,
    `=IF(O${r}="YES","inactive",IF(K${r}<-3,"expired",IF(K${r}<0,"overdue",IF(K${r}<=5,"due_soon","active"))))`,
    m[10], m[11], m[12], m[13], m[14], nowISO, nowISO,
  ];
});

const batchData = [
  // Dashboard live formulas
  {
    op: 'write',
    range: 'Dashboard!A1:C15',
    data: [
      ['GymPulse — Live WhatsApp Reminder Automation Dashboard', '', ''],
      ['', '', ''],
      ['Metric (Flowchart Node)', 'Live Value', 'Notes'],
      ['Total Members', '=COUNTA(Members!B2:B1000)', 'All contacts saved in Members tab'],
      ['Active Members', '=COUNTIF(Members!L2:L1000,"active")', 'Paid & valid past due-soon window'],
      ['Payment Due Soon (≤5d)', '=COUNTIF(Members!L2:L1000,"due_soon")', 'Scheduled for WhatsApp due-soon reminder'],
      ['Overdue (1–3d)', '=COUNTIF(Members!L2:L1000,"overdue")', 'Blocked at check-in; follow up automatically'],
      ['Expired (>3d)', '=COUNTIF(Members!L2:L1000,"expired")', 'Expired memberships awaiting renewal'],
      ['WhatsApp Opt-In Members', '=COUNTIF(Members!M2:M1000,"YES")', 'Consent = YES (compliant for messaging)'],
      ['Check-Ins Today (Allowed)', `=COUNTIFS(Visits!F2:F1000,TEXT(TODAY(),"yyyy-mm-dd"),Visits!G2:G1000,"allowed")`, 'Recorded visits for active members'],
      ['Check-Ins Blocked Today', `=COUNTIFS(Visits!F2:F1000,TEXT(TODAY(),"yyyy-mm-dd"),Visits!G2:G1000,"blocked")`, 'Prompted renewal at front desk'],
      ['Total Confirmed Revenue', '=SUMIF(Payments!M2:M1000,"confirmed",Payments!H2:H1000)', 'Sum of all confirmed payments'],
      ['Confirmed Payments Count', '=COUNTIF(Payments!M2:M1000,"confirmed")', 'Receipts issued in Payments tab'],
      ['WhatsApp Reminders Sent', '=COUNTIF(WhatsApp_Messages!F2:F1000,"reminder_due_soon")+COUNTIF(WhatsApp_Messages!F2:F1000,"reminder_overdue")+COUNTIF(WhatsApp_Messages!F2:F1000,"payment_link")', 'Due-soon, overdue & payment link messages'],
      ['WhatsApp Receipts Sent', '=COUNTIF(WhatsApp_Messages!F2:F1000,"payment_receipt")', 'Sent automatically after payment confirmed'],
    ],
  },

  // Settings
  {
    op: 'write',
    range: 'Settings!A1:C17',
    data: [
      ['key', 'value', 'description'],
      ['gym_name', 'IronPulse Fitness', 'Displayed in messages & dashboard'],
      ['gym_phone', '+91 98765 43210', 'Front desk contact number'],
      ['gym_address', '42 MG Road, Indiranagar', 'Printed on receipts'],
      ['currency_symbol', '₹', 'Currency prefix'],
      ['default_payment_link', 'https://pay.example.com/ironpulse', 'UPI / Razorpay / Stripe renewal URL'],
      ['due_soon_days', '5', 'Days before due date marked due_soon'],
      ['reminder_days_before', '5,3,1,0', 'Comma-separated days before due to send reminder'],
      ['overdue_followup_days', '2', 'Days between overdue follow-up reminders'],
      ['reminder_cron_time', '09:00', 'Daily scheduled reminder run time (24h)'],
      ['whatsapp_mode', 'simulator', 'simulator or cloud_api'],
      ['default_country_code', '91', 'Prepended to 10-digit numbers'],
      ['template_welcome', 'Welcome to {{gym_name}}, {{name}}! Your *{{plan_name}}* membership ({{member_code}}) is active. Next payment due: *{{due_date}}* ({{amount}}). Reply STOP anytime to opt out.', 'Sent on member add / signup'],
      ['template_reminder_due_soon', 'Hi {{first_name}}, friendly reminder from *{{gym_name}}*! Your *{{plan_name}}* ({{amount}}) is due on *{{due_date}}* ({{days_left}} day(s) left). Renew here: {{payment_link}}', 'Sent when payment is due soon'],
      ['template_reminder_overdue', 'Hi {{first_name}}, your *{{gym_name}}* payment is overdue by {{days_overdue}} day(s). Plan: *{{plan_name}}* ({{amount}}). Pay now to restore access: {{payment_link}}', 'Sent for overdue follow-ups'],
      ['template_payment_link', 'Hi {{first_name}}, here is your renewal link for *{{gym_name}}* ({{plan_name}} - {{amount}}): {{payment_link}}. Reply PAID once done!', 'Sent from check-in desk or manually'],
      ['template_payment_receipt', 'Payment received — thank you, {{first_name}}! Receipt: *{{receipt_no}}* | Plan: *{{plan_name}}* | Paid: *{{amount}}* ({{payment_method}}) | New Due Date: *{{due_date}}*', 'Sent when payment confirmed'],
    ],
  },

  // Plans
  {
    op: 'write',
    range: 'Plans!A1:G5',
    data: [
      ['plan_id', 'name', 'duration_days', 'price', 'description', 'is_active', 'created_at'],
      [1, 'Monthly Basic', 30, 1500, 'Full gym floor & locker access', 'YES', nowISO],
      [2, 'Quarterly Strength', 90, 4000, 'Gym floor + group HIIT + body comp check', 'YES', nowISO],
      [3, 'Half-Yearly Fit', 180, 7500, 'All classes + 2 PT intro sessions', 'YES', nowISO],
      [4, 'Annual Pro', 365, 13500, 'Unlimited access + monthly coaching review', 'YES', nowISO],
    ],
  },

  // Members
  {
    op: 'write',
    range: 'Members!A1:S8',
    data: [
      [
        'member_id', 'member_code', 'full_name', 'phone', 'email',
        'plan_id', 'plan_name', 'plan_price', 'start_date', 'due_date',
        'days_until_due', 'status', 'whatsapp_consent', 'consent_at',
        'is_paused', 'source', 'notes', 'created_at', 'updated_at',
      ],
      ...memberRows,
    ],
  },

  // Payments
  {
    op: 'write',
    range: 'Payments!A1:O8',
    data: [
      [
        'payment_id', 'receipt_no', 'member_id', 'member_code', 'member_name',
        'plan_id', 'plan_name', 'amount', 'method', 'reference',
        'period_start', 'period_end', 'status', 'notes', 'paid_at',
      ],
      ...memberSeed.map((m, i) => [
        i + 1,
        `RCP-${year}-${String(i + 1).padStart(4, '0')}`,
        m[0], m[1], m[2], m[5], m[6], m[7],
        ['UPI', 'Card', 'Cash', 'UPI'][i % 4],
        i % 2 === 0 ? `UTR${202600 + i}981` : 'DESK',
        m[8], m[9], 'confirmed', 'Initial membership payment', `${m[8]}T09:15:00.000Z`,
      ]),
    ],
  },

  // Visits
  {
    op: 'write',
    range: 'Visits!A1:H6',
    data: [
      ['visit_id', 'member_id', 'member_code', 'member_name', 'checked_in_at', 'check_in_date', 'outcome', 'note'],
      ['VST-0001', 1, 'GYM-1001', 'Aarav Sharma', `${todayISO}T06:45:00.000Z`, todayISO, 'allowed', 'Regular morning workout'],
      ['VST-0002', 4, 'GYM-1004', 'Meera Iyer', `${todayISO}T07:15:00.000Z`, todayISO, 'allowed', 'Active annual member'],
      ['VST-0003', 2, 'GYM-1002', 'Priya Nair', `${todayISO}T08:10:00.000Z`, todayISO, 'allowed', 'Due soon — reminded at desk'],
      ['VST-0004', 3, 'GYM-1003', 'Rohan Verma', `${todayISO}T09:05:00.000Z`, todayISO, 'blocked', 'Overdue by 2d — renewal prompt shown'],
      ['VST-0005', 6, 'GYM-1006', 'Ananya Deshmukh', `${addDays(today, -1)}T18:30:00.000Z`, addDays(today, -1), 'allowed', 'Evening strength batch'],
    ],
  },

  // WhatsApp Messages
  {
    op: 'write',
    range: 'WhatsApp_Messages!A1:M5',
    data: [
      [
        'msg_id', 'member_id', 'member_name', 'phone', 'direction',
        'message_type', 'body', 'provider', 'provider_message_id',
        'status', 'error_message', 'dedupe_key', 'created_at',
      ],
      ['MSG-0001', 1, 'Aarav Sharma', "'919820112233", 'outbound', 'welcome', 'Welcome to IronPulse Fitness, Aarav Sharma! Your Monthly Basic membership (GYM-1001) is active.', 'simulator', 'sim_w_001', 'delivered', '', 'welcome:1', nowISO],
      ['MSG-0002', 2, 'Priya Nair', "'919845099887", 'outbound', 'reminder_due_soon', 'Hi Priya, friendly reminder from IronPulse Fitness! Your Quarterly Strength (₹4000) is due in 3 day(s). Renew: https://pay.example.com/ironpulse', 'simulator', 'sim_r_002', 'read', '', `due_soon:2:${addDays(today, 3)}:3`, nowISO],
      ['MSG-0003', 3, 'Rohan Verma', "'919711223344", 'outbound', 'reminder_overdue', 'Hi Rohan, your IronPulse Fitness payment is overdue by 2 day(s). Amount due: ₹1500. Pay now: https://pay.example.com/ironpulse', 'simulator', 'sim_o_003', 'delivered', '', `overdue:3:${addDays(today, -1)}`, nowISO],
      ['MSG-0004', 3, 'Rohan Verma', "'919711223344", 'inbound', 'reply', 'Will transfer via UPI by tonight', 'simulator', 'sim_in_003', 'received', '', '', nowISO],
    ],
  },
];

fs.writeFileSync(path.join(outDir, 'raw_structure.json'), JSON.stringify({ requests: structureRequests }, null, 2));
fs.writeFileSync(path.join(outDir, 'batch_data.json'), JSON.stringify(batchData, null, 2));
console.log('Generated raw_structure.json and batch_data.json in', outDir);
