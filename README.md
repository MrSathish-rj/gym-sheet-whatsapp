# GymPulse — Full Source Code (Google Sheets + WhatsApp Reminder Automation)

All gym data (settings, plans, members, payments, visits, and WhatsApp message logs) is stored directly in your live **Google Sheet**:

- **Live Spreadsheet:** https://docs.google.com/spreadsheets/d/1kJhLjK994tydfd0Jsa8FgVk-PfJ6T_FdM0jSVtBvJds/edit
- **Spreadsheet ID:** `1kJhLjK994tydfd0Jsa8FgVk-PfJ6T_FdM0jSVtBvJds`

## Complete Project Structure

```text
gym-whatsapp-sheets/
├── .env.example                 # Google Sheets + Meta WhatsApp Cloud API config
├── package.json                 # Node.js dependencies (express, googleapis, node-cron, dotenv)
├── README.md                    # Complete setup instructions
├── apps-script/
│   └── Code.gs                  # Option A: Zero-server Google Apps Script inside the Sheet
├── setup-payloads/
│   └── generate.js              # Re-generates all 7 tabs, formulas & formatting for a new Sheet
├── server/
│   ├── index.js                 # Express 5 API server, /signup, receipts, CSV exports, Meta webhook
│   ├── sheets.js                # Google Sheets API v4 storage layer (reads/writes all 7 tabs)
│   ├── whatsapp.js              # Built-in Simulator + Meta WhatsApp Cloud API + STOP/START/PAID handling
│   ├── scheduler.js             # Daily node-cron reminder sweep with deduplication
│   └── utils.js                 # Date math, phone normalization, template renderer, CSV escape
└── public/
    ├── index.html               # Staff Dashboard SPA (Flowchart, Check-In, Members, Reminders, Payments, WhatsApp)
    ├── signup.html              # Public Member Self-Signup Form (/signup)
    ├── app.js                   # Frontend SPA logic
    └── styles.css               # Responsive dark-navy & emerald UI theme
```

---

## Option A: Zero-Server Automation (Runs 100% Inside Google Sheets)

1. Open your [GymPulse Google Sheet](https://docs.google.com/spreadsheets/d/1kJhLjK994tydfd0Jsa8FgVk-PfJ6T_FdM0jSVtBvJds/edit).
2. Click **Extensions → Apps Script**.
3. Replace `Code.gs` with the full contents of `apps-script/Code.gs`, click **Save**, and reload the sheet.
4. Use the new **💪 GymPulse WhatsApp** menu to add members, check in, confirm payments, run reminder sweeps, or install the daily 9 AM auto-trigger.
5. Under **Apps Script → Project Settings → Script Properties**, add:
   - `WHATSAPP_MODE` = `cloud_api` (or `simulator` for safe testing)
   - `WHATSAPP_PHONE_NUMBER_ID` = `<your Meta Phone Number ID>`
   - `WHATSAPP_ACCESS_TOKEN` = `<your Meta Permanent Access Token>`
   - `WHATSAPP_GRAPH_VERSION` = `v22.0`
   - `WHATSAPP_VERIFY_TOKEN` = `gym-reminder-verify-token`

---

## Option B: Full Web Dashboard Connected to Google Sheets

1. In Google Cloud Console, enable the **Google Sheets API**, create a **Service Account**, and download its JSON key.
2. Share your [GymPulse Google Sheet](https://docs.google.com/spreadsheets/d/1kJhLjK994tydfd0Jsa8FgVk-PfJ6T_FdM0jSVtBvJds/edit) with the service account's `client_email` as **Editor**.
3. Copy `.env.example` to `.env` and fill in:
   ```env
   GOOGLE_SHEET_ID=1kJhLjK994tydfd0Jsa8FgVk-PfJ6T_FdM0jSVtBvJds
   GOOGLE_SERVICE_ACCOUNT_EMAIL=your-sa@your-project.iam.gserviceaccount.com
   GOOGLE_PRIVATE_KEY="-----BEGIN PRIVATE KEY-----\n...\n-----END PRIVATE KEY-----\n"
   WHATSAPP_MODE=simulator
   ```
   *(Switch `WHATSAPP_MODE=cloud_api` and fill `WHATSAPP_PHONE_NUMBER_ID` + `WHATSAPP_ACCESS_TOKEN` when ready to send live WhatsApp messages.)*
4. Install and start:
   ```bash
   npm install
   npm start
   ```
5. Open:
   - **Staff Dashboard:** `http://localhost:3000`
   - **Public Signup Form:** `http://localhost:3000/signup`
   - **Meta Webhook URL:** `https://<your-domain>/api/webhooks/whatsapp`
