# Equitty

**Equitty** is a multi-tenant personal and client investment portfolio management web application centered on Indian retail equity workflows—specifically **IPO allotments, buy/sell settlements, brokerage reconciliation, trading account ledgers, fixed deposits, mutual funds, and client-side encrypted customer credentials**.

Each authenticated user operates inside a strictly isolated Firestore tenant (`users/{userId}/...`), while sensitive customer identifiers and credentials are encrypted in the browser with **AES-256-GCM** before reaching cloud storage.

---

## Overview

### Problem Solved
Retail investors, family portfolio coordinators, and independent operators managing investments across multiple family members or customers typically juggle fragmented spreadsheets, broker statements, bank mandates, and plain-text credential notes. Calculating IPO allotment exposure, tracking pending share sale proceeds, reconciling the exact difference between gross sale proceeds and actual bank/broker payouts into brokerage and charges, and safeguarding Aadhaar, PAN, bank account numbers, and broker passwords create operational risk and reconciliation errors.

### Primary Purpose
Equitty centralizes multi-customer portfolio accounting and encrypted credential management into a single-page web application with:
- Strict per-user data ownership enforced by Cloud Firestore Security Rules.
- Client-side zero-knowledge encryption for sensitive KYC, banking, and login data.
- Reconcilable IPO, trading ledger, fixed deposit, and mutual fund record-keeping.
- Bulk Excel (`.xlsx`) and CSV import/export pipelines.

### Scope Boundaries (Implemented vs. Not Implemented)
- **Implemented:** Multi-tenant Firebase Authentication, client-side Web Crypto AES-256-GCM Encryption Vault, Customer CRM, Bank & Demat/Trading Account tracking, PCI-safe Card metadata, Password Vault, IPO Master & Allotment tracking, IPO Buy/Sell & Refund reconciliation, Trading Account Ledger accounting, Fixed Deposits, Mutual Funds & Redemptions, consolidated Dashboard & Transactions explorer, Excel/CSV workbook Import/Export, non-blocking background task execution queue, keyboard-first forms, and append-only audit logs.
- **Not Implemented / Intentionally Excluded:** Automated live stock or mutual fund NAV market feeds, direct broker/bank API synchronization or order placement, automated payment/UPI collection, storage of card CVVs/PINs/OTPs, and server-side decryption or key escrow.

---

## Key Features

- **Multi-Tenant Authentication & Profile Onboarding:** Email/Password and Google OAuth 2.0 sign-in, email verification workflows, automatic session expiration handling, unique `EQ-XXXXXXXX` account ID reservation, and complete per-user Firestore isolation.
- **Client-Side AES-256-GCM Encryption Vault:** Derives cryptographic keys strictly in memory using `PBKDF2-SHA256` (250,000 iterations) to encrypt customer Aadhaar numbers, PANs, bank account numbers, platform passwords, and TPINs before storage. When unlocked, authorized users view full unmasked plaintext; users can also rotate their vault password after completing an email verification flow (re-encrypting stored records client-side).
- **Customer & Linked Account Management:** Tracks customer KYC profiles, linked bank accounts (with IFSC validation), CDSL/NSDL trading and demat accounts, and PCI-compliant card metadata (strictly limited to last 4 digits, network, card type, and expiry month/year).
- **IPO Lifecycle & Refund Reconciliation:**
  - **IPO Master:** Stores IPO Name, Price Band, Lot Size, and Allotment Date; deletion is blocked if any customer allotment exists for that IPO.
  - **Allotment Details:** Tracks allotted lots, shares, and invested amounts per customer and trading account without requiring application numbers.
  - **Buy/Sell Trades:** Records combined Brokerage & Other Charges (automatically set to `NA` and `Pending` settlement status on Sell orders).
  - **Pending Refund & Settlement:** Tracks pending sell proceeds; when the user enters the actual refunded/received amount, Equitty automatically records the difference against gross proceeds as Brokerage & Other Charges and optionally posts the credit to the linked trading ledger.
- **Independent Trading Account Ledger:** Computes closing balance dynamically (`Opening Balance + Total Credits - Total Debits`), enforces duplicate reference checks, and requires explicit audit reasons on manual adjustments.
- **Fixed Deposits & Mutual Funds:** Separates estimated FD interest from realized income, tracks upcoming maturities (`<= 30 days`), manages SIP/lumpsum mutual fund folios, records partial/full redemptions, and supports manually entered fund valuations.
- **Customer Password Vault:** Organizes customer credentials across brokers, banks, depositories, mutual funds, tax/government portals, email accounts, and other platforms inside the encrypted vault.
- **Consolidated Dashboard & Transactions Explorer:** Multi-dimensional filtering (customer, date range, bank, broker) across capital exposure, active IPO allotments, pending refunds, and unified debit/credit transaction history with inline edit and delete actions.
- **Excel & CSV Import/Export Center:** Column-mapped workbook imports (Customers, Bank Accounts, Trading/Demat Accounts, Cards Metadata, IPO Master, IPO Buy/Sell Trades with automatic Buy+Sell splitting) featuring flexible date parsing, validation, duplicate detection, and row-level previews, plus filtered report exports.
- **Asynchronous Background Processing:** Executes database writes, bulk imports, exports, and re-encryption tasks non-blockingly via a global task manager with duplicate suppression (`dedupeKey`), per-resource sequential locks (`lockKeys`), retry actions, and a floating bottom-right status dock.
- **Admin User Directory:** Read-only non-PII summary view (`userDirectory`) accessible exclusively to the designated verified administrator account without exposing private user portfolios or customer PII.

---

## Core Functionality

Users perform the following end-to-end workflows through the application:

1. **Tenant Onboarding & Vault Security:** Sign up or sign in, complete profile onboarding to claim a unique account ID (`EQ-XXXXXXXX`), initialize an AES-256-GCM Encryption Vault passphrase, lock/unlock the vault per session, or rotate the passphrase via email verification.
2. **Entity Structuring:** Create Customers, link their Bank Accounts and NSDL/CDSL Trading Accounts, catalog Card expiry/last-4 metadata, and store encrypted platform credentials.
3. **IPO Operations & Accounting:** Register IPO definitions in the IPO Master, log customer allotments, record IPO Buy and Sell executions, settle Pending Sell payouts once received in a bank/trading account (automatically deriving final brokerage and charges from payout variance), and reconcile credit entries into the Trading Account Ledger.
4. **Fixed-Income & Managed Fund Tracking:** Record Fixed Deposits with maturity schedules and payout frequencies, track Mutual Fund folios and unit balances, log redemptions, and enter manual valuations.
5. **Cross-Module Auditing & Data Portability:** Review unified inflows/outflows in the Transactions view, export customer-wise and date-wise Excel reports (requiring vault unlock for sensitive exports), bulk-import legacy CSV/XLSX datasets, and inspect the append-only Security & Financial Audit Log.

---

## Technology Stack

- **Frontend:** Vanilla JavaScript (native ES Modules, zero bundler or third-party UI framework), Semantic HTML5, CSS3 custom design system (`public/styles.css`), native `<dialog>` modals, and custom inline SVG icons.
- **Backend & Infrastructure:** Firebase Authentication (Email/Password, Google Sign-In), Cloud Firestore (multi-tenant document store), Cloud Firestore Security Rules (`firestore.rules`), and Firebase Hosting (`firebase.json`).
- **Client-Side Cryptography:** Web Crypto API (`SubtleCrypto`) implementing `PBKDF2` (`SHA-256`, 250,000 iterations) and `AES-GCM` (256-bit authenticated encryption).
- **Spreadsheet Processing:** SheetJS (`xlsx` v0.20.3 ESM loaded dynamically for `.xlsx` read/write) paired with an internal zero-dependency RFC-4180-style CSV parser and exporter fallback.

---

## Use Cases

- **Multi-Account Retail IPO Investing:** Tracking allotments, locked capital, sell settlements, pending refunds, and exact net brokerage deductions across multiple family members and demat accounts.
- **Independent Advisor / Family Office Bookkeeping:** Maintaining segmented customer portfolios (customers, banks, brokers, FDs, mutual funds, cards, and platform logins) within a single private operator workspace.
- **Trading Account Cashflow Reconciliation:** Auditing opening balances, deposits, withdrawals, IPO debits, sale proceeds, and manual adjustments per broker account independently of broker back-office UIs.
- **Bulk Legacy Ledger Migration:** Importing historical customer, bank, demat, card, and IPO trade spreadsheets via column mapping and validation into structured Firestore collections.
- **Zero-Trust Customer Credential & KYC Storage:** Storing Aadhaar, PAN, bank account numbers, and portal passwords in cloud persistence while ensuring only the holder of the in-memory vault passphrase can decrypt them.

---

## Project Architecture

Equitty is structured as a modular static Single-Page Application (SPA) served from `public/`:

### 1. Application Shell & Routing
- [index.html](public/index.html) and [app.js](public/app.js) bootstrap session observers, route guards, modal dialogs, and workspace chrome.
- [router.js](public/js/router.js) enforces route access states across public auth views (`/login`, `/signup`), onboarding (`/setup-profile`), and protected workspace views (`/dashboard`, `/customers`, `/customers/:id`, `/ipos`, `/trading-accounts`, `/fixed-deposits`, `/mutual-funds`, `/transactions`, `/passwords`, `/reports`, `/settings`, `/admin`).

### 2. Service Layer (`public/js/services/`)
- **State & Persistence ([portfolio-store.js](public/js/services/portfolio-store.js)):** Maintains real-time `onSnapshot` subscriptions scoped strictly to `users/{auth.currentUser.uid}/...` and handles transactional writes, validation, balance recalculations, and cross-entity integrity checks.
- **Cryptography ([crypto-vault.js](public/js/services/crypto-vault.js)):** Manages vault initialization, passphrase verification, key derivation, in-memory decrypted cache, AES-256-GCM field encryption/decryption (`{ iv, ct, v }`), and batch re-encryption on passphrase rotation.
- **Background Queue ([background-tasks.js](public/js/services/background-tasks.js)):** Runs async operations concurrently without blocking route changes, using `dedupeKey` to drop duplicate submissions and `lockKeys` to serialize conflicting writes on the same record or vault state.
- **Spreadsheets & Auditing ([excel-service.js](public/js/services/excel-service.js), [audit-service.js](public/js/services/audit-service.js)):** Handles `.xlsx`/`.csv` parsing and workbook generation alongside append-only security/financial event logging.

### 3. UI & View Layer (`public/js/views/`)
- Shared UI primitives in [components.js](public/js/views/components.js) and [ui.js](public/js/ui.js) provide sortable tables, formal `<fieldset>` form sections, three-tier responsive modal dialogs (`sm`/`md`/`lg`), Enter-key field traversal, and dirty-state discard protection.
- Domain views (`dashboard-view.js`, `customers-view.js`, `ipo-view.js`, `trading-view.js`, `investments-view.js`, `transactions-view.js`, `passwords-view.js`, `reports-view.js`, `settings-view.js`, `admin-view.js`) render from store state, while [task-dock.js](public/js/views/task-dock.js) renders the global background progress indicator.

### 4. Data Model & Entity Relationships
All domain entities live under `users/{userId}/` and are linked by immutable IDs and generated codes (`CUST-`, `BNK-`, `TRD-`, `CRD-`, `IPO-`, `APP-`, `ITX-`, `REF-`, `LDG-`, `FD-`, `MF-`, `PWD-`):

```text
User (users/{uid}, accountIds/{accountId}, userDirectory/{uid}, vaultConfig/encryption)
 └── Customer
      ├── Bank Accounts        (encrypted account number, IFSC)
      ├── Trading Accounts     (NSDL/CDSL demat, opening/current balance)
      │    └── Trading Ledger  (credits, debits, adjustments -> drives Closing Balance)
      ├── Cards                (last 4 digits, network, expiry only)
      ├── Platform Passwords   (encrypted password & optional TPIN by platform category)
      ├── Fixed Deposits       (linked bank, principal, rate, estimated interest, maturity)
      ├── Mutual Funds         (folio, units, NAV, redemptions, manual valuation)
      └── IPO Records (linked to IPO Master: price band, lot size, allotment date)
           ├── IPO Allotments  (customer + IPO + trading account + allotted qty/amount)
           ├── IPO Buy/Sell    (trades; Sell starts Pending -> Refund column)
           └── IPO Refunds     (bank credit settlement -> computes brokerage difference)
```

Security boundaries in [firestore.rules](firestore.rules) strictly enforce owner-only reads/writes (`request.auth.uid == userId`), immutable audit logs, field schema validation, and prohibition of sensitive secrets in plaintext card or account fields.
