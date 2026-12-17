/**
 * Reports & Excel Workbook Import / Export Center (Phase 5).
 * Supports authorized Excel exports, customer-wise & date-wise reports,
 * and column-mapped Excel imports with validation, duplicate detection, and preview.
 */

import { createIcon } from "/js/icons.js";
import { recordAuditEvent } from "/js/services/audit-service.js";
import { runBackgroundTask } from "/js/services/background-tasks.js";
import {
  buildBankExportRows,
  buildCustomerExportRows,
  exportDatasetToExcel,
  parseCsvWorkbookText,
  parseWorkbookFile
} from "/js/services/excel-service.js";
import { isVaultUnlocked, maskBankAccount } from "/js/services/crypto-vault.js";
import {
  saveBankAccount,
  saveCardMetadata,
  saveCustomer,
  saveIpoMaster,
  saveIpoTransaction,
  saveTradingAccount
} from "/js/services/portfolio-store.js";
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
  isValidIfsc,
  isValidLastFourDigits,
  isValidMobile,
  isValidPan,
  normalizeAadhaar,
  normalizeIfsc,
  normalizePan,
  roundCurrency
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
  bankAccounts: {
    label: "Bank Accounts (bank.csv)",
    fields: [
      { key: "customerRef", label: "Original Customer ID / CUST Code", required: true },
      { key: "bankName", label: "Bank Name", required: true },
      { key: "accountNumber", label: "Account Number", required: true },
      { key: "ifscCode", label: "IFSC Code", required: true },
      { key: "branchName", label: "Branch Name", required: false },
      { key: "bankCustomerId", label: "Bank Customer ID / CIF", required: false },
      { key: "linkedMobile", label: "Linked Mobile Number", required: false },
      { key: "accountHolderName", label: "Account Holder Name (defaults to Customer)", required: false },
      { key: "accountType", label: "Account Type (Savings/Current/NRE/NRO)", required: false },
      { key: "notes", label: "Notes", required: false }
    ]
  },
  tradingAccounts: {
    label: "Trading / Demat Accounts (demate.csv)",
    fields: [
      { key: "customerRef", label: "Original Customer ID / CUST Code", required: true },
      { key: "brokerName", label: "Broker / DP Name", required: true },
      { key: "tradingCode", label: "Trading Code / Client ID", required: false },
      { key: "dematNumber", label: "Demat / BO ID", required: true },
      { key: "depository", label: "Depository (CDSL / NSDL)", required: false },
      { key: "accountHolderName", label: "Account Holder Name (defaults to Customer)", required: false },
      { key: "linkedMobile", label: "Linked Mobile (defaults to Customer)", required: false },
      { key: "linkedEmail", label: "Linked Email (defaults to Customer)", required: false },
      { key: "openingBalance", label: "Opening Balance (INR)", required: false },
      { key: "notes", label: "Notes", required: false }
    ]
  },
  cards: {
    label: "Cards Metadata (card.csv)",
    fields: [
      { key: "customerRef", label: "Original Customer ID / CUST Code", required: true },
      { key: "issuerBank", label: "Issuer Bank", required: true },
      { key: "cardNumberOrLast4", label: "Card Number or Last 4 Digits", required: true },
      { key: "expiryCombined", label: "Expiry (MM/YY or MM/YYYY)", required: false },
      { key: "expiryMonth", label: "Expiry Month (1–12)", required: false },
      { key: "expiryYear", label: "Expiry Year (YYYY)", required: false },
      { key: "cardName", label: "Card Name / Label", required: false },
      { key: "cardholderName", label: "Cardholder Name (defaults to Customer)", required: false },
      { key: "cardNetwork", label: "Card Network (Visa/Mastercard/RuPay/Amex/Diners)", required: false },
      { key: "cardType", label: "Card Type (Debit/Credit)", required: false },
      { key: "notes", label: "Notes", required: false }
    ]
  },
  ipoTransactions: {
    label: "IPO Buy & Sell Trades (Splits Buy + Sell)",
    fields: [
      { key: "customerRef", label: "Customer ID / Name (optional if Default set)", required: false },
      { key: "ipoName", label: "IPO Name", required: true },
      { key: "tradingRef", label: "Trading / Client Code (optional)", required: false },
      { key: "buyDate", label: "Buy Date (YYYY-MM-DD or 12-Apr-24)", required: false },
      { key: "buyPrice", label: "Buy Price", required: false },
      { key: "buyQty", label: "Buy Qty", required: false },
      { key: "buyAmount", label: "Buy Amount (fallback if Price omitted)", required: false },
      { key: "sellDate", label: "Sell Date (YYYY-MM-DD or 30-Apr-24)", required: false },
      { key: "sellPrice", label: "Sell Price", required: false },
      { key: "sellQty", label: "Sell Qty", required: false },
      { key: "sellAmount", label: "Sell Amount (fallback if Price omitted)", required: false },
      { key: "brokerage", label: "Brokerage / Other Charges", required: false },
      { key: "remarks", label: "Remarks / Notes", required: false }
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

const MONTH_ABBR = {
  jan: "01", feb: "02", mar: "03", apr: "04", may: "05", jun: "06",
  jul: "07", aug: "08", sep: "09", oct: "10", nov: "11", dec: "12"
};

function parseFlexibleCalendarDate(value) {
  const raw = String(value ?? "").trim();
  if (!raw || ["-", "--", "0", "00"].includes(raw)) return "";

  if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) {
    return calculateAgeFromDob(raw) !== null ? raw : "";
  }

  // Excel serial number (e.g. 45394 -> 2024-04-12)
  if (/^\d{5}(\.\d+)?$/.test(raw)) {
    const serial = Math.floor(Number(raw));
    if (serial >= 20000 && serial <= 80000) {
      const dt = new Date(Date.UTC(1899, 11, 30) + serial * 86400000);
      const iso = dt.toISOString().slice(0, 10);
      return calculateAgeFromDob(iso) !== null ? iso : "";
    }
  }

  // DD-MMM-YY or DD-MMM-YYYY (e.g. 12-Apr-24, 30-Apr-2024)
  const monMatch = /^(\d{1,2})[\s\-\/]([A-Za-z]{3,9})[\s\-\/](\d{2,4})$/.exec(raw);
  if (monMatch) {
    const day = monMatch[1].padStart(2, "0");
    const month = MONTH_ABBR[monMatch[2].slice(0, 3).toLowerCase()];
    const rawY = Number(monMatch[3]);
    const year = monMatch[3].length === 2 ? String(rawY >= 70 ? 1900 + rawY : 2000 + rawY) : String(rawY);
    if (month) {
      const iso = `${year}-${month}-${day}`;
      return calculateAgeFromDob(iso) !== null ? iso : "";
    }
  }

  // DD/MM/YYYY or DD-MM-YYYY or DD/MM/YY
  const numMatch = /^(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{2,4})$/.exec(raw);
  if (numMatch) {
    const day = numMatch[1].padStart(2, "0");
    const month = numMatch[2].padStart(2, "0");
    const rawY = Number(numMatch[3]);
    const year = numMatch[3].length === 2 ? String(rawY >= 70 ? 1900 + rawY : 2000 + rawY) : String(rawY);
    const iso = `${year}-${month}-${day}`;
    return calculateAgeFromDob(iso) !== null ? iso : "";
  }

  return "";
}

function parseMoneyValue(value) {
  const s = String(value ?? "").replace(/[₹$,\s]/g, "").replace(/^rs\.?/i, "").trim();
  if (!s || ["-", "--", "na", "n/a"].includes(s.toLowerCase())) return 0;
  const num = Number(s);
  return Number.isFinite(num) ? roundCurrency(num) : NaN;
}

function resolveTradingAccountForTrade(customer, tradingRef, defaultTradingId, tradingAccounts) {
  const custAccounts = tradingAccounts.filter((t) => t.customerId === customer.id && t.status !== "archived");
  const allCustAccounts = custAccounts.length ? custAccounts : tradingAccounts.filter((t) => t.customerId === customer.id);
  if (!allCustAccounts.length) return null;

  const ref = cleanOptionalText(tradingRef);
  if (ref) {
    const lower = ref.toLowerCase();
    const upper = ref.toUpperCase();
    const matched = allCustAccounts.find(
      (t) =>
        t.id === ref ||
        String(t.tradingCode || "").toUpperCase() === upper ||
        String(t.dematNumber || "").toUpperCase() === upper ||
        String(t.tradingAccountCode || "").toUpperCase() === upper ||
        String(t.brokerName || "").trim().toLowerCase() === lower
    );
    if (matched) return matched;
    return null;
  }

  if (defaultTradingId) {
    const chosen = allCustAccounts.find((t) => t.id === defaultTradingId);
    if (chosen) return chosen;
  }
  return allCustAccounts[0];
}

function cleanOptionalText(val) {
  const s = String(val ?? "").trim();
  if (!s || ["-", "--", "0", "00", "undefined", "null", "na", "n/a"].includes(s.toLowerCase())) {
    return "";
  }
  return s;
}

function resolveCustomerByRef(refValue, customers) {
  const raw = String(refValue ?? "").trim();
  if (!raw) return null;

  if (/^\d+$/.test(raw)) {
    const num = Number(raw);
    const padded = `CUST-${String(num).padStart(4, "0")}`;
    return (
      customers.find(
        (c) => String(c.customerCode || "").toUpperCase() === padded || Number(c.sortOrder) === num
      ) || null
    );
  }

  const custMatch = /^CUST-?(\d+)$/i.exec(raw);
  if (custMatch) {
    const num = Number(custMatch[1]);
    const padded = `CUST-${String(num).padStart(4, "0")}`;
    return (
      customers.find(
        (c) => String(c.customerCode || "").toUpperCase() === padded || Number(c.sortOrder) === num
      ) || null
    );
  }

  const lower = raw.toLowerCase();
  const upper = raw.toUpperCase();
  return (
    customers.find(
      (c) =>
        c.id === raw ||
        String(c.customerCode || "").toUpperCase() === upper ||
        String(c.fullName || "").trim().toLowerCase() === lower ||
        String(c.displayName || "").trim().toLowerCase() === lower
    ) || null
  );
}

function parseCardExpiry(mapped) {
  let month = Number(String(mapped.expiryMonth || "").trim());
  let year = Number(String(mapped.expiryYear || "").trim());
  const combined = String(mapped.expiryCombined || "").trim();

  if ((!month || !year) && combined) {
    const mY = /^(\d{1,2})\s*[\/\-]\s*(\d{2,4})$/.exec(combined);
    const yM = /^(\d{4})\s*[\/\-]\s*(\d{1,2})$/.exec(combined);
    if (mY) {
      month = Number(mY[1]);
      year = Number(mY[2].length === 2 ? `20${mY[2]}` : mY[2]);
    } else if (yM) {
      year = Number(yM[1]);
      month = Number(yM[2]);
    }
  } else if (year > 0 && year < 100) {
    year += 2000;
  }

  if (!Number.isInteger(month) || month < 1 || month > 12) return null;
  if (!Number.isInteger(year) || year < 2000 || year > 2099) return null;
  return { expiryMonth: month, expiryYear: year };
}

function inferCardNetwork(networkText, digits) {
  const lower = String(networkText || "").toLowerCase();
  if (lower.includes("visa")) return "Visa";
  if (lower.includes("master")) return "Mastercard";
  if (lower.includes("rupay")) return "RuPay";
  if (lower.includes("amex") || lower.includes("american")) return "Amex";
  if (lower.includes("diner")) return "Diners";
  if (digits.length >= 12) {
    if (digits.startsWith("4")) return "Visa";
    if (/^(5[1-5]|222[1-9]|22[3-9]|2[3-6]|27[01]|2720)/.test(digits)) return "Mastercard";
    if (/^(60|65|81|82|508)/.test(digits)) return "RuPay";
    if (/^(34|37)/.test(digits)) return "Amex";
    if (/^(30|36|38)/.test(digits)) return "Diners";
  }
  return "Other";
}

function validateImportRow(targetEntity, mapped, rowNumber, state, seenKeys, importOptions = {}) {
  if (targetEntity === "customers") {
    if (!mapped.fullName) return { status: "Error", message: "Missing required Full Name." };

    let formattedCode = "";
    let sortOrder = rowNumber - 2;
    if (mapped.customerCode !== "") {
      if (/^\d+$/.test(mapped.customerCode)) {
        const num = Number(mapped.customerCode);
        sortOrder = num;
        formattedCode = `CUST-${String(num).padStart(4, "0")}`;
      } else {
        formattedCode = mapped.customerCode.toUpperCase().slice(0, 30);
      }
    }

    let cleanDob = mapped.dateOfBirth;
    if (!cleanDob || cleanDob === "0000-00-00") {
      cleanDob = "";
    } else if (calculateAgeFromDob(cleanDob) === null) {
      return { status: "Error", message: `Invalid DOB "${mapped.dateOfBirth}". Use YYYY-MM-DD.` };
    }

    const rawAadhaar = mapped.aadhaar === "0" ? "" : normalizeAadhaar(mapped.aadhaar);
    const rawPan = mapped.pan === "0" ? "" : normalizePan(mapped.pan);
    if (rawPan && !isValidPan(rawPan)) {
      return { status: "Error", message: `Invalid PAN format "${mapped.pan}".` };
    }
    if (rawAadhaar && !isValidAadhaar(rawAadhaar)) {
      return { status: "Error", message: "Aadhaar must be 12 digits." };
    }

    const cleanEmail = isValidEmailStrict(mapped.email) ? mapped.email.toLowerCase() : "";
    const mobCandidate = cleanOptionalText(mapped.mobile);
    const cleanMobile = mobCandidate && isValidMobile(mobCandidate) ? mobCandidate : "";
    const normMobile = cleanMobile.replace(/\s+/g, "");

    const isDup =
      (formattedCode && seenKeys.has(formattedCode)) ||
      state.customers.some(
        (c) =>
          (formattedCode && String(c.customerCode || "").toUpperCase() === formattedCode) ||
          (normMobile &&
            String(c.mobile || "").replace(/\s+/g, "") === normMobile &&
            String(c.fullName || "").toLowerCase() === mapped.fullName.toLowerCase())
      );
    if (isDup) {
      return { status: "Duplicate", message: `Duplicate customer "${mapped.fullName}" (${formattedCode || cleanMobile}) skipped.` };
    }
    if (formattedCode) seenKeys.add(formattedCode);

    return {
      status: "Valid",
      payload: {
        customerCode: formattedCode,
        sortOrder,
        fullName: mapped.fullName,
        displayName: (mapped.displayName || mapped.fullName).slice(0, 50),
        dateOfBirth: cleanDob,
        mobile: cleanMobile,
        email: cleanEmail,
        pan: rawPan,
        aadhaar: rawAadhaar,
        address: mapped.address,
        notes: mapped.notes
      }
    };
  }

  if (targetEntity === "bankAccounts") {
    const customer = resolveCustomerByRef(mapped.customerRef, state.customers);
    if (!customer) {
      return { status: "Error", message: `No matching customer found for ID "${mapped.customerRef || "(empty)"}". Import Customers first.` };
    }
    const bankName = String(mapped.bankName || "").trim();
    if (!bankName) return { status: "Error", message: "Missing Bank Name." };

    const rawAcct = String(mapped.accountNumber || "").trim().replace(/\s+/g, "");
    if (rawAcct.length < 6 || rawAcct.length > 26) {
      return { status: "Error", message: `Invalid account number length for "${bankName}" (need 6–26 chars).` };
    }

    const ifscCode = normalizeIfsc(mapped.ifscCode);
    if (!isValidIfsc(ifscCode)) {
      return { status: "Error", message: `Invalid IFSC "${mapped.ifscCode || ""}" (expected 11 chars, e.g. PUNB0606700).` };
    }

    const maskedAcct = maskBankAccount(rawAcct);
    const dedupKey = `${customer.id}|${ifscCode}|${maskedAcct}`;
    const isDup =
      seenKeys.has(dedupKey) ||
      state.bankAccounts.some(
        (b) => b.customerId === customer.id && b.ifscCode === ifscCode && b.accountNumberMasked === maskedAcct
      );
    if (isDup) {
      return { status: "Duplicate", message: `Duplicate bank account ${bankName} (${maskedAcct}) for ${customer.customerCode} skipped.` };
    }
    seenKeys.add(dedupKey);

    const mob = cleanOptionalText(mapped.linkedMobile) || cleanOptionalText(customer.mobile);
    const typeNorm = ["Savings", "Current", "NRE", "NRO", "Other"].find(
      (t) => t.toLowerCase() === String(mapped.accountType || "").trim().toLowerCase()
    );

    return {
      status: "Valid",
      payload: {
        customerId: customer.id,
        bankName: bankName.slice(0, 100),
        accountHolderName: (cleanOptionalText(mapped.accountHolderName) || customer.fullName || customer.displayName).slice(0, 100),
        accountNumber: rawAcct,
        ifscCode,
        branchName: cleanOptionalText(mapped.branchName).slice(0, 100),
        bankCustomerId: cleanOptionalText(mapped.bankCustomerId).slice(0, 40),
        linkedMobile: mob.slice(0, 20),
        accountType: typeNorm || "Savings",
        notes: cleanOptionalText(mapped.notes).slice(0, 500)
      }
    };
  }

  if (targetEntity === "tradingAccounts") {
    const customer = resolveCustomerByRef(mapped.customerRef, state.customers);
    if (!customer) {
      return { status: "Error", message: `No matching customer found for ID "${mapped.customerRef || "(empty)"}".` };
    }
    const brokerName = cleanOptionalText(mapped.brokerName);
    if (!brokerName) return { status: "Error", message: "Missing Broker / DP Name." };

    const dematNumber = cleanOptionalText(mapped.dematNumber) || cleanOptionalText(mapped.tradingCode);
    const tradingCode = (cleanOptionalText(mapped.tradingCode) || dematNumber).toUpperCase();
    if (!dematNumber || !tradingCode) {
      return { status: "Error", message: `Missing Demat / Trading ID for ${brokerName}.` };
    }

    const dedupKey = `${customer.id}|${tradingCode}|${dematNumber.toUpperCase()}`;
    const isDup =
      seenKeys.has(dedupKey) ||
      state.tradingAccounts.some(
        (t) =>
          t.customerId === customer.id &&
          String(t.tradingCode || "").toUpperCase() === tradingCode &&
          String(t.dematNumber || "").toUpperCase() === dematNumber.toUpperCase()
      );
    if (isDup) {
      return { status: "Duplicate", message: `Duplicate demat account ${brokerName} (${dematNumber}) for ${customer.customerCode} skipped.` };
    }
    seenKeys.add(dedupKey);

    const depUpper = String(mapped.depository || "").trim().toUpperCase();
    const depository = depUpper === "NSDL" || dematNumber.toUpperCase().startsWith("IN") ? "NSDL" : "CDSL";
    const mob = cleanOptionalText(mapped.linkedMobile) || cleanOptionalText(customer.mobile);
    const rawEmail = cleanOptionalText(mapped.linkedEmail) || cleanOptionalText(customer.email);
    const linkedEmail = isValidEmailStrict(rawEmail) ? rawEmail.toLowerCase() : "";
    const openingBalance = roundCurrency(String(mapped.openingBalance || "0").replace(/[₹,\s]/g, ""));
    if (openingBalance < 0) return { status: "Error", message: "Opening balance cannot be negative." };

    return {
      status: "Valid",
      payload: {
        customerId: customer.id,
        brokerName: brokerName.slice(0, 80),
        tradingCode: tradingCode.slice(0, 40),
        dematNumber: dematNumber.slice(0, 30),
        depository,
        accountHolderName: (cleanOptionalText(mapped.accountHolderName) || customer.fullName || customer.displayName).slice(0, 100),
        linkedMobile: mob.slice(0, 20),
        linkedEmail,
        openingBalance,
        notes: cleanOptionalText(mapped.notes).slice(0, 500)
      }
    };
  }

  if (targetEntity === "cards") {
    const customer = resolveCustomerByRef(mapped.customerRef, state.customers);
    if (!customer) {
      return { status: "Error", message: `No matching customer found for ID "${mapped.customerRef || "(empty)"}".` };
    }
    const issuerBank = cleanOptionalText(mapped.issuerBank);
    if (!issuerBank) return { status: "Error", message: "Missing Issuer Bank." };

    const rawDigits = String(mapped.cardNumberOrLast4 || "").replace(/\D/g, "");
    const lastFourDigits = rawDigits.length >= 4 ? rawDigits.slice(-4) : "";
    if (!isValidLastFourDigits(lastFourDigits)) {
      return { status: "Error", message: `Invalid card number / last 4 digits for "${issuerBank}".` };
    }

    const expiry = parseCardExpiry(mapped);
    if (!expiry) {
      return { status: "Error", message: `Invalid or missing card expiry for ${issuerBank} (•••• ${lastFourDigits}). Expected MM/YY or Month + Year (2000–2099).` };
    }

    const cardType = String(mapped.cardType || "").toLowerCase().includes("credit") ? "Credit" : "Debit";
    const cardNetwork = inferCardNetwork(mapped.cardNetwork, rawDigits);
    const cardName = (cleanOptionalText(mapped.cardName) || `${issuerBank} ${cardType}`).slice(0, 80);

    const dedupKey = `${customer.id}|${lastFourDigits}|${expiry.expiryMonth}|${expiry.expiryYear}|${cardType}`;
    const isDup =
      seenKeys.has(dedupKey) ||
      state.cards.some(
        (c) =>
          c.customerId === customer.id &&
          c.lastFourDigits === lastFourDigits &&
          Number(c.expiryMonth) === expiry.expiryMonth &&
          Number(c.expiryYear) === expiry.expiryYear
      );
    if (isDup) {
      return { status: "Duplicate", message: `Duplicate card •••• ${lastFourDigits} (${issuerBank}) for ${customer.customerCode} skipped.` };
    }
    seenKeys.add(dedupKey);

    return {
      status: "Valid",
      payload: {
        customerId: customer.id,
        issuerBank: issuerBank.slice(0, 80),
        cardName,
        cardholderName: (cleanOptionalText(mapped.cardholderName) || customer.fullName || customer.displayName).slice(0, 100),
        lastFourDigits,
        expiryMonth: expiry.expiryMonth,
        expiryYear: expiry.expiryYear,
        cardNetwork,
        cardType,
        notes: cleanOptionalText(mapped.notes).slice(0, 400)
      }
    };
  }

  if (targetEntity === "ipoTransactions") {
    const customer =
      (cleanOptionalText(mapped.customerRef)
        ? resolveCustomerByRef(mapped.customerRef, state.customers)
        : state.customers.find((c) => c.id === importOptions.defaultCustomerId)) || null;
    if (!customer) {
      return { status: "Error", message: "Customer not resolved. Select a Default Customer above or map a valid Customer ID/Name column." };
    }

    const trading = resolveTradingAccountForTrade(
      customer,
      mapped.tradingRef,
      importOptions.defaultTradingId,
      state.tradingAccounts
    );
    if (!trading) {
      return {
        status: "Error",
        message: `No trading/demat account found for ${customer.displayName} (${customer.customerCode}). Import demate.csv or add a trading account first.`
      };
    }

    const ipoName = cleanOptionalText(mapped.ipoName).slice(0, 120);
    if (!ipoName) return { status: "Error", message: "Missing IPO Name." };

    const brokerageVal = parseMoneyValue(mapped.brokerage);
    if (Number.isNaN(brokerageVal) || brokerageVal < 0) {
      return { status: "Error", message: `Invalid Brokerage/Other value "${mapped.brokerage}".` };
    }

    const buyDate = parseFlexibleCalendarDate(mapped.buyDate);
    const buyQtyRaw = parseMoneyValue(mapped.buyQty);
    let buyPrice = parseMoneyValue(mapped.buyPrice);
    const buyAmount = parseMoneyValue(mapped.buyAmount);

    const sellDate = parseFlexibleCalendarDate(mapped.sellDate);
    const sellQtyRaw = parseMoneyValue(mapped.sellQty);
    let sellPrice = parseMoneyValue(mapped.sellPrice);
    const sellAmount = parseMoneyValue(mapped.sellAmount);

    const hasBuy = Boolean(buyDate || buyQtyRaw > 0 || buyPrice > 0 || buyAmount > 0);
    const hasSell = Boolean(sellDate || sellQtyRaw > 0 || sellPrice > 0 || sellAmount > 0);
    if (!hasBuy && !hasSell) {
      return { status: "Error", message: `Row for "${ipoName}" has neither Buy nor Sell details.` };
    }

    const payloads = [];
    const skippedMsgs = [];
    const baseRemarks = cleanOptionalText(mapped.remarks).slice(0, 400);

    if (hasBuy) {
      const buyQty = Math.round(buyQtyRaw);
      if ((!buyPrice || buyPrice <= 0) && buyAmount > 0 && buyQty > 0) {
        buyPrice = roundCurrency(buyAmount / buyQty);
      }
      if (!buyDate || !Number.isInteger(buyQty) || buyQty <= 0 || Number.isNaN(buyPrice) || buyPrice <= 0) {
        return {
          status: "Error",
          message: `Invalid Buy details for "${ipoName}" (need valid Buy Date, Buy Qty > 0, and Buy Price > 0).`
        };
      }
      const buyKey = `${customer.id}|${ipoName.toLowerCase()}|Buy|${buyDate}|${buyQty}|${buyPrice}`;
      const isBuyDup =
        seenKeys.has(buyKey) ||
        state.ipoTransactions.some(
          (t) =>
            t.customerId === customer.id &&
            String(t.ipoName || "").toLowerCase() === ipoName.toLowerCase() &&
            t.transactionType === "Buy" &&
            t.transactionDate === buyDate &&
            Number(t.quantity) === buyQty &&
            roundCurrency(t.pricePerShare) === buyPrice
        );
      if (isBuyDup) {
        skippedMsgs.push(`Duplicate Buy for "${ipoName}" (${buyDate})`);
      } else {
        seenKeys.add(buyKey);
        payloads.push({
          customerId: customer.id,
          tradingAccountId: trading.id,
          ipoName,
          transactionType: "Buy",
          transactionDate: buyDate,
          quantity: buyQty,
          pricePerShare: buyPrice,
          brokerage: hasSell ? 0 : brokerageVal,
          otherCharges: 0,
          settlementStatus: "Settled",
          postToLedger: Boolean(importOptions.postTradesToLedger),
          remarks: baseRemarks,
          ipoSeedDate: buyDate,
          ipoSeedPrice: buyPrice,
          ipoSeedQty: buyQty
        });
      }
    }

    if (hasSell) {
      const sellQty = Math.round(sellQtyRaw);
      if ((!sellPrice || sellPrice <= 0) && sellAmount > 0 && sellQty > 0) {
        sellPrice = roundCurrency(sellAmount / sellQty);
      }
      if (!sellDate || !Number.isInteger(sellQty) || sellQty <= 0 || Number.isNaN(sellPrice) || sellPrice <= 0) {
        return {
          status: "Error",
          message: `Invalid Sell details for "${ipoName}" (need valid Sell Date, Sell Qty > 0, and Sell Price > 0).`
        };
      }
      const sellKey = `${customer.id}|${ipoName.toLowerCase()}|Sell|${sellDate}|${sellQty}|${sellPrice}`;
      const isSellDup =
        seenKeys.has(sellKey) ||
        state.ipoTransactions.some(
          (t) =>
            t.customerId === customer.id &&
            String(t.ipoName || "").toLowerCase() === ipoName.toLowerCase() &&
            t.transactionType === "Sell" &&
            t.transactionDate === sellDate &&
            Number(t.quantity) === sellQty &&
            roundCurrency(t.pricePerShare) === sellPrice
        );
      if (isSellDup) {
        skippedMsgs.push(`Duplicate Sell for "${ipoName}" (${sellDate})`);
      } else {
        seenKeys.add(sellKey);
        payloads.push({
          customerId: customer.id,
          tradingAccountId: trading.id,
          ipoName,
          transactionType: "Sell",
          transactionDate: sellDate,
          quantity: sellQty,
          pricePerShare: sellPrice,
          brokerage: brokerageVal,
          otherCharges: 0,
          settlementStatus: "Settled",
          postToLedger: Boolean(importOptions.postTradesToLedger),
          remarks: baseRemarks,
          ipoSeedDate: buyDate || sellDate,
          ipoSeedPrice: buyPrice > 0 ? buyPrice : sellPrice,
          ipoSeedQty: payloads[0]?.quantity || sellQty
        });
      }
    }

    if (!payloads.length) {
      return { status: "Duplicate", message: `${skippedMsgs.join("; ")} skipped.` };
    }
    return { status: "Valid", payloads, warningNote: skippedMsgs.join("; ") };
  }

  // IPO Master
  if (!mapped.companyName || !mapped.ipoName || !mapped.openDate || !mapped.closeDate) {
    return { status: "Error", message: "Missing required Company, IPO Name, or dates." };
  }
  const lot = Number(mapped.lotSize);
  const pmin = Number(mapped.priceBandMin || 0);
  const pmax = Number(mapped.priceBandMax || 0);
  if (!Number.isInteger(lot) || lot <= 0 || pmax < pmin) {
    return { status: "Error", message: "Invalid Lot Size or Price Band." };
  }
  const ipoKey = mapped.ipoName.toLowerCase();
  const isDup =
    seenKeys.has(ipoKey) ||
    state.ipos.some((i) => String(i.ipoName || "").toLowerCase() === ipoKey);
  if (isDup) {
    return { status: "Duplicate", message: `Duplicate IPO "${mapped.ipoName}" skipped.` };
  }
  seenKeys.add(ipoKey);

  return {
    status: "Valid",
    payload: { ...mapped, lotSize: lot, priceBandMin: pmin, priceBandMax: pmax }
  };
}

export function renderReportsView(container, state) {
  let reportFrom = container.dataset.repFrom || "";
  let reportTo = container.dataset.repTo || "";
  let reportCust = container.dataset.repCust || "all";

  const exportFeedback = el("div", { class: "alert-banner", role: "status", "aria-live": "polite", hidden: true });
  const unmaskedExportCheckbox = el("input", {
    type: "checkbox",
    id: "rep-unmasked-check",
    checked: isVaultUnlocked()
  });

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

  function runExport(label, handler) {
    exportFeedback.hidden = true;
    runBackgroundTask({
      title: `Exporting ${label}…`,
      successMessage: `${label} exported successfully.`,
      errorMessage: `Failed to export ${label}`,
      dedupeKey: `export:${label}`,
      task: handler
    });
  }

  // Excel Importer State inside reports view
  const importHost = el("div", { class: "import-workspace" });
  let parsedWorkbook = null;
  let pastedCsvText = "";
  let targetEntity = "customers";
  let defaultTradeCustomerId = "";
  let defaultTradeAccountId = "";
  let postTradesToLedger = false;
  let columnMapping = {};
  let previewResult = null;

  function guessColumn(headers, targetKey) {
    const norm = (s) => String(s || "").toLowerCase().replace(/[^a-z0-9]/g, "");
    const safeHeaders = headers.filter((h) => !/(password|pass|pin|cvv|cvc|otp|tpin)/i.test(h));
    const aliases = {
      customerCode: ["id", "customerid", "customercode", "custcode"],
      customerRef: ["id", "customercode", "customerid", "custcode", "customerref", "custno", "customer"],
      fullName: ["name", "fullname", "customername"],
      dateOfBirth: ["dob", "dateofbirth", "birthdate"],
      mobile: ["mobile", "emailmob", "phone", "mob"],
      bankName: ["bank", "bankname"],
      branchName: ["branch", "branchname"],
      bankCustomerId: ["custid", "cif", "bankcustomerid", "bankcustid"],
      accountNumber: ["accountnumber", "acctno", "accountno", "accno"],
      ifscCode: ["ifsc", "ifsccode"],
      linkedMobile: ["bankmob", "dematmob", "mobile", "mob", "phone"],
      linkedEmail: ["email", "emailid", "dematemail"],
      accountHolderName: ["accountholder", "holdername", "holder"],
      brokerName: ["broker", "brokername", "dpname", "dp", "platform"],
      tradingCode: ["tradingcode", "clientid", "ucc", "userid", "tradingid"],
      dematNumber: ["dematnumber", "dematno", "demat", "boid", "benid", "dpid"],
      issuerBank: ["bank", "issuerbank", "bankname", "issuer"],
      cardNumberOrLast4: ["last4", "lastfour", "lastfourdigits", "cardnumber", "cardno", "number"],
      expiryCombined: ["expiry", "exp", "expdate", "expirydate", "validthru"],
      expiryMonth: ["expirymonth", "expmonth", "month", "mm"],
      expiryYear: ["expiryyear", "expyear", "year", "yy", "yyyy"],
      cardName: ["cardname", "cardlabel", "variant", "label"],
      cardholderName: ["cardholder", "holdername", "holder"],
      cardNetwork: ["network", "cardnetwork", "scheme"],
      cardType: ["cardtype", "type"],
      ipoName: ["iponame", "ipo", "stock", "companyname", "company", "share"],
      tradingRef: ["tradingcode", "tradingid", "tradingaccount", "clientid", "dematno", "dematnumber", "dematid", "brokername"],
      buyDate: ["buydate", "purchasedate", "allotmentdate"],
      buyPrice: ["buyprice", "buyrate", "allotmentprice", "costprice"],
      buyQty: ["buyqty", "buyquantity", "allottedqty", "qtybought"],
      buyAmount: ["buyamount", "buyvalue", "invested", "cost"],
      sellDate: ["selldate", "saledate", "exitdate"],
      sellPrice: ["sellprice", "sellrate", "saleprice", "exitprice"],
      sellQty: ["sellqty", "sellquantity", "qtysold"],
      sellAmount: ["sellamount", "sellvalue", "saleamount", "proceeds"],
      brokerage: ["brokerageother", "brokerage", "charges", "fees", "stt"],
      remarks: ["remarks", "notes"]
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

    const tradeOptionsPanel =
      targetEntity === "ipoTransactions"
        ? (() => {
            const availTradings = defaultTradeCustomerId
              ? state.tradingAccounts.filter((t) => t.customerId === defaultTradeCustomerId)
              : state.tradingAccounts;
            const ledgerCheck = el("input", {
              type: "checkbox",
              id: "import-trade-post-ledger",
              checked: postTradesToLedger,
              onChange: (e) => {
                postTradesToLedger = e.target.checked;
                previewResult = null;
              }
            });
            return el(
              "div",
              { class: "form-grid-2", style: "margin-bottom: 0.9rem;" },
              el(
                "div",
                { class: "field" },
                el("label", { for: "import-trade-default-cust" }, "Default Customer (for single-customer sheets)"),
                el(
                  "select",
                  {
                    id: "import-trade-default-cust",
                    onChange: (e) => {
                      defaultTradeCustomerId = e.target.value;
                      defaultTradeAccountId = "";
                      previewResult = null;
                      renderImportWorkspace();
                    }
                  },
                  el("option", { value: "", selected: !defaultTradeCustomerId }, "— Use Customer ID column from CSV —"),
                  state.customers.map((c) =>
                    el("option", { value: c.id, selected: defaultTradeCustomerId === c.id }, `${c.customerCode} · ${c.displayName}`)
                  )
                )
              ),
              el(
                "div",
                { class: "field" },
                el("label", { for: "import-trade-default-acct" }, "Default Trading / Demat Account"),
                el(
                  "select",
                  {
                    id: "import-trade-default-acct",
                    onChange: (e) => {
                      defaultTradeAccountId = e.target.value;
                      previewResult = null;
                    }
                  },
                  el("option", { value: "", selected: !defaultTradeAccountId }, "— Auto-pick customer's active trading account —"),
                  availTradings.map((t) =>
                    el(
                      "option",
                      { value: t.id, selected: defaultTradeAccountId === t.id },
                      `${t.customerName} · ${t.brokerName} (${t.tradingCode})`
                    )
                  )
                )
              ),
              el(
                "label",
                { class: "checkbox-label", for: "import-trade-post-ledger", style: "grid-column: 1 / -1;" },
                ledgerCheck,
                el("span", {}, "Post settled Buy/Sell entries to Trading Account Ledger & update current balance (leave unchecked for historical archive)")
              )
            );
          })()
        : null;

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
          const seenKeys = new Set();

          parsedWorkbook.records.forEach((raw, index) => {
            const mapped = {};
            for (const f of schema.fields) {
              const col = columnMapping[f.key];
              mapped[f.key] = col ? String(raw[col] ?? "").trim() : "";
            }
            const result = validateImportRow(targetEntity, mapped, index + 2, state, seenKeys, {
              defaultCustomerId: defaultTradeCustomerId,
              defaultTradingId: defaultTradeAccountId,
              postTradesToLedger
            });
            if (result.status === "Valid") {
              if (Array.isArray(result.payloads)) {
                validRows.push(...result.payloads);
                if (result.warningNote) {
                  issues.push({ row: index + 2, status: "Duplicate", message: result.warningNote });
                }
              } else {
                validRows.push(result.payload);
              }
            } else {
              issues.push({ row: index + 2, status: result.status, message: result.message });
            }
          });

          previewResult = { validRows, issues };
          renderImportWorkspace();
        }
      },
      "Validate & Preview Import"
    );

    importHost.append(...(tradeOptionsPanel ? [tradeOptionsPanel] : []), mappingGrid, el("div", { class: "button-row" }, validatePreviewBtn));

    if (previewResult) {
      const importers = {
        customers: saveCustomer,
        bankAccounts: saveBankAccount,
        tradingAccounts: saveTradingAccount,
        cards: saveCardMetadata,
        ipos: saveIpoMaster
      };

      const confirmImportBtn = el(
        "button",
        {
          type: "button",
          class: "btn btn-primary",
          disabled: previewResult.validRows.length === 0,
          onClick: async () => {
            const needsVault =
              targetEntity === "bankAccounts" ||
              (targetEntity === "customers" && previewResult.validRows.some((r) => r.pan || r.aadhaar));
            if (needsVault) {
              const ok = await ensureVaultUnlocked();
              if (!ok) return;
            }
            const rowsToImport = [...previewResult.validRows];
            const entitySnapshot = targetEntity;
            const entityLabel = IMPORT_SCHEMAS[entitySnapshot].label;
            const issuesCount = previewResult.issues.length;
            const iposSnapshot = [...state.ipos];

            parsedWorkbook = null;
            pastedCsvText = "";
            previewResult = null;
            renderImportWorkspace();

            runBackgroundTask({
              title: `Importing ${rowsToImport.length} ${entityLabel} record(s)…`,
              successMessage: (count) => `Imported ${count} ${entityLabel} record(s) successfully.`,
              errorMessage: `Failed to import ${entityLabel}`,
              dedupeKey: `import:${entitySnapshot}`,
              lockKey: needsVault ? "vault:write" : `import:${entitySnapshot}`,
              task: async ({ updateProgress }) => {
                let imported = 0;
                const total = rowsToImport.length;
                if (entitySnapshot === "ipoTransactions") {
                  const ipoByName = new Map();
                  for (const ipo of iposSnapshot) {
                    if (ipo.ipoName) ipoByName.set(String(ipo.ipoName).trim().toLowerCase(), ipo.id);
                    if (ipo.companyName) ipoByName.set(String(ipo.companyName).trim().toLowerCase(), ipo.id);
                  }
                  for (const row of rowsToImport) {
                    updateProgress(`Importing ${entityLabel} (${imported + 1}/${total})…`);
                    const key = row.ipoName.trim().toLowerCase();
                    let ipoId = ipoByName.get(key);
                    if (!ipoId) {
                      ipoId = await saveIpoMaster({
                        companyName: row.ipoName,
                        ipoName: row.ipoName,
                        ipoType: "Mainboard",
                        openDate: row.ipoSeedDate,
                        closeDate: row.ipoSeedDate,
                        priceBandMin: row.ipoSeedPrice,
                        priceBandMax: row.ipoSeedPrice,
                        lotSize: row.ipoSeedQty || 1,
                        issueSize: ""
                      });
                      ipoByName.set(key, ipoId);
                    }
                    await saveIpoTransaction({ ...row, ipoId });
                    imported += 1;
                  }
                } else {
                  const saveFn = importers[entitySnapshot] || saveIpoMaster;
                  for (const row of rowsToImport) {
                    updateProgress(`Importing ${entityLabel} (${imported + 1}/${total})…`);
                    await saveFn(row);
                    imported += 1;
                  }
                }
                await recordAuditEvent({
                  action: "EXCEL_IMPORT",
                  entityType: entitySnapshot,
                  summary: `Imported ${imported} ${entitySnapshot} record(s) from workbook (${issuesCount} skipped/errors).`
                });
                return imported;
              }
            });
          }
        },
        createIcon("upload", 15),
        `Confirm Import (${previewResult.validRows.length} New Record(s))`
      );

      const buyCount = targetEntity === "ipoTransactions"
        ? previewResult.validRows.filter((r) => r.transactionType === "Buy").length
        : 0;
      const sellCount = targetEntity === "ipoTransactions"
        ? previewResult.validRows.filter((r) => r.transactionType === "Sell").length
        : 0;

      importHost.append(
        el(
          "div",
          { class: "import-preview-summary" },
          statusBadge(`${previewResult.validRows.length} Valid New`, "success"),
          ...(targetEntity === "ipoTransactions"
            ? [statusBadge(`${buyCount} Buy · ${sellCount} Sell`, "info")]
            : []),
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
            onClick: async () => {
              const unmasked = unmaskedExportCheckbox.checked;
              if (unmasked) {
                const ok = await ensureVaultUnlocked();
                if (!ok) return;
              }
              runExport("Customers Excel", async () => {
                const rows = await buildCustomerExportRows(state.customers, unmasked);
                await exportDatasetToExcel({ filenameBase: "equitty-customers", sheetName: "Customers", rows, sensitive: unmasked });
              });
            }
          },
          createIcon("download", 15),
          "Export Customers"
        ),
        el(
          "button",
          {
            type: "button",
            class: "btn btn-secondary",
            onClick: async () => {
              const unmasked = unmaskedExportCheckbox.checked;
              if (unmasked) {
                const ok = await ensureVaultUnlocked();
                if (!ok) return;
              }
              runExport("Bank Accounts Excel", async () => {
                const rows = await buildBankExportRows(state.bankAccounts, unmasked);
                await exportDatasetToExcel({ filenameBase: "equitty-bank-accounts", sheetName: "Bank Accounts", rows, sensitive: unmasked });
              });
            }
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
              runExport("IPO Transactions Excel", () =>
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
              runExport("Trading Ledgers Excel", () =>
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
              runExport("Fixed Deposits Excel", () =>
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
              runExport("Mutual Funds Excel", () =>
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
              runExport("Customer Summary Excel", () =>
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
                runExport("Date Transactions Excel", () =>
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
