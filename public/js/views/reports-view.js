/**
 * Reports & Excel Workbook Import / Export Center (Phase 5).
 * Supports authorized Excel exports, customer-wise & date-wise reports,
 * and column-mapped Excel imports with validation, duplicate detection, and preview.
 */

import { createIcon } from "/js/icons.js";
import { recordAuditEvent } from "/js/services/audit-service.js";
import {
  buildBankExportRows,
  buildCustomerExportRows,
  exportDatasetToExcel,
  parseCsvWorkbookText,
  parseWorkbookFile
} from "/js/services/excel-service.js";
import { saveCustomer, saveIpoMaster } from "/js/services/portfolio-store.js";
import {
  createDataTable,
  createPageHeader,
  el,
  ensureVaultUnlocked,
  formatInr,
  formatShortDate,
  statusBadge
} from "/js/views/components.js";
import {
  calculateAgeFromDob,
  isValidAadhaar,
  isValidEmailStrict,
  isValidMobile,
  isValidPan,
  normalizeAadhaar,
  normalizePan
} from "/js/validation.js";

const IMPORT_SCHEMAS = {
  customers: {
    label: "Customers",
    fields: [
      { key: "customerCode", label: "Customer ID / Row ID", required: false },
      { key: "fullName", label: "Full Name", required: true },
      { key: "displayName", label: "Display / Short Name", required: false },
      { key: "dateOfBirth", label: "Date of Birth (YYYY-MM-DD)", required: false },
      { key: "mobile", label: "Mobile Number", required: false },
      { key: "email", label: "Email Address", required: false },
      { key: "pan", label: "PAN Number", required: false },
      { key: "aadhaar", label: "Aadhaar Number", required: false },
      { key: "address", label: "Address", required: false },
      { key: "notes", label: "Notes", required: false }
    ]
  },
  ipos: {
    label: "IPO Master",
    fields: [
      { key: "companyName", label: "Company Name", required: true },
      { key: "ipoName", label: "IPO Name", required: true },
      { key: "ipoType", label: "IPO Type (Mainboard/SME)", required: false },
      { key: "openDate", label: "Open Date (YYYY-MM-DD)", required: true },
      { key: "closeDate", label: "Close Date (YYYY-MM-DD)", required: true },
      { key: "priceBandMin", label: "Price Band Min", required: true },
      { key: "priceBandMax", label: "Price Band Max", required: true },
      { key: "lotSize", label: "Lot Size", required: true },
      { key: "issueSize", label: "Issue Size", required: false }
    ]
  }
};

export function renderReportsView(container, state) {
  let reportFrom = container.dataset.repFrom || "";
  let reportTo = container.dataset.repTo || "";
  let reportCust = container.dataset.repCust || "all";

  const exportFeedback = el("div", { class: "alert-banner", role: "status", "aria-live": "polite", hidden: true });
  const unmaskedExportCheckbox = el("input", { type: "checkbox", id: "rep-unmasked-check" });

  function showExportMsg(tone, msg) {
    exportFeedback.dataset.tone = tone;
    exportFeedback.replaceChildren(
      createIcon(tone === "error" ? "alert-circle" : "check-circle", 17),
      el("span", {}, msg)
    );
    exportFeedback.hidden = false;
  }

  // Customer-wise financial report rows
  const customerSummaryRows = state.customers
    .filter((c) => reportCust === "all" || c.id === reportCust)
    .map((c) => {
      const tradingBal = state.tradingAccounts
        .filter((t) => t.customerId === c.id && t.status !== "archived")
        .reduce((s, t) => s + Number(t.currentBalance || 0), 0);
      const ipoApps = state.ipoApplications.filter((a) => a.customerId === c.id);
      const ipoApplied = ipoApps.reduce((s, a) => s + Number(a.appliedAmount || 0), 0);
      const ipoAllotted = ipoApps.reduce((s, a) => s + Number(a.allottedAmount || 0), 0);
      const fdPrincipal = state.fixedDeposits
        .filter((f) => f.customerId === c.id && f.status === "Active")
        .reduce((s, f) => s + Number(f.principalAmount || 0), 0);
      const mfInvested = state.mutualFunds
        .filter((m) => m.customerId === c.id && m.status !== "Redeemed")
        .reduce((s, m) => s + Number(m.investedAmount || 0), 0);

      return {
        customerCode: c.customerCode,
        customerName: c.displayName,
        bankCount: state.bankAccounts.filter((b) => b.customerId === c.id).length,
        tradingBal,
        ipoApplied,
        ipoAllotted,
        fdPrincipal,
        mfInvested
      };
    });

  // Date-wise transaction report rows
  const dateTxRows = state.tradingLedger
    .filter((l) => {
      if (reportCust !== "all" && l.customerId !== reportCust) return false;
      if (reportFrom && l.date < reportFrom) return false;
      if (reportTo && l.date > reportTo) return false;
      return true;
    })
    .map((l) => ({
      date: l.date,
      ledgerCode: l.ledgerCode,
      customerName: l.customerName,
      tradingAccount: l.tradingAccountLabel,
      type: l.transactionType,
      debit: Number(l.debitAmount || 0),
      credit: Number(l.creditAmount || 0),
      balanceAfter: Number(l.balanceAfter || 0),
      description: l.description || ""
    }));

  async function runExport(handler) {
    exportFeedback.hidden = true;
    try {
      await handler();
      showExportMsg("success", "Report exported and recorded in the security audit log.");
    } catch (err) {
      showExportMsg("error", err?.message || "Export failed.");
    }
  }

  // Excel Importer State inside reports view
  const importHost = el("div", { class: "import-workspace" });
  let parsedWorkbook = null;
  let pastedCsvText = "";
  let targetEntity = "customers";
  let columnMapping = {};
  let previewResult = null;

  function guessColumn(headers, targetKey) {
    const norm = (s) => String(s || "").toLowerCase().replace(/[^a-z0-9]/g, "");
    const safeHeaders = headers.filter((h) => !/(password|pass|pin|cvv|cvc|otp|tpin)/i.test(h));
    const aliases = {
      customerCode: ["id", "customerid", "customercode", "custid"],
      fullName: ["name", "fullname", "customername"],
      dateOfBirth: ["dob", "dateofbirth", "birthdate"],
      mobile: ["mobile", "emailmob", "phone", "mob"]
    };
    const candidates = [norm(targetKey), ...(aliases[targetKey] || [])];
    for (const c of candidates) {
      const exact = safeHeaders.find((h) => norm(h) === c);
      if (exact) return exact;
    }
    return safeHeaders.find((h) => candidates.some((c) => norm(h).includes(c))) || "";
  }

  function applyParsedWorkbook(parsed) {
    parsedWorkbook = parsed;
    previewResult = null;
    columnMapping = {};
    for (const f of IMPORT_SCHEMAS[targetEntity].fields) {
      columnMapping[f.key] = guessColumn(parsedWorkbook.headers, f.key);
    }
    renderImportWorkspace();
  }

  function renderImportWorkspace() {
    importHost.replaceChildren();

    const fileInput = el("input", {
      type: "file",
      id: "excel-import-file",
      accept: ".xlsx,.xls,.csv",
      onChange: async (e) => {
        const file = e.target.files?.[0];
        if (!file) return;
        try {
          applyParsedWorkbook(await parseWorkbookFile(file));
        } catch (err) {
          showExportMsg("error", err?.message || "Failed to parse workbook.");
        }
      }
    });

    const csvTextarea = el("textarea", {
      id: "excel-import-csv-text",
      rows: "5",
      placeholder: 'Paste raw CSV rows here (header + rows), e.g. "id","name","dob","aadhaar","pan","email","email_mob","password"...',
      value: pastedCsvText,
      onInput: (e) => {
        pastedCsvText = e.target.value;
      }
    });
    csvTextarea.value = pastedCsvText;

    const entitySelect = el(
      "select",
      {
        id: "excel-import-entity",
        onChange: (e) => {
          targetEntity = e.target.value;
          if (parsedWorkbook) {
            applyParsedWorkbook(parsedWorkbook);
            return;
          }
          previewResult = null;
          renderImportWorkspace();
        }
      },
      Object.entries(IMPORT_SCHEMAS).map(([k, v]) =>
        el("option", { value: k, selected: targetEntity === k }, v.label)
      )
    );

    importHost.append(
      el(
        "div",
        { class: "form-grid-2" },
        el("div", { class: "field" }, el("label", { for: "excel-import-entity" }, "Target Module"), entitySelect),
        el("div", { class: "field" }, el("label", { for: "excel-import-file" }, "Upload Excel / CSV Workbook"), fileInput)
      ),
      el(
        "div",
        { class: "field", style: "margin-top: 0.75rem;" },
        el("label", { for: "excel-import-csv-text" }, "Or Paste CSV Data Directly"),
        csvTextarea,
        el(
          "div",
          { class: "table-actions", style: "margin-top: 0.5rem;" },
          el(
            "button",
            {
              type: "button",
              id: "btn-parse-csv-text",
              class: "btn btn-secondary",
              onClick: () => {
                try {
                  exportFeedback.hidden = true;
                  applyParsedWorkbook(parseCsvWorkbookText(pastedCsvText));
                } catch (err) {
                  showExportMsg("error", err?.message || "Failed to parse pasted CSV text.");
                }
              }
            },
            "Load Pasted CSV"
          )
        )
      )
    );

    if (!parsedWorkbook) return;

    const ignoredSecretCols = parsedWorkbook.headers.filter((h) =>
      /(password|pass|pin|cvv|cvc|otp|tpin)/i.test(h)
    );
    const mappableHeaders = parsedWorkbook.headers.filter((h) => !ignoredSecretCols.includes(h));

    importHost.append(
      el(
        "p",
        { class: "field-hint" },
        `Loaded sheet "${parsedWorkbook.sheetName}" with ${parsedWorkbook.records.length} row(s) and ${parsedWorkbook.headers.length} column(s). Map columns below and preview before importing.`
      ),
      ...(ignoredSecretCols.length
        ? [
            el(
              "div",
              { class: "alert-banner", "data-tone": "info" },
              createIcon("shield-check", 17),
              el(
                "span",
                {},
                `Security policy: Excluded credential column(s) (${ignoredSecretCols.join(", ")}) — passwords, PINs, and CVVs are never imported.`
              )
            )
          ]
        : [])
    );

    const schema = IMPORT_SCHEMAS[targetEntity];
    const mappingGrid = el(
      "div",
      { class: "form-grid-3" },
      schema.fields.map((f) =>
        el(
          "div",
          { class: "field" },
          el("label", {}, f.label, f.required ? el("span", { class: "req" }, " *") : null),
          el(
            "select",
            {
              onChange: (e) => {
                columnMapping[f.key] = e.target.value;
                previewResult = null;
              }
            },
            el("option", { value: "" }, "— Do not import —"),
            mappableHeaders.map((h) =>
              el("option", { value: h, selected: columnMapping[f.key] === h }, h)
            )
          )
        )
      )
    );

    const validatePreviewBtn = el(
      "button",
      {
        type: "button",
        class: "btn btn-secondary",
        onClick: () => {
          const validRows = [];
          const issues = [];

          parsedWorkbook.records.forEach((raw, index) => {
            const mapped = {};
            for (const f of schema.fields) {
              const col = columnMapping[f.key];
              mapped[f.key] = col ? String(raw[col] ?? "").trim() : "";
            }

            if (targetEntity === "customers") {
              if (!mapped.fullName) {
                issues.push({ row: index + 2, status: "Error", message: "Missing required Full Name." });
                return;
              }

              // Normalize numeric IDs (e.g. "0" -> "CUST-0000") and preserve workbook order
              let formattedCode = "";
              let sortOrder = index;
              if (mapped.customerCode !== "") {
                if (/^\d+$/.test(mapped.customerCode)) {
                  const num = Number(mapped.customerCode);
                  sortOrder = num;
                  formattedCode = `CUST-${String(num).padStart(4, "0")}`;
                } else {
                  formattedCode = mapped.customerCode.toUpperCase().slice(0, 30);
                }
              }

              // Clean placeholder DOBs ("0000-00-00")
              let cleanDob = mapped.dateOfBirth;
              if (!cleanDob || cleanDob === "0000-00-00") {
                cleanDob = "";
              } else if (calculateAgeFromDob(cleanDob) === null) {
                issues.push({ row: index + 2, status: "Error", message: `Invalid DOB "${mapped.dateOfBirth}". Use YYYY-MM-DD.` });
                return;
              }

              // Clean placeholder Aadhaar ("0") and PAN
              const rawAadhaar = mapped.aadhaar === "0" ? "" : normalizeAadhaar(mapped.aadhaar);
              const rawPan = mapped.pan === "0" ? "" : normalizePan(mapped.pan);
              if (rawPan && !isValidPan(rawPan)) {
                issues.push({ row: index + 2, status: "Error", message: `Invalid PAN format "${mapped.pan}".` });
                return;
              }
              if (rawAadhaar && !isValidAadhaar(rawAadhaar)) {
                issues.push({ row: index + 2, status: "Error", message: "Aadhaar must be 12 digits." });
                return;
              }

              // Clean placeholder emails ("undefined", "00", non-email text) and mobiles ("00")
              const cleanEmail = isValidEmailStrict(mapped.email) ? mapped.email.toLowerCase() : "";
              const cleanMobile =
                mapped.mobile && mapped.mobile !== "0" && mapped.mobile !== "00" && isValidMobile(mapped.mobile)
                  ? mapped.mobile
                  : "";

              const normMobile = cleanMobile.replace(/\s+/g, "");
              const isDup = state.customers.some(
                (c) =>
                  (formattedCode && String(c.customerCode || "").toUpperCase() === formattedCode) ||
                  (normMobile &&
                    String(c.mobile || "").replace(/\s+/g, "") === normMobile &&
                    String(c.fullName || "").toLowerCase() === mapped.fullName.toLowerCase())
              );
              if (isDup) {
                issues.push({ row: index + 2, status: "Duplicate", message: `Duplicate customer "${mapped.fullName}" (${formattedCode || cleanMobile}) skipped.` });
                return;
              }
              if (!mapped.displayName) {
                mapped.displayName = mapped.fullName;
              }

              validRows.push({
                customerCode: formattedCode,
                sortOrder,
                fullName: mapped.fullName,
                displayName: mapped.displayName.slice(0, 50),
                dateOfBirth: cleanDob,
                mobile: cleanMobile,
                email: cleanEmail,
                pan: rawPan,
                aadhaar: rawAadhaar,
                address: mapped.address,
                notes: mapped.notes
              });
            } else {
              if (!mapped.companyName || !mapped.ipoName || !mapped.openDate || !mapped.closeDate) {
                issues.push({ row: index + 2, status: "Error", message: "Missing required Company, IPO Name, or dates." });
                return;
              }
              const lot = Number(mapped.lotSize);
              const pmin = Number(mapped.priceBandMin || 0);
              const pmax = Number(mapped.priceBandMax || 0);
              if (!Number.isInteger(lot) || lot <= 0 || pmax < pmin) {
                issues.push({ row: index + 2, status: "Error", message: "Invalid Lot Size or Price Band." });
                return;
              }
              const isDup = state.ipos.some(
                (i) => String(i.ipoName || "").toLowerCase() === mapped.ipoName.toLowerCase()
              );
              if (isDup) {
                issues.push({ row: index + 2, status: "Duplicate", message: `Duplicate IPO "${mapped.ipoName}" skipped.` });
                return;
              }
              validRows.push({
                ...mapped,
                lotSize: lot,
                priceBandMin: pmin,
                priceBandMax: pmax
              });
            }
          });

          previewResult = { validRows, issues };
          renderImportWorkspace();
        }
      },
      "Validate & Preview Import"
    );

    importHost.append(mappingGrid, el("div", { class: "button-row" }, validatePreviewBtn));

    if (previewResult) {
      const confirmImportBtn = el(
        "button",
        {
          type: "button",
          class: "btn btn-primary",
          disabled: previewResult.validRows.length === 0,
          onClick: async () => {
            if (
              targetEntity === "customers" &&
              previewResult.validRows.some((r) => r.pan || r.aadhaar)
            ) {
              const ok = await ensureVaultUnlocked();
              if (!ok) return;
            }
            confirmImportBtn.disabled = true;
            try {
              let imported = 0;
              for (const row of previewResult.validRows) {
                if (targetEntity === "customers") {
                  await saveCustomer(row);
                } else {
                  await saveIpoMaster(row);
                }
                imported += 1;
              }
              await recordAuditEvent({
                action: "EXCEL_IMPORT",
                entityType: targetEntity,
                summary: `Imported ${imported} ${targetEntity} record(s) from workbook (${previewResult.issues.length} skipped/errors).`
              });
              showExportMsg("success", `Imported ${imported} new ${targetEntity} record(s). Existing records were preserved.`);
              parsedWorkbook = null;
              previewResult = null;
              renderImportWorkspace();
            } catch (err) {
              confirmImportBtn.disabled = false;
              showExportMsg("error", err?.message || "Import failed.");
            }
          }
        },
        createIcon("upload", 15),
        `Confirm Import (${previewResult.validRows.length} New Record(s))`
      );

      importHost.append(
        el(
          "div",
          { class: "import-preview-summary" },
          statusBadge(`${previewResult.validRows.length} Valid New`, "success"),
          statusBadge(`${previewResult.issues.filter((i) => i.status === "Duplicate").length} Duplicates Skipped`, "warning"),
          statusBadge(`${previewResult.issues.filter((i) => i.status === "Error").length} Validation Errors`, "error")
        ),
        ...(previewResult.issues.length
          ? [
              createDataTable({
                id: "import-issues-table",
                caption: "Excel import validation and duplicate report",
                rows: previewResult.issues,
                pageSize: 8,
                columns: [
                  { key: "row", label: "Row #", type: "number" },
                  { key: "status", label: "Result", render: (r) => statusBadge(r.status, r.status === "Duplicate" ? "warning" : "error") },
                  { key: "message", label: "Details" }
                ]
              })
            ]
          : []),
        el("div", { class: "button-row" }, confirmImportBtn)
      );
    }
  }

  renderImportWorkspace();

  container.replaceChildren(
    createPageHeader({
      eyebrow: "Analytics & Workbooks",
      title: "Reports & Excel Management",
      subtitle: "Export financial reports to Excel, run authorized sensitive exports, and import existing workbooks safely."
    }),
    exportFeedback,
    el(
      "section",
      { class: "dash-card" },
      el(
        "div",
        { class: "card-head" },
        el("h2", {}, "Excel Exports"),
        el("label", { class: "checkbox-label", for: "rep-unmasked-check" }, unmaskedExportCheckbox, el("span", {}, "Include unmasked sensitive identifiers (requires Encryption Vault)"))
      ),
      el(
        "div",
        { class: "export-buttons-grid" },
        el(
          "button",
          {
            type: "button",
            class: "btn btn-secondary",
            onClick: () =>
              runExport(async () => {
                const unmasked = unmaskedExportCheckbox.checked;
                if (unmasked) {
                  const ok = await ensureVaultUnlocked();
                  if (!ok) throw new Error("Authorization cancelled.");
                }
                const rows = await buildCustomerExportRows(state.customers, unmasked);
                await exportDatasetToExcel({ filenameBase: "equitty-customers", sheetName: "Customers", rows, sensitive: unmasked });
              })
          },
          createIcon("download", 15),
          "Export Customers"
        ),
        el(
          "button",
          {
            type: "button",
            class: "btn btn-secondary",
            onClick: () =>
              runExport(async () => {
                const unmasked = unmaskedExportCheckbox.checked;
                if (unmasked) {
                  const ok = await ensureVaultUnlocked();
                  if (!ok) throw new Error("Authorization cancelled.");
                }
                const rows = await buildBankExportRows(state.bankAccounts, unmasked);
                await exportDatasetToExcel({ filenameBase: "equitty-bank-accounts", sheetName: "Bank Accounts", rows, sensitive: unmasked });
              })
          },
          createIcon("download", 15),
          "Export Bank Accounts"
        ),
        el(
          "button",
          {
            type: "button",
            class: "btn btn-secondary",
            onClick: () =>
              runExport(() =>
                exportDatasetToExcel({
                  filenameBase: "equitty-ipo-transactions",
                  sheetName: "IPO Transactions",
                  rows: state.ipoTransactions.map((t) => ({
                    "Tx ID": t.txCode,
                    Date: t.transactionDate,
                    Customer: t.customerName,
                    IPO: t.ipoName,
                    "Trading Account": t.tradingAccountLabel,
                    Type: t.transactionType,
                    Quantity: t.quantity,
                    Price: t.pricePerShare,
                    Gross: t.grossAmount,
                    Brokerage: t.brokerage,
                    "Other Charges": t.otherCharges,
                    "Net Amount": t.netAmount,
                    Status: t.settlementStatus,
                    Remarks: t.remarks
                  }))
                })
              )
          },
          createIcon("download", 15),
          "Export IPO Transactions"
        ),
        el(
          "button",
          {
            type: "button",
            class: "btn btn-secondary",
            onClick: () =>
              runExport(() =>
                exportDatasetToExcel({
                  filenameBase: "equitty-trading-ledgers",
                  sheetName: "Trading Ledger",
                  rows: dateTxRows
                })
              )
          },
          createIcon("download", 15),
          "Export Trading Ledgers"
        ),
        el(
          "button",
          {
            type: "button",
            class: "btn btn-secondary",
            onClick: () =>
              runExport(() =>
                exportDatasetToExcel({
                  filenameBase: "equitty-fixed-deposits",
                  sheetName: "Fixed Deposits",
                  rows: state.fixedDeposits.map((f) => ({
                    "FD Number": f.fdNumber,
                    Customer: f.customerName,
                    Bank: f.bankName,
                    Principal: f.principalAmount,
                    Rate: f.interestRate,
                    "Start Date": f.startDate,
                    "Maturity Date": f.maturityDate,
                    "Maturity Amount": f.maturityAmount,
                    "Estimated Interest": f.expectedInterest,
                    Status: f.status
                  }))
                })
              )
          },
          createIcon("download", 15),
          "Export Fixed Deposits"
        ),
        el(
          "button",
          {
            type: "button",
            class: "btn btn-secondary",
            onClick: () =>
              runExport(() =>
                exportDatasetToExcel({
                  filenameBase: "equitty-mutual-funds",
                  sheetName: "Mutual Funds",
                  rows: state.mutualFunds.map((m) => ({
                    Customer: m.customerName,
                    AMC: m.amcName,
                    Scheme: m.schemeName,
                    Folio: m.folioNumber,
                    Type: m.investmentType,
                    "Investment Date": m.investmentDate,
                    Invested: m.investedAmount,
                    "Current Units": m.currentUnits,
                    "Manual Valuation": m.manualValuation ?? "",
                    Redeemed: m.redemptionAmount || 0,
                    Status: m.status
                  }))
                })
              )
          },
          createIcon("download", 15),
          "Export Mutual Funds"
        )
      )
    ),
    el(
      "section",
      { class: "dash-card" },
      el(
        "div",
        { class: "card-head" },
        el("h2", {}, "Customer-Wise Financial Report"),
        el(
          "button",
          {
            type: "button",
            class: "btn btn-secondary btn-sm",
            onClick: () =>
              runExport(() =>
                exportDatasetToExcel({
                  filenameBase: "equitty-customer-financial-summary",
                  sheetName: "Customer Summary",
                  rows: customerSummaryRows
                })
              )
          },
          createIcon("download", 14),
          "Export Summary"
        )
      ),
      createDataTable({
        id: "rep-customer-summary",
        caption: "Customer-wise financial report",
        rows: customerSummaryRows,
        columns: [
          { key: "customerCode", label: "Customer ID", render: (r) => el("code", {}, r.customerCode) },
          { key: "customerName", label: "Customer" },
          { key: "bankCount", label: "Banks", type: "number", align: "right" },
          { key: "tradingBal", label: "Trading Bal", type: "number", align: "right", render: (r) => formatInr(r.tradingBal) },
          { key: "ipoApplied", label: "IPO Applied", type: "number", align: "right", render: (r) => formatInr(r.ipoApplied) },
          { key: "fdPrincipal", label: "FD Principal", type: "number", align: "right", render: (r) => formatInr(r.fdPrincipal) },
          { key: "mfInvested", label: "MF Invested", type: "number", align: "right", render: (r) => formatInr(r.mfInvested) }
        ]
      })
    ),
    el(
      "section",
      { class: "dash-card" },
      el(
        "div",
        { class: "card-head" },
        el("h2", {}, "Date-Wise Transaction Report"),
        el(
          "div",
          { class: "toolbar-filters" },
          el("input", {
            type: "date",
            value: reportFrom,
            "aria-label": "Report start date",
            onChange: (e) => {
              container.dataset.repFrom = e.target.value;
              renderReportsView(container, state);
            }
          }),
          el("input", {
            type: "date",
            value: reportTo,
            "aria-label": "Report end date",
            onChange: (e) => {
              container.dataset.repTo = e.target.value;
              renderReportsView(container, state);
            }
          }),
          el(
            "button",
            {
              type: "button",
              class: "btn btn-secondary btn-sm",
              onClick: () =>
                runExport(() =>
                  exportDatasetToExcel({
                    filenameBase: "equitty-date-wise-transactions",
                    sheetName: "Date Transactions",
                    rows: dateTxRows
                  })
                )
            },
            createIcon("download", 14),
            "Export Date Report"
          )
        )
      ),
      createDataTable({
        id: "rep-date-tx",
        caption: "Date-wise transaction report",
        rows: dateTxRows,
        initialSortKey: "date",
        initialSortDir: "descending",
        columns: [
          { key: "date", label: "Date", render: (r) => formatShortDate(r.date) },
          { key: "ledgerCode", label: "ID", render: (r) => el("code", {}, r.ledgerCode) },
          { key: "customerName", label: "Customer" },
          { key: "type", label: "Type" },
          { key: "debit", label: "Debit", type: "number", align: "right", render: (r) => (r.debit > 0 ? formatInr(r.debit) : "—") },
          { key: "credit", label: "Credit", type: "number", align: "right", render: (r) => (r.credit > 0 ? formatInr(r.credit) : "—") },
          { key: "balanceAfter", label: "Balance", type: "number", align: "right", render: (r) => formatInr(r.balanceAfter) }
        ]
      })
    ),
    el(
      "section",
      { class: "dash-card" },
      el(
        "div",
        { class: "card-head" },
        el("div", {}, el("h2", {}, "Excel Workbook Importer"), el("p", { class: "card-intro" }, "Map workbook columns, preview validation & duplicate checks, and confirm before importing. Existing records are never overwritten."))
      ),
      importHost
    )
  );
}
