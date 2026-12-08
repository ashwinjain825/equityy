/**
 * Excel (.xlsx / .csv) Import & Export service.
 * Lazy-loads SheetJS ESM when available, with a zero-dependency CSV fallback.
 */

import { recordAuditEvent } from "/js/services/audit-service.js";
import { decryptSensitiveValue, isVaultUnlocked } from "/js/services/crypto-vault.js";

let xlsxPromise = null;

async function getXlsx() {
  if (!xlsxPromise) {
    xlsxPromise = import("https://cdn.sheetjs.com/xlsx-0.20.3/package/xlsx.mjs").catch(() => null);
  }
  return xlsxPromise;
}

function csvEscape(val) {
  const s = val === null || val === undefined ? "" : String(val);
  if (/[",\n\r]/.test(s)) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

function downloadBlob(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export async function exportDatasetToExcel({ filenameBase, sheetName, rows, sensitive = false }) {
  if (sensitive && !isVaultUnlocked()) {
    throw new Error("Unlock your Encryption Vault before exporting sensitive records.");
  }

  const safeRows = rows.length ? rows : [{ Message: "No records match the selected filters." }];
  const XLSX = await getXlsx();

  if (XLSX) {
    const wb = XLSX.utils.book_new();
    const ws = XLSX.utils.json_to_sheet(safeRows);
    XLSX.utils.book_append_sheet(wb, ws, String(sheetName || "Report").slice(0, 31));
    const buffer = XLSX.write(wb, { bookType: "xlsx", type: "array" });
    downloadBlob(
      new Blob([buffer], {
        type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
      }),
      `${filenameBase}.xlsx`
    );
  } else {
    const headers = Object.keys(safeRows[0]);
    const csvLines = [
      headers.map(csvEscape).join(","),
      ...safeRows.map((row) => headers.map((h) => csvEscape(row[h])).join(","))
    ];
    downloadBlob(new Blob([csvLines.join("\r\n")], { type: "text/csv;charset=utf-8;" }), `${filenameBase}.csv`);
  }

  await recordAuditEvent({
    action: "EXCEL_EXPORT",
    entityType: "report",
    summary: `Exported ${rows.length} rows to ${filenameBase}${sensitive ? " (authorized sensitive export)" : ""}.`
  });
}

export async function buildCustomerExportRows(customers, includeUnmasked) {
  const rows = [];
  for (const c of customers) {
    let aadhaar = c.aadhaarMasked || "";
    let pan = c.panMasked || "";
    if (includeUnmasked) {
      if (c.aadhaarEnc) aadhaar = await decryptSensitiveValue(c.aadhaarEnc);
      if (c.panEnc) pan = await decryptSensitiveValue(c.panEnc);
    }
    rows.push({
      "Customer ID": c.customerCode || "",
      "Full Name": c.fullName || "",
      "Display Name": c.displayName || "",
      "Date of Birth": c.dateOfBirth || "",
      Age: c.age ?? "",
      Aadhaar: aadhaar,
      PAN: pan,
      Mobile: c.mobile || "",
      Email: c.email || "",
      Address: c.address || "",
      Status: c.status || "active"
    });
  }
  return rows;
}

export async function buildBankExportRows(bankAccounts, includeUnmasked) {
  const rows = [];
  for (const b of bankAccounts) {
    let acctNo = b.accountNumberMasked || "";
    if (includeUnmasked && b.accountNumberEnc) {
      acctNo = await decryptSensitiveValue(b.accountNumberEnc);
    }
    rows.push({
      "Bank Account ID": b.bankAccountCode || "",
      Customer: b.customerName || "",
      "Bank Name": b.bankName || "",
      "Account Holder": b.accountHolderName || "",
      "Account Number": acctNo,
      "IFSC Code": b.ifscCode || "",
      "Bank Customer ID": b.bankCustomerId || "",
      "Linked Mobile": b.linkedMobile || "",
      Branch: b.branchName || "",
      "Account Type": b.accountType || "",
      Status: b.status || "active"
    });
  }
  return rows;
}

export function parseCsvText(text) {
  const firstLine = String(text || "").split(/\r?\n/, 1)[0] || "";
  const delimiter = firstLine.includes("\t") && !firstLine.includes(",") ? "\t" : ",";
  const rows = [];
  let row = [];
  let cell = "";
  let inQuotes = false;

  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    const next = text[i + 1];
    if (inQuotes) {
      if (ch === '"' && next === '"') {
        cell += '"';
        i += 1;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        cell += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === delimiter) {
      row.push(cell);
      cell = "";
    } else if (ch === "\r" && next === "\n") {
      row.push(cell);
      rows.push(row);
      row = [];
      cell = "";
      i += 1;
    } else if (ch === "\n") {
      row.push(cell);
      rows.push(row);
      row = [];
      cell = "";
    } else {
      cell += ch;
    }
  }
  if (cell.length > 0 || row.length > 0) {
    row.push(cell);
    rows.push(row);
  }
  if (rows.length === 0) return { headers: [], records: [] };
  const headers = rows[0].map((h) => String(h || "").trim()).filter(Boolean);
  const records = rows.slice(1).filter((r) => r.some((v) => String(v || "").trim() !== "")).map((r) => {
    const obj = {};
    headers.forEach((h, idx) => {
      obj[h] = String(r[idx] ?? "").trim();
    });
    return obj;
  });
  return { headers, records };
}

export function parseCsvWorkbookText(text) {
  const parsed = parseCsvText(String(text || "").trim());
  if (!parsed.headers.length || !parsed.records.length) {
    throw new Error("CSV text must include a header row and at least one data row.");
  }
  return {
    sheetName: "Pasted CSV",
    headers: parsed.headers,
    records: parsed.records
  };
}

export async function parseWorkbookFile(file) {
  const name = String(file?.name || "").toLowerCase();
  const XLSX = await getXlsx();

  if (XLSX && !name.endsWith(".csv")) {
    const data = await file.arrayBuffer();
    const workbook = XLSX.read(data, { type: "array" });
    const firstSheetName = workbook.SheetNames[0];
    if (!firstSheetName) {
      throw new Error("The workbook contains no sheets.");
    }
    const ws = workbook.Sheets[firstSheetName];
    const rawRows = XLSX.utils.sheet_to_json(ws, { defval: "" });
    const headers = rawRows.length ? Object.keys(rawRows[0]).map((k) => String(k).trim()) : [];
    return {
      sheetName: firstSheetName,
      headers,
      records: rawRows
    };
  }

  const text = await file.text();
  const parsed = parseCsvText(text);
  return {
    sheetName: "CSV",
    headers: parsed.headers,
    records: parsed.records
  };
}
