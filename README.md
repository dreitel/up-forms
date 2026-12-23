# United Porte Employee Portal

One sign-in for United Porte staff: UP Academy, the 1C Training Sandbox, the 2027 slide decks and Money Refund Requests, with a training report card and permission settings.

## Roles

| Role | Can do |
|---|---|
| Sales, Customer Service | All training tools, refund requests, showroom payments |
| Moderator | All tools, report card, add Sales and Customer Service people, reset or disable them |
| Accountant | Accounting only: payments received and approved refunds to pay |
| Admin / CEO | Also: approve refunds, change roles (except Admin), choose who opens each tool, add links |
| Owner (first admin) | Also: make and remove admins. Nobody else can change this account |

## Put it online

It needs a server that runs Node or Docker and has a disk that survives restarts.

1. Render: *New → Blueprint*, pick the repository, and enter `UP_ADMIN_PASSWORD` (10 characters or more). `render.yaml` does the rest.
2. Any other host: `docker build -t portal . && docker run -p 3000:3000 -v portal-data:/data -e UP_ADMIN_PASSWORD=... portal`, behind HTTPS.

In production only the owner account (`admin`) is created. Add everyone else under *Settings*. Back up the data folder.

## Training tools

`scripts/import-training.py` rebuilds `portal-content/` from new copies of the Academy, sandbox and training page. Each person's progress is saved on the server, and grades appear under *Training → Report card*. Grades are calculated in the browser, so treat them as training records, not proof.

---

# Showroom payments

Card: one receipt photo, read on the device, plus the invoice number. Cash: invoice number, amount received and change given (nothing is counted). *Send to Telegram* opens Telegram's share screen; nothing is sent automatically. Accounting tracks payments under *Accounting → Payments*.

# Refund requests

It is a digital version of *Refund_Request_Form_9*, with on-device invoice reading, Admin/CEO approval and an Accounting portal.

## How a refund moves through the system

```
Staff  ──►  Admin / CEO  ──►  Accounting  ──►  Processed
 │            │  ├─ Approve (sets the approved amount and signs)
 │            │  ├─ Return for info ──► back to the staff member, who edits and resends
 │            │  └─ Reject
```

1. **Start.** Upload an invoice (photo, scan or PDF) or fill in the sheet by hand.
2. **Invoice reading (on the device).** Digital PDFs are read straight from their text. Photos and scanned PDFs go through Tesseract OCR in English and Russian. The OCR engine is served by this app, so invoices never go to an outside service.
   The app fills in *Customer Name, Phone, Invoice No., Date of Purchase* and *Amount Paid*. Each filled field is tagged **"From invoice – check"**.
   Anything it could not find opens a **"We couldn't find everything"** pop-up that asks only for the missing items. Fields still missing stay highlighted, and you can't continue until they are filled.
3. **Refund amount.** Choose *Full refund* or *Partial refund*. Partial has quick buttons for *Less 25% restocking fee* and *50%*. The amount can never be more than the amount paid.
4. **Reason (B) and goods return status (C)**, exactly as on the paper form.
5. **Authorization (D).** Customer acknowledgment, UP representative (filled in automatically), drawn signature and date. You can add supporting documents, and the full form is shown before you send it.
6. **Admin portal** (`/admin`). Admin can approve with an adjusted amount plus a CEO signature, return the request for more info, or reject it. A note is required to return or reject.
7. **Accounting portal** (`/accounting`). Shows the approved refund with one-click **Copy** buttons for each value to enter in 1C. Dates are in MM/DD/YYYY.
   Accounting records the 1C document No., payment reference, date, amount and method, then marks the refund **Processed**. There is also a CSV export.
8. Every request has a **printable form** on the United Porte letterhead that matches the paper version. It includes the approval and accounting stamps and a full history.

**🌐 Русский / English:** one button in the top bar switches every screen, including the printed form, between English and Russian. The choice is remembered per browser.

## Run it

Requires Node.js 22.13 or newer.

```bash
npm install
npm start              # http://localhost:3000
```

On first start, three accounts are created. **Change these passwords right away** under *Users*:

| Username   | Role       | Password            |
|------------|------------|---------------------|
| admin      | Admin/CEO  | `UnitedPorte!admin` |
| accounting | Accountant | `UnitedPorte!acct`  |
| staff      | Staff      | `UnitedPorte!staff` |

You can set your own passwords before first start with `UP_ADMIN_PASSWORD`, `UP_ACCOUNTING_PASSWORD` and `UP_STAFF_PASSWORD`. A user can hold several roles at once.

| Setting | Default | |
|---|---|---|
| `PORT` | `3000` | |
| `UP_DATA_DIR` | `./data` | SQLite database plus uploaded files. Back this folder up. |
| `COOKIE_SECURE=1` | off | Turn on when serving over HTTPS. |

## Two ways to run it

| | **Company server** (`npm start`) | **GitHub Pages demo** |
|---|---|---|
| Where data lives | One shared database on the server | Only in the browser that entered it (IndexedDB) |
| Staff → Admin → Accounting across different people | ✅ | ❌ Each browser is its own separate copy |
| Good for | Real day-to-day use | Trying it out, training, showing people |

The Pages build is the same app. A `<meta name="up-static">` tag switches its API calls to `public/js/demo-api.js`, which follows the same rules as the server, including the shared `public/js/forms/refund-schema.mjs`. Each page shows a **Demo version** banner with a **Reset demo** button.

### Publishing to GitHub Pages

Every push to `main` runs `.github/workflows/test-and-deploy.yml`. It runs all the tests, builds `dist/` and publishes it, but only if the tests pass.
**One-time setup:** in the repository, go to *Settings → Pages → Build and deployment → Source* and choose **GitHub Actions**.

To try the Pages build on your own computer:

```bash
PAGES_BASE=/up-forms/ npm run preview:pages    # http://localhost:4173/up-forms/
```

## Tests

```bash
npm test               # invoice parser + server API (workflow, permissions, validation)
npm run test:e2e       # real browser, full flow, against BOTH the Node server and the Pages build
```

The browser test needs Playwright with Chromium: `npm install --no-save playwright && npx playwright install chromium`.
It reads an invoice photo with OCR and a PDF invoice from its text layer, checks the missing-info prompt, a partial refund with the restocking fee, the Russian switch, Admin approval and Accounting processing. GitHub Actions saves its screenshots as the `e2e-screenshots` artifact.

## Adding more forms to the system

Every form shares users, roles, the approval workflow, attachments, history and the EN/RU switch.

1. Create `public/js/forms/<name>-schema.mjs` exporting `type, prefix, title, sanitize, validate, summary`. Use `refund-schema.mjs` as the template.
2. Register it in `server/forms/index.js` and in `FORMS` in `public/js/demo-api.js`.
3. Add its pages under `public/forms/<name>/` and its strings to `public/js/i18n.js` (both `en` and `ru`).
4. For a whole new tool, add it to `MODULES` in `public/js/portal/rules.mjs`, create its page in `public/`, and add it to `NAV` in `public/js/core.js`.

## Files

```
server/server.js            API, workflow, uploads, static files
server/db.js                SQLite (Node built-in, no native build)
server/auth.js              scrypt passwords, session cookies, roles
server/forms/refund.js      loads the shared refund schema
public/js/forms/refund-schema.mjs  refund fields + validation (server AND Pages demo)
public/js/demo-api.js       browser-only backend for the GitHub Pages demo
scripts/build-pages.mjs     builds dist/ for GitHub Pages
scripts/serve-dist.mjs      local preview that behaves like GitHub Pages
test/                       parser + API tests, browser end-to-end test
.github/workflows/          test, then deploy to Pages
public/js/ocr.js            on-device PDF text + Tesseract OCR
public/js/invoice-parser.js text → form fields (tested in test/)
public/js/refund-new.js     the 5-step wizard
public/js/refund-view.js    letterhead form / history / attachments
public/js/i18n.js           English + Russian text
public/admin.html, accounting.html, users.html
```

## Notes

- To keep the reader from ever taking a store phone number as the customer's, add United Porte's phone numbers to `IGNORE_PHONES` in `public/js/invoice-parser.js`. Phones in the invoice letterhead are already skipped.
- The logo and colors (orange `#F69A1F`, section peach `#F9C08F`) come from the official refund-form letterhead.
- The Russian switch translates the form and interface. Text people type, such as names and details, is shown as entered.
