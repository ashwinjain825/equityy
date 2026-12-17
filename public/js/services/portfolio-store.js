/**
 * Multi-tenant Firestore portfolio data store.
 * Every read, write, and transaction is strictly scoped to auth.currentUser.uid.
 */

import {
  addDoc,
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  onSnapshot,
  orderBy,
  query,
  runTransaction,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
  writeBatch
} from "https://www.gstatic.com/firebasejs/13.4.0/firebase-firestore.js";
import { auth, db } from "/firebase-config.js";
import { isAdminUser } from "/js/auth-service.js";
import { recordAuditEvent } from "/js/services/audit-service.js";
import {
  encryptSensitiveValue,
  isVaultUnlocked,
  maskAadhaar,
  maskBankAccount,
  maskPan,
  warmVaultCacheForState
} from "/js/services/crypto-vault.js";
import {
  calculateAgeFromDob,
  containsForbiddenSecretPattern,
  isValidAadhaar,
  isValidIfsc,
  isValidLastFourDigits,
  isValidPan,
  normalizeAadhaar,
  normalizeIfsc,
  normalizePan,
  roundCurrency
} from "/js/validation.js";

const CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

function generateCode(prefix) {
  const bytes = new Uint8Array(6);
  crypto.getRandomValues(bytes);
  let suffix = "";
  for (let i = 0; i < bytes.length; i += 1) {
    suffix += CODE_ALPHABET[bytes[i] % CODE_ALPHABET.length];
  }
  return `${prefix}-${suffix}`;
}

function requireOwnerUid() {
  const uid = auth.currentUser?.uid;
  if (!uid) {
    throw new Error("Authentication required. Please sign in again.");
  }
  return uid;
}

const initialState = () => ({
  loaded: false,
  customers: [],
  bankAccounts: [],
  tradingAccounts: [],
  cards: [],
  ipos: [],
  ipoApplications: [],
  ipoTransactions: [],
  ipoRefunds: [],
  tradingLedger: [],
  fixedDeposits: [],
  mutualFunds: [],
  passwords: [],
  apiKeys: [],
  auditLogs: [],
  adminDirectory: [],
  preferences: {
    defaultBrokerageType: "flat",
    defaultBrokerageValue: 20,
    defaultOtherChargesRate: 0
  }
});

let storeState = initialState();
let unsubscribers = [];
const storeListeners = new Set();

function emitStore() {
  for (const fn of storeListeners) {
    try {
      fn(storeState);
    } catch {
      // Ignore subscriber render error
    }
  }
}

export function subscribePortfolioStore(fn) {
  storeListeners.add(fn);
  return () => storeListeners.delete(fn);
}

export function getPortfolioState() {
  return storeState;
}

export function stopPortfolioSubscriptions() {
  for (const unsub of unsubscribers) {
    try {
      unsub();
    } catch {
      // Ignore unsubscribe errors
    }
  }
  unsubscribers = [];
  storeState = initialState();
  emitStore();
}

export function startPortfolioSubscriptions(uid, onError) {
  stopPortfolioSubscriptions();
  if (!uid) return;

  const collections = [
    ["customers", "createdAt", "desc"],
    ["bankAccounts", "createdAt", "desc"],
    ["tradingAccounts", "createdAt", "desc"],
    ["cards", "createdAt", "desc"],
    ["ipos", "openDate", "desc"],
    ["ipoApplications", "applicationDate", "desc"],
    ["ipoTransactions", "transactionDate", "desc"],
    ["ipoRefunds", "refundDate", "desc"],
    ["tradingLedger", "createdAt", "desc"],
    ["fixedDeposits", "maturityDate", "asc"],
    ["mutualFunds", "investmentDate", "desc"],
    ["passwords", "createdAt", "desc"],
    ["apiKeys", "createdAt", "desc"],
    ["auditLogs", "createdAt", "desc"]
  ];

  const readyFlags = new Set();

  for (const [name, orderField, dir] of collections) {
    const q = query(collection(db, "users", uid, name), orderBy(orderField, dir));
    const unsub = onSnapshot(
      q,
      (snap) => {
        let items = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
        if (name === "customers") {
          items.sort((a, b) => {
            const aOrder = typeof a.sortOrder === "number" ? a.sortOrder : Number.MAX_SAFE_INTEGER;
            const bOrder = typeof b.sortOrder === "number" ? b.sortOrder : Number.MAX_SAFE_INTEGER;
            if (aOrder !== bOrder) return aOrder - bOrder;
            return String(a.customerCode || "").localeCompare(String(b.customerCode || ""), undefined, { numeric: true });
          });
        } else if (name === "ipos") {
          items.sort((a, b) => {
            const ad = String(a.allotmentDate || a.openDate || "");
            const bd = String(b.allotmentDate || b.openDate || "");
            if (ad !== bd) return bd.localeCompare(ad);
            return String(a.ipoName || "").localeCompare(String(b.ipoName || ""));
          });
        }
        storeState = {
          ...storeState,
          [name]: items
        };
        readyFlags.add(name);
        if (readyFlags.size === collections.length) {
          storeState.loaded = true;
        }
        emitStore();
        if (isVaultUnlocked() && ["customers", "bankAccounts", "passwords"].includes(name)) {
          warmVaultCacheForState(storeState)
            .then((changed) => {
              if (changed) emitStore();
            })
            .catch(() => {});
        }
      },
      (err) => {
        if (onError) onError(err);
      }
    );
    unsubscribers.push(unsub);
  }

  const prefUnsub = onSnapshot(
    doc(db, "users", uid, "settings", "preferences"),
    (snap) => {
      if (snap.exists()) {
        storeState = {
          ...storeState,
          preferences: { ...storeState.preferences, ...snap.data() }
        };
        emitStore();
      }
    },
    () => {}
  );
  unsubscribers.push(prefUnsub);

  if (isAdminUser(auth.currentUser)) {
    const adminUnsub = onSnapshot(
      query(collection(db, "userDirectory"), orderBy("createdAt", "desc")),
      (snap) => {
        storeState = {
          ...storeState,
          adminDirectory: snap.docs.map((d) => ({ id: d.id, ...d.data() }))
        };
        emitStore();
      },
      () => {}
    );
    unsubscribers.push(adminUnsub);
  }
}

// ---------- Customers ----------

export async function saveCustomer(input, existingCustomer = null) {
  const uid = requireOwnerUid();
  const fullName = String(input.fullName || "").trim();
  const displayName = String(input.displayName || "").trim();
  const dateOfBirthRaw = String(input.dateOfBirth || "").trim();
  const dateOfBirth = dateOfBirthRaw === "0000-00-00" ? "" : dateOfBirthRaw;
  const mobile = String(input.mobile || "").trim();
  const email = String(input.email || "").trim().toLowerCase();
  const address = String(input.address || "").trim();
  const notes = String(input.notes || "").trim();
  const photoURL = String(input.photoURL || "").trim();

  if (fullName.length < 2 || fullName.length > 100) {
    throw new Error("Customer full name must be between 2 and 100 characters.");
  }
  if (displayName.length < 2 || displayName.length > 50) {
    throw new Error("Customer short/display name must be between 2 and 50 characters.");
  }

  let calculatedAge = null;
  if (dateOfBirth) {
    calculatedAge = calculateAgeFromDob(dateOfBirth);
    if (calculatedAge === null || calculatedAge < 0 || calculatedAge > 120) {
      throw new Error("Enter a valid Date of Birth.");
    }
  }

  const rawAadhaar = normalizeAadhaar(input.aadhaar);
  const rawPan = normalizePan(input.pan);

  if (rawAadhaar && !isValidAadhaar(rawAadhaar)) {
    throw new Error("Aadhaar number must be exactly 12 digits.");
  }
  if (rawPan && !isValidPan(rawPan)) {
    throw new Error("PAN must match the 10-character format (e.g. ABCDE1234F).");
  }
  if (containsForbiddenSecretPattern(notes)) {
    throw new Error("Do not store CVVs, PINs, TPINs, or passwords in customer notes.");
  }

  let aadhaarMasked = existingCustomer?.aadhaarMasked || "";
  let aadhaarEnc = existingCustomer?.aadhaarEnc || null;
  if (rawAadhaar) {
    aadhaarMasked = maskAadhaar(rawAadhaar);
    aadhaarEnc = await encryptSensitiveValue(rawAadhaar);
  } else if (input.clearAadhaar) {
    aadhaarMasked = "";
    aadhaarEnc = null;
  }

  let panMasked = existingCustomer?.panMasked || "";
  let panEnc = existingCustomer?.panEnc || null;
  if (rawPan) {
    panMasked = maskPan(rawPan);
    panEnc = await encryptSensitiveValue(rawPan);
  } else if (input.clearPan) {
    panMasked = "";
    panEnc = null;
  }

  const customCode = String(input.customerCode || "").trim().toUpperCase();
  const sortOrder =
    typeof input.sortOrder === "number" && Number.isFinite(input.sortOrder)
      ? Math.trunc(input.sortOrder)
      : typeof existingCustomer?.sortOrder === "number"
        ? existingCustomer.sortOrder
        : null;

  const payload = {
    ownerUid: uid,
    customerCode: existingCustomer?.customerCode || customCode || generateCode("CUST"),
    sortOrder,
    fullName,
    displayName,
    photoURL,
    dateOfBirth,
    age: calculatedAge,
    aadhaarMasked,
    aadhaarEnc,
    panMasked,
    panEnc,
    mobile,
    email,
    address,
    notes,
    status: existingCustomer?.status || "active",
    updatedAt: serverTimestamp()
  };

  if (existingCustomer?.id) {
    await updateDoc(doc(db, "users", uid, "customers", existingCustomer.id), payload);
    await recordAuditEvent({
      action: "CUSTOMER_UPDATED",
      entityType: "customer",
      entityId: existingCustomer.id,
      summary: `Updated customer ${payload.customerCode} (${displayName}).`
    });
    return existingCustomer.id;
  }

  const ref = await addDoc(collection(db, "users", uid, "customers"), {
    ...payload,
    createdAt: serverTimestamp()
  });
  await recordAuditEvent({
    action: "CUSTOMER_CREATED",
    entityType: "customer",
    entityId: ref.id,
    summary: `Created customer ${payload.customerCode} (${displayName}).`
  });
  return ref.id;
}

export async function toggleCustomerArchive(customer) {
  const uid = requireOwnerUid();
  const nextStatus = customer.status === "archived" ? "active" : "archived";
  await updateDoc(doc(db, "users", uid, "customers", customer.id), {
    status: nextStatus,
    updatedAt: serverTimestamp()
  });
  await recordAuditEvent({
    action: nextStatus === "archived" ? "CUSTOMER_ARCHIVED" : "CUSTOMER_RESTORED",
    entityType: "customer",
    entityId: customer.id,
    summary: `${nextStatus === "archived" ? "Archived" : "Restored"} customer ${customer.customerCode}.`
  });
}

export function getCustomerLinkedCounts(customerId) {
  const s = storeState;
  return {
    bankAccounts: s.bankAccounts.filter((x) => x.customerId === customerId).length,
    tradingAccounts: s.tradingAccounts.filter((x) => x.customerId === customerId).length,
    cards: s.cards.filter((x) => x.customerId === customerId).length,
    ipoApplications: s.ipoApplications.filter((x) => x.customerId === customerId).length,
    ipoTransactions: s.ipoTransactions.filter((x) => x.customerId === customerId).length,
    fixedDeposits: s.fixedDeposits.filter((x) => x.customerId === customerId).length,
    mutualFunds: s.mutualFunds.filter((x) => x.customerId === customerId).length,
    passwords: s.passwords.filter((x) => x.customerId === customerId).length
  };
}

export async function deleteCustomerSafely(customer, { cascade = false } = {}) {
  const uid = requireOwnerUid();
  const counts = getCustomerLinkedCounts(customer.id);
  const totalLinked = Object.values(counts).reduce((a, b) => a + b, 0);

  if (totalLinked > 0 && !cascade) {
    throw new Error(
      `Cannot delete ${customer.displayName} while ${totalLinked} linked financial records exist. Archive the customer or confirm cascade removal.`
    );
  }

  const batch = writeBatch(db);
  if (cascade) {
    const linkedCollections = [
      "bankAccounts",
      "tradingAccounts",
      "cards",
      "ipoApplications",
      "ipoTransactions",
      "ipoRefunds",
      "fixedDeposits",
      "mutualFunds",
      "passwords"
    ];
    for (const colName of linkedCollections) {
      for (const item of storeState[colName]) {
        if (item.customerId === customer.id) {
          batch.delete(doc(db, "users", uid, colName, item.id));
        }
      }
    }
  }
  batch.delete(doc(db, "users", uid, "customers", customer.id));
  await batch.commit();

  await recordAuditEvent({
    action: "CUSTOMER_DELETED",
    entityType: "customer",
    entityId: customer.id,
    summary: `Deleted customer ${customer.customerCode}${cascade ? " with linked records" : ""}.`
  });
}

// ---------- Bank Accounts ----------

export async function saveBankAccount(input, existing = null) {
  const uid = requireOwnerUid();
  const customer = storeState.customers.find((c) => c.id === input.customerId);
  if (!customer) throw new Error("Select a valid customer.");

  const ifscCode = normalizeIfsc(input.ifscCode);
  if (!isValidIfsc(ifscCode)) {
    throw new Error("IFSC code must be 11 characters (e.g. HDFC0001234).");
  }
  if (containsForbiddenSecretPattern(input.notes)) {
    throw new Error("Do not store banking passwords, UPI PINs, or OTPs in notes.");
  }

  const rawAcct = String(input.accountNumber || "").trim().replace(/\s+/g, "");
  let accountNumberMasked = existing?.accountNumberMasked || "";
  let accountNumberEnc = existing?.accountNumberEnc || null;
  if (rawAcct) {
    if (rawAcct.length < 6 || rawAcct.length > 26) {
      throw new Error("Bank account number must be between 6 and 26 characters.");
    }
    accountNumberMasked = maskBankAccount(rawAcct);
    accountNumberEnc = await encryptSensitiveValue(rawAcct);
  }
  if (!accountNumberEnc) {
    throw new Error("Bank account number is required.");
  }

  const payload = {
    ownerUid: uid,
    customerId: customer.id,
    customerName: customer.displayName,
    bankAccountCode: existing?.bankAccountCode || generateCode("BNK"),
    bankName: String(input.bankName || "").trim(),
    accountHolderName: String(input.accountHolderName || "").trim(),
    accountNumberMasked,
    accountNumberEnc,
    ifscCode,
    bankCustomerId: String(input.bankCustomerId || "").trim(),
    linkedMobile: String(input.linkedMobile || "").trim(),
    branchName: String(input.branchName || "").trim(),
    accountType: String(input.accountType || "Savings"),
    status: existing?.status || String(input.status || "active"),
    notes: String(input.notes || "").trim(),
    updatedAt: serverTimestamp()
  };

  if (existing?.id) {
    await updateDoc(doc(db, "users", uid, "bankAccounts", existing.id), payload);
    await recordAuditEvent({
      action: "BANK_ACCOUNT_UPDATED",
      entityType: "bankAccount",
      entityId: existing.id,
      summary: `Updated bank account ${payload.bankAccountCode} (${payload.bankName}).`
    });
    return existing.id;
  }

  const ref = await addDoc(collection(db, "users", uid, "bankAccounts"), {
    ...payload,
    createdAt: serverTimestamp()
  });
  await recordAuditEvent({
    action: "BANK_ACCOUNT_CREATED",
    entityType: "bankAccount",
    entityId: ref.id,
    summary: `Added bank account ${payload.bankAccountCode} (${payload.bankName}) for ${customer.displayName}.`
  });
  return ref.id;
}

export async function toggleBankAccountArchive(account) {
  const uid = requireOwnerUid();
  const nextStatus = account.status === "archived" ? "active" : "archived";
  await updateDoc(doc(db, "users", uid, "bankAccounts", account.id), {
    status: nextStatus,
    updatedAt: serverTimestamp()
  });
}

// ---------- Trading Accounts & Independent Ledger ----------

export async function saveTradingAccount(input, existing = null) {
  const uid = requireOwnerUid();
  const customer = storeState.customers.find((c) => c.id === input.customerId);
  if (!customer) throw new Error("Select a valid customer.");

  if (containsForbiddenSecretPattern(input.notes)) {
    throw new Error("Do not store broker passwords, TPINs, or OTPs in trading account notes.");
  }

  const basePayload = {
    ownerUid: uid,
    customerId: customer.id,
    customerName: customer.displayName,
    tradingAccountCode: existing?.tradingAccountCode || generateCode("TRD"),
    brokerName: String(input.brokerName || "").trim(),
    tradingCode: String(input.tradingCode || "").trim().toUpperCase(),
    dematNumber: String(input.dematNumber || "").trim(),
    depository: input.depository === "NSDL" ? "NSDL" : "CDSL",
    linkedMobile: String(input.linkedMobile || "").trim(),
    linkedEmail: String(input.linkedEmail || "").trim().toLowerCase(),
    accountHolderName: String(input.accountHolderName || "").trim(),
    status: existing?.status || String(input.status || "active"),
    notes: String(input.notes || "").trim(),
    updatedAt: serverTimestamp()
  };

  if (existing?.id) {
    // Never allow silent balance modifications during metadata edits
    await updateDoc(doc(db, "users", uid, "tradingAccounts", existing.id), basePayload);
    return existing.id;
  }

  const openingBalance = roundCurrency(input.openingBalance || 0);
  if (openingBalance < 0) {
    throw new Error("Opening balance cannot be negative.");
  }

  const acctRef = doc(collection(db, "users", uid, "tradingAccounts"));
  const ledgerRef = doc(collection(db, "users", uid, "tradingLedger"));

  await runTransaction(db, async (tx) => {
    tx.set(acctRef, {
      ...basePayload,
      openingBalance,
      currentBalance: openingBalance,
      createdAt: serverTimestamp()
    });
    tx.set(ledgerRef, {
      ownerUid: uid,
      ledgerCode: generateCode("LDG"),
      date: new Date().toISOString().split("T")[0],
      tradingAccountId: acctRef.id,
      tradingAccountLabel: `${basePayload.brokerName} (${basePayload.tradingCode})`,
      customerId: customer.id,
      customerName: customer.displayName,
      transactionType: "Opening Balance",
      debitAmount: 0,
      creditAmount: openingBalance,
      balanceAfter: openingBalance,
      description: "Initial trading account opening balance",
      referenceNumber: "",
      linkedIpoId: "",
      linkedTransactionId: "",
      adjustmentReason: "",
      createdAt: serverTimestamp()
    });
  });

  await recordAuditEvent({
    action: "TRADING_ACCOUNT_CREATED",
    entityType: "tradingAccount",
    entityId: acctRef.id,
    summary: `Created trading account ${basePayload.tradingAccountCode} (${basePayload.brokerName}).`
  });
  return acctRef.id;
}

export async function toggleTradingAccountArchive(account) {
  const uid = requireOwnerUid();
  const nextStatus = account.status === "archived" ? "active" : "archived";
  await updateDoc(doc(db, "users", uid, "tradingAccounts", account.id), {
    status: nextStatus,
    updatedAt: serverTimestamp()
  });
}

export async function postTradingLedgerEntry(input) {
  const uid = requireOwnerUid();
  const tradingAccount = storeState.tradingAccounts.find((t) => t.id === input.tradingAccountId);
  if (!tradingAccount) throw new Error("Select a valid trading account.");

  const transactionType = String(input.transactionType || "");
  const debitAmount = roundCurrency(input.debitAmount || 0);
  const creditAmount = roundCurrency(input.creditAmount || 0);
  const referenceNumber = String(input.referenceNumber || "").trim();
  const adjustmentReason = String(input.adjustmentReason || "").trim();
  const description = String(input.description || "").trim();
  const date = String(input.date || new Date().toISOString().split("T")[0]).trim();

  if (debitAmount < 0 || creditAmount < 0 || (debitAmount === 0 && creditAmount === 0)) {
    throw new Error("Enter either a positive debit or credit amount.");
  }
  if (debitAmount > 0 && creditAmount > 0) {
    throw new Error("A single ledger entry cannot have both debit and credit amounts.");
  }
  if (transactionType === "Manual Adjustment" && adjustmentReason.length < 5) {
    throw new Error("Manual adjustments require a clear audit reason (at least 5 characters).");
  }

  // Prevent duplicate transaction entries when a reference number is provided
  if (referenceNumber) {
    const dupQuery = query(
      collection(db, "users", uid, "tradingLedger"),
      where("tradingAccountId", "==", tradingAccount.id),
      where("referenceNumber", "==", referenceNumber)
    );
    const dupSnap = await getDocs(dupQuery);
    if (!dupSnap.empty) {
      throw new Error(`Duplicate reference number "${referenceNumber}" already exists for this trading account.`);
    }
  }

  const acctRef = doc(db, "users", uid, "tradingAccounts", tradingAccount.id);
  const ledgerRef = doc(collection(db, "users", uid, "tradingLedger"));

  const finalBalance = await runTransaction(db, async (tx) => {
    const acctSnap = await tx.get(acctRef);
    if (!acctSnap.exists()) {
      throw new Error("Trading account no longer exists.");
    }
    const prevBalance = roundCurrency(acctSnap.data().currentBalance || 0);
    const nextBalance = roundCurrency(prevBalance + creditAmount - debitAmount);

    tx.update(acctRef, {
      currentBalance: nextBalance,
      updatedAt: serverTimestamp()
    });

    tx.set(ledgerRef, {
      ownerUid: uid,
      ledgerCode: generateCode("LDG"),
      date,
      tradingAccountId: tradingAccount.id,
      tradingAccountLabel: `${tradingAccount.brokerName} (${tradingAccount.tradingCode})`,
      customerId: tradingAccount.customerId,
      customerName: tradingAccount.customerName,
      transactionType,
      debitAmount,
      creditAmount,
      balanceAfter: nextBalance,
      description,
      referenceNumber,
      linkedIpoId: String(input.linkedIpoId || ""),
      linkedTransactionId: String(input.linkedTransactionId || ""),
      adjustmentReason,
      createdAt: serverTimestamp()
    });

    return nextBalance;
  });

  if (transactionType === "Manual Adjustment") {
    await recordAuditEvent({
      action: "LEDGER_MANUAL_ADJUSTMENT",
      entityType: "tradingAccount",
      entityId: tradingAccount.id,
      summary: `Manual adjustment on ${tradingAccount.tradingAccountCode}: ${adjustmentReason}`
    });
  }

  return { ledgerId: ledgerRef.id, balanceAfter: finalBalance };
}

function getCreatedAtMillis(docData) {
  const ts = docData?.createdAt;
  if (ts && typeof ts.toMillis === "function") return ts.toMillis();
  if (ts && typeof ts.seconds === "number") return ts.seconds * 1000 + Math.floor((ts.nanoseconds || 0) / 1e6);
  return 0;
}

async function recomputeTradingAccountLedger(uid, tradingAccountId) {
  if (!tradingAccountId) return 0;
  const acctRef = doc(db, "users", uid, "tradingAccounts", tradingAccountId);
  const acctSnap = await getDoc(acctRef);
  if (!acctSnap.exists()) return 0;

  const snap = await getDocs(
    query(collection(db, "users", uid, "tradingLedger"), where("tradingAccountId", "==", tradingAccountId))
  );
  const entries = snap.docs
    .map((d) => ({ id: d.id, ref: d.ref, ...d.data() }))
    .sort((a, b) => {
      const aOpen = a.transactionType === "Opening Balance" ? 0 : 1;
      const bOpen = b.transactionType === "Opening Balance" ? 0 : 1;
      if (aOpen !== bOpen) return aOpen - bOpen;
      const dateCmp = String(a.date || "").localeCompare(String(b.date || ""));
      if (dateCmp !== 0) return dateCmp;
      return getCreatedAtMillis(a) - getCreatedAtMillis(b);
    });

  let running = 0;
  const pendingUpdates = [];
  for (const entry of entries) {
    running = roundCurrency(running + Number(entry.creditAmount || 0) - Number(entry.debitAmount || 0));
    if (roundCurrency(entry.balanceAfter) !== running) {
      pendingUpdates.push({ ref: entry.ref, balanceAfter: running });
    }
  }

  const CHUNK = 400;
  for (let i = 0; i < pendingUpdates.length; i += CHUNK) {
    const batch = writeBatch(db);
    for (const item of pendingUpdates.slice(i, i + CHUNK)) {
      batch.update(item.ref, { balanceAfter: item.balanceAfter });
    }
    await batch.commit();
  }

  await updateDoc(acctRef, {
    currentBalance: running,
    updatedAt: serverTimestamp()
  });

  return running;
}

export async function updateTradingLedgerEntry(existing, input) {
  const uid = requireOwnerUid();
  if (!existing?.id) throw new Error("Ledger entry not found.");
  const tradingAccount = storeState.tradingAccounts.find((t) => t.id === input.tradingAccountId);
  if (!tradingAccount) throw new Error("Select a valid trading account.");

  const transactionType = String(input.transactionType || existing.transactionType || "");
  const debitAmount = roundCurrency(input.debitAmount || 0);
  const creditAmount = roundCurrency(input.creditAmount || 0);
  const referenceNumber = String(input.referenceNumber || "").trim();
  const adjustmentReason = String(input.adjustmentReason || "").trim();
  const description = String(input.description || "").trim();
  const date = String(input.date || existing.date || new Date().toISOString().split("T")[0]).trim();

  if (transactionType === "Opening Balance") {
    if (debitAmount > 0 || creditAmount < 0) {
      throw new Error("Opening balance cannot be negative.");
    }
  } else if (debitAmount < 0 || creditAmount < 0 || (debitAmount === 0 && creditAmount === 0)) {
    throw new Error("Enter either a positive debit or credit amount.");
  }
  if (debitAmount > 0 && creditAmount > 0) {
    throw new Error("A single ledger entry cannot have both debit and credit amounts.");
  }
  if (transactionType === "Manual Adjustment" && adjustmentReason.length < 5) {
    throw new Error("Manual adjustments require a clear audit reason (at least 5 characters).");
  }

  if (referenceNumber) {
    const dupSnap = await getDocs(
      query(
        collection(db, "users", uid, "tradingLedger"),
        where("tradingAccountId", "==", tradingAccount.id),
        where("referenceNumber", "==", referenceNumber)
      )
    );
    const conflict = dupSnap.docs.find((d) => d.id !== existing.id);
    if (conflict) {
      throw new Error(`Duplicate reference number "${referenceNumber}" already exists for this trading account.`);
    }
  }

  await updateDoc(doc(db, "users", uid, "tradingLedger", existing.id), {
    date,
    tradingAccountId: tradingAccount.id,
    tradingAccountLabel: `${tradingAccount.brokerName} (${tradingAccount.tradingCode})`,
    customerId: tradingAccount.customerId,
    customerName: tradingAccount.customerName,
    transactionType,
    debitAmount,
    creditAmount,
    description,
    referenceNumber,
    linkedIpoId: String(input.linkedIpoId ?? existing.linkedIpoId ?? ""),
    adjustmentReason
  });

  if (existing.tradingAccountId && existing.tradingAccountId !== tradingAccount.id) {
    await recomputeTradingAccountLedger(uid, existing.tradingAccountId);
  }
  await recomputeTradingAccountLedger(uid, tradingAccount.id);

  await recordAuditEvent({
    action: "LEDGER_ENTRY_UPDATED",
    entityType: "tradingLedger",
    entityId: existing.id,
    summary: `Updated ledger entry ${existing.ledgerCode} on ${tradingAccount.tradingAccountCode}.`
  });
}

export async function deleteTradingLedgerEntry(entry) {
  const uid = requireOwnerUid();
  if (!entry?.id) throw new Error("Ledger entry not found.");

  await deleteDoc(doc(db, "users", uid, "tradingLedger", entry.id));

  if (entry.linkedTransactionId) {
    const txRef = doc(db, "users", uid, "ipoTransactions", entry.linkedTransactionId);
    const txSnap = await getDoc(txRef).catch(() => null);
    if (txSnap?.exists()) {
      await updateDoc(txRef, { postToLedger: false, updatedAt: serverTimestamp() });
    }
  }

  if (entry.tradingAccountId) {
    await recomputeTradingAccountLedger(uid, entry.tradingAccountId);
  }

  await recordAuditEvent({
    action: "LEDGER_ENTRY_DELETED",
    entityType: "tradingLedger",
    entityId: entry.id,
    summary: `Deleted ledger entry ${entry.ledgerCode} (${entry.transactionType}).`
  });
}

// ---------- Debit & Credit Cards (PCI-Compliant Metadata Only) ----------

export async function saveCardMetadata(input, existing = null) {
  const uid = requireOwnerUid();
  const customer = storeState.customers.find((c) => c.id === input.customerId);
  if (!customer) throw new Error("Select a valid customer.");

  const lastFourDigits = String(input.lastFourDigits || "").trim();
  if (!isValidLastFourDigits(lastFourDigits)) {
    throw new Error("Enter only the last 4 digits of the card number.");
  }
  const expiryMonth = Number(input.expiryMonth);
  const expiryYear = Number(input.expiryYear);
  if (!Number.isInteger(expiryMonth) || expiryMonth < 1 || expiryMonth > 12) {
    throw new Error("Expiry month must be between 1 and 12.");
  }
  if (!Number.isInteger(expiryYear) || expiryYear < 2000 || expiryYear > 2099) {
    throw new Error("Expiry year must be between 2000 and 2099.");
  }
  if (containsForbiddenSecretPattern(input.notes)) {
    throw new Error("Security policy violation: never enter CVV, CVC, PIN, or OTP anywhere.");
  }

  const payload = {
    ownerUid: uid,
    customerId: customer.id,
    customerName: customer.displayName,
    cardCode: existing?.cardCode || generateCode("CRD"),
    cardName: String(input.cardName || "").trim(),
    issuerBank: String(input.issuerBank || "").trim(),
    cardholderName: String(input.cardholderName || "").trim(),
    lastFourDigits,
    expiryMonth,
    expiryYear,
    cardNetwork: String(input.cardNetwork || "Visa"),
    cardType: input.cardType === "Credit" ? "Credit" : "Debit",
    status: existing?.status || "active",
    notes: String(input.notes || "").trim(),
    updatedAt: serverTimestamp()
  };

  if (existing?.id) {
    await updateDoc(doc(db, "users", uid, "cards", existing.id), payload);
    return existing.id;
  }

  const ref = await addDoc(collection(db, "users", uid, "cards"), {
    ...payload,
    createdAt: serverTimestamp()
  });
  return ref.id;
}

// ---------- IPO Master, Applications, Transactions & Refunds ----------

export function ipoHasAllotments(ipoId) {
  return storeState.ipoApplications.some(
    (a) =>
      a.ipoId === ipoId &&
      (Number(a.allottedQuantity || 0) > 0 ||
        ["Allotted", "Partially Allotted"].includes(a.allotmentStatus) ||
        ["Allotted", "Partially Allotted"].includes(a.applicationStatus))
  );
}

export async function saveIpoMaster(input, existing = null) {
  const uid = requireOwnerUid();
  const ipoName = String(input.ipoName || "").trim();
  const priceBandMin = roundCurrency(input.priceBandMin ?? input.priceBandMax ?? 0);
  const priceBandMax = roundCurrency(input.priceBandMax ?? input.priceBandMin ?? 0);
  const lotSize = Number(input.lotSize);

  if (!ipoName || ipoName.length > 120) {
    throw new Error("IPO Name is required (max 120 characters).");
  }
  if (priceBandMax < priceBandMin) {
    throw new Error("Max price band cannot be less than min price band.");
  }
  if (!Number.isInteger(lotSize) || lotSize <= 0) {
    throw new Error("Lot size must be a positive whole number.");
  }

  const payload = {
    ownerUid: uid,
    ipoCode: existing?.ipoCode || generateCode("IPO"),
    companyName: String(input.companyName ?? existing?.companyName ?? ipoName).trim() || ipoName,
    ipoName,
    ipoType: (input.ipoType || existing?.ipoType) === "SME" ? "SME" : "Mainboard",
    openDate: String(input.openDate ?? existing?.openDate ?? "").trim(),
    closeDate: String(input.closeDate ?? existing?.closeDate ?? "").trim(),
    allotmentDate: String(input.allotmentDate ?? existing?.allotmentDate ?? "").trim(),
    listingDate: String(input.listingDate ?? existing?.listingDate ?? "").trim(),
    priceBandMin,
    priceBandMax,
    lotSize,
    issueSize: String(input.issueSize ?? existing?.issueSize ?? "").trim(),
    notes: String(input.notes ?? existing?.notes ?? "").trim(),
    updatedAt: serverTimestamp()
  };

  if (existing?.id) {
    await updateDoc(doc(db, "users", uid, "ipos", existing.id), payload);
    if (existing.ipoName !== ipoName) {
      const batch = writeBatch(db);
      let hasLinked = false;
      for (const colName of ["ipoApplications", "ipoTransactions", "ipoRefunds"]) {
        for (const item of storeState[colName]) {
          if (item.ipoId === existing.id && item.ipoName !== ipoName) {
            batch.update(doc(db, "users", uid, colName, item.id), {
              ipoName,
              updatedAt: serverTimestamp()
            });
            hasLinked = true;
          }
        }
      }
      if (hasLinked) await batch.commit();
    }
    await recordAuditEvent({
      action: "IPO_UPDATED",
      entityType: "ipo",
      entityId: existing.id,
      summary: `Updated IPO ${payload.ipoCode} (${ipoName}).`
    });
    return existing.id;
  }
  const ref = await addDoc(collection(db, "users", uid, "ipos"), {
    ...payload,
    createdAt: serverTimestamp()
  });
  if (!storeState.ipos.some((i) => i.id === ref.id)) {
    storeState = { ...storeState, ipos: [{ id: ref.id, ...payload }, ...storeState.ipos] };
  }
  await recordAuditEvent({
    action: "IPO_CREATED",
    entityType: "ipo",
    entityId: ref.id,
    summary: `Added IPO ${payload.ipoCode} (${ipoName}).`
  });
  return ref.id;
}

export async function deleteIpoMaster(ipo) {
  const uid = requireOwnerUid();
  if (!ipo?.id) throw new Error("IPO record not found.");

  if (ipoHasAllotments(ipo.id)) {
    throw new Error(`Cannot delete "${ipo.ipoName}" while one or more accounts have an allotment.`);
  }

  const appSnap = await getDocs(
    query(collection(db, "users", uid, "ipoApplications"), where("ipoId", "==", ipo.id))
  );
  const serverHasAllotment = appSnap.docs.some((d) => {
    const a = d.data();
    return (
      Number(a.allottedQuantity || 0) > 0 ||
      ["Allotted", "Partially Allotted"].includes(a.allotmentStatus) ||
      ["Allotted", "Partially Allotted"].includes(a.applicationStatus)
    );
  });
  if (serverHasAllotment) {
    throw new Error(`Cannot delete "${ipo.ipoName}" while one or more accounts have an allotment.`);
  }

  await deleteDoc(doc(db, "users", uid, "ipos", ipo.id));
  await recordAuditEvent({
    action: "IPO_DELETED",
    entityType: "ipo",
    entityId: ipo.id,
    summary: `Deleted IPO ${ipo.ipoCode} (${ipo.ipoName}).`
  });
}

export async function saveIpoApplication(input, existing = null) {
  const uid = requireOwnerUid();
  const customer = storeState.customers.find((c) => c.id === input.customerId);
  const bank = input.bankAccountId ? storeState.bankAccounts.find((b) => b.id === input.bankAccountId) : null;
  const trading = input.tradingAccountId
    ? storeState.tradingAccounts.find((t) => t.id === input.tradingAccountId)
    : null;
  const ipo = storeState.ipos.find((i) => i.id === input.ipoId);

  if (!customer || !ipo) {
    throw new Error("Customer and IPO are required.");
  }

  const allottedQuantity = Number(input.allottedQuantity || 0);
  if (!Number.isInteger(allottedQuantity) || allottedQuantity <= 0) {
    throw new Error("Allotted quantity must be a positive whole number.");
  }

  const defaultRate = Number(ipo.priceBandMax || ipo.priceBandMin || 0);
  const allottedAmount = roundCurrency(
    input.allottedAmount !== undefined && input.allottedAmount !== ""
      ? input.allottedAmount
      : allottedQuantity * defaultRate
  );
  const lotsApplied = Number.isInteger(Number(input.lotsApplied))
    ? Number(input.lotsApplied)
    : Math.max(1, Math.round(allottedQuantity / Math.max(1, Number(ipo.lotSize || 1))));
  const appliedQuantity = Number.isInteger(Number(input.appliedQuantity)) && Number(input.appliedQuantity) > 0
    ? Number(input.appliedQuantity)
    : allottedQuantity;
  const appliedAmount = roundCurrency(input.appliedAmount ?? allottedAmount);
  const mandateAmount = roundCurrency(input.mandateAmount ?? appliedAmount);
  const refundAmount = roundCurrency(input.refundAmount || 0);
  const allotmentStatus = String(input.allotmentStatus || "Allotted");
  const applicationStatus = String(input.applicationStatus || allotmentStatus);
  const applicationDate = String(
    input.allotmentDate || input.applicationDate || ipo.allotmentDate || new Date().toISOString().split("T")[0]
  ).trim();

  const payload = {
    ownerUid: uid,
    customerId: customer.id,
    customerName: customer.displayName,
    bankAccountId: bank?.id || "",
    bankAccountLabel: bank ? `${bank.bankName} (${bank.accountNumberMasked})` : "",
    tradingAccountId: trading?.id || "",
    tradingAccountLabel: trading ? `${trading.brokerName} (${trading.tradingCode})` : "",
    ipoId: ipo.id,
    ipoName: ipo.ipoName,
    applicationNumber: String(input.applicationNumber ?? existing?.applicationNumber ?? "").trim(),
    applicationDate,
    lotsApplied,
    appliedQuantity,
    appliedAmount,
    mandateAmount,
    allotmentStatus,
    allottedQuantity,
    allottedAmount,
    refundAmount,
    refundDate: String(input.refundDate ?? existing?.refundDate ?? "").trim(),
    applicationStatus,
    notes: String(input.notes || "").trim(),
    updatedAt: serverTimestamp()
  };

  if (existing?.id) {
    await updateDoc(doc(db, "users", uid, "ipoApplications", existing.id), payload);
    await recordAuditEvent({
      action: "IPO_ALLOTMENT_UPDATED",
      entityType: "ipoApplication",
      entityId: existing.id,
      summary: `Updated allotment for ${customer.displayName} in ${ipo.ipoName} (${allottedQuantity} shares).`
    });
    return existing.id;
  }
  const ref = await addDoc(collection(db, "users", uid, "ipoApplications"), {
    ...payload,
    createdAt: serverTimestamp()
  });
  await recordAuditEvent({
    action: "IPO_ALLOTMENT_CREATED",
    entityType: "ipoApplication",
    entityId: ref.id,
    summary: `Recorded allotment for ${customer.displayName} in ${ipo.ipoName} (${allottedQuantity} shares).`
  });
  return ref.id;
}

export async function deleteIpoApplication(app) {
  const uid = requireOwnerUid();
  if (!app?.id) throw new Error("Allotment record not found.");
  await deleteDoc(doc(db, "users", uid, "ipoApplications", app.id));
  await recordAuditEvent({
    action: "IPO_ALLOTMENT_DELETED",
    entityType: "ipoApplication",
    entityId: app.id,
    summary: `Deleted allotment for ${app.customerName} in ${app.ipoName}.`
  });
}

export function computeSuggestedBrokerage(grossAmount) {
  const prefs = storeState.preferences || {};
  if (prefs.defaultBrokerageType === "percentage") {
    return roundCurrency((grossAmount * Number(prefs.defaultBrokerageValue || 0)) / 100);
  }
  return roundCurrency(prefs.defaultBrokerageValue || 0);
}

export async function saveIpoTransaction(input, existing = null) {
  const uid = requireOwnerUid();
  const customer = storeState.customers.find((c) => c.id === input.customerId);
  const ipo = storeState.ipos.find((i) => i.id === input.ipoId);
  const trading = storeState.tradingAccounts.find((t) => t.id === input.tradingAccountId);
  if (!customer || !ipo || !trading) {
    throw new Error("Customer, IPO, and Trading Account are required.");
  }

  const transactionType = input.transactionType === "Sell" ? "Sell" : "Buy";
  const quantity = Number(input.quantity);
  const pricePerShare = roundCurrency(input.pricePerShare);
  if (!Number.isInteger(quantity) || quantity <= 0 || pricePerShare <= 0) {
    throw new Error("Quantity and price per share must be positive.");
  }

  const grossAmount = roundCurrency(quantity * pricePerShare);
  const isNewSell = !existing?.id && transactionType === "Sell";
  const settlementStatus = isNewSell ? "Pending" : String(input.settlementStatus || "Settled");
  const isPendingSell = transactionType === "Sell" && settlementStatus === "Pending";

  const combinedInput =
    input.brokerageAndCharges !== undefined
      ? Number(input.brokerageAndCharges || 0)
      : input.brokerage !== undefined
        ? Number(input.brokerage || 0) + Number(input.otherCharges || 0)
        : computeSuggestedBrokerage(grossAmount);

  const brokerage = isPendingSell ? 0 : roundCurrency(combinedInput);
  const otherCharges = 0;
  const netAmount =
    transactionType === "Buy"
      ? roundCurrency(grossAmount + brokerage)
      : isPendingSell
        ? grossAmount
        : roundCurrency(grossAmount - brokerage);

  const postToLedger = Boolean(input.postToLedger) && settlementStatus === "Settled";
  const transactionDate = String(input.transactionDate || new Date().toISOString().split("T")[0]);
  const remarks = String(input.remarks || "").trim();

  if (existing?.id) {
    const txPayload = {
      ownerUid: uid,
      txCode: existing.txCode,
      customerId: customer.id,
      customerName: customer.displayName,
      ipoId: ipo.id,
      ipoName: ipo.ipoName,
      tradingAccountId: trading.id,
      tradingAccountLabel: `${trading.brokerName} (${trading.tradingCode})`,
      transactionType,
      transactionDate,
      quantity,
      pricePerShare,
      grossAmount,
      brokerage,
      otherCharges,
      netAmount,
      settlementStatus,
      postToLedger,
      remarks,
      updatedAt: serverTimestamp()
    };

    await updateDoc(doc(db, "users", uid, "ipoTransactions", existing.id), txPayload);

    const linkedSnap = await getDocs(
      query(collection(db, "users", uid, "tradingLedger"), where("linkedTransactionId", "==", existing.id))
    );
    const debitAmount = transactionType === "Buy" ? netAmount : 0;
    const creditAmount = transactionType === "Sell" ? netAmount : 0;
    const ledgerPatch = {
      date: transactionDate,
      tradingAccountId: trading.id,
      tradingAccountLabel: `${trading.brokerName} (${trading.tradingCode})`,
      customerId: customer.id,
      customerName: customer.displayName,
      transactionType: transactionType === "Buy" ? "IPO Purchase" : "Share Sale Proceeds",
      debitAmount,
      creditAmount,
      description: `${ipo.ipoName} (${transactionType} ${quantity} @ ${pricePerShare})`,
      referenceNumber: existing.txCode,
      linkedIpoId: ipo.id
    };

    if (postToLedger) {
      if (!linkedSnap.empty) {
        await updateDoc(linkedSnap.docs[0].ref, ledgerPatch);
        for (const extra of linkedSnap.docs.slice(1)) {
          await deleteDoc(extra.ref);
        }
      } else {
        await addDoc(collection(db, "users", uid, "tradingLedger"), {
          ownerUid: uid,
          ledgerCode: generateCode("LDG"),
          ...ledgerPatch,
          balanceAfter: 0,
          linkedTransactionId: existing.id,
          adjustmentReason: "",
          createdAt: serverTimestamp()
        });
      }
    } else {
      for (const d of linkedSnap.docs) {
        await deleteDoc(d.ref);
      }
    }

    if (existing.tradingAccountId && existing.tradingAccountId !== trading.id) {
      await recomputeTradingAccountLedger(uid, existing.tradingAccountId);
    }
    if (postToLedger || !linkedSnap.empty) {
      await recomputeTradingAccountLedger(uid, trading.id);
    }

    await recordAuditEvent({
      action: "IPO_TRANSACTION_UPDATED",
      entityType: "ipoTransaction",
      entityId: existing.id,
      summary: `Updated IPO trade ${existing.txCode} (${ipo.ipoName}).`
    });
    return existing.id;
  }

  const txRef = doc(collection(db, "users", uid, "ipoTransactions"));
  const txCode = generateCode("ITX");

  if (postToLedger) {
    const acctRef = doc(db, "users", uid, "tradingAccounts", trading.id);
    const ledgerRef = doc(collection(db, "users", uid, "tradingLedger"));

    await runTransaction(db, async (tx) => {
      const acctSnap = await tx.get(acctRef);
      if (!acctSnap.exists()) throw new Error("Trading account not found.");
      const prevBal = roundCurrency(acctSnap.data().currentBalance || 0);
      const debitAmount = transactionType === "Buy" ? netAmount : 0;
      const creditAmount = transactionType === "Sell" ? netAmount : 0;
      const nextBal = roundCurrency(prevBal + creditAmount - debitAmount);

      tx.update(acctRef, { currentBalance: nextBal, updatedAt: serverTimestamp() });
      tx.set(txRef, {
        ownerUid: uid,
        txCode,
        customerId: customer.id,
        customerName: customer.displayName,
        ipoId: ipo.id,
        ipoName: ipo.ipoName,
        tradingAccountId: trading.id,
        tradingAccountLabel: `${trading.brokerName} (${trading.tradingCode})`,
        transactionType,
        transactionDate,
        quantity,
        pricePerShare,
        grossAmount,
        brokerage,
        otherCharges,
        netAmount,
        settlementStatus,
        postToLedger: true,
        remarks,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp()
      });
      tx.set(ledgerRef, {
        ownerUid: uid,
        ledgerCode: generateCode("LDG"),
        date: transactionDate,
        tradingAccountId: trading.id,
        tradingAccountLabel: `${trading.brokerName} (${trading.tradingCode})`,
        customerId: customer.id,
        customerName: customer.displayName,
        transactionType: transactionType === "Buy" ? "IPO Purchase" : "Share Sale Proceeds",
        debitAmount,
        creditAmount,
        balanceAfter: nextBal,
        description: `${ipo.ipoName} (${transactionType} ${quantity} @ ${pricePerShare})`,
        referenceNumber: txCode,
        linkedIpoId: ipo.id,
        linkedTransactionId: txRef.id,
        adjustmentReason: "",
        createdAt: serverTimestamp()
      });
    });
  } else {
    await setDoc(txRef, {
      ownerUid: uid,
      txCode,
      customerId: customer.id,
      customerName: customer.displayName,
      ipoId: ipo.id,
      ipoName: ipo.ipoName,
      tradingAccountId: trading.id,
      tradingAccountLabel: `${trading.brokerName} (${trading.tradingCode})`,
      transactionType,
      transactionDate,
      quantity,
      pricePerShare,
      grossAmount,
      brokerage,
      otherCharges,
      netAmount,
      settlementStatus,
      postToLedger: false,
      remarks,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp()
    });
  }

  return txRef.id;
}

export async function deleteIpoTransaction(tx) {
  const uid = requireOwnerUid();
  if (!tx?.id) throw new Error("Transaction not found.");

  await deleteDoc(doc(db, "users", uid, "ipoTransactions", tx.id));

  const linkedSnap = await getDocs(
    query(collection(db, "users", uid, "tradingLedger"), where("linkedTransactionId", "==", tx.id))
  );
  for (const d of linkedSnap.docs) {
    await deleteDoc(d.ref);
  }

  const linkedRefundsSnap = await getDocs(
    query(collection(db, "users", uid, "ipoRefunds"), where("transactionId", "==", tx.id))
  );
  for (const d of linkedRefundsSnap.docs) {
    await deleteDoc(d.ref);
  }

  if ((tx.postToLedger || !linkedSnap.empty) && tx.tradingAccountId) {
    await recomputeTradingAccountLedger(uid, tx.tradingAccountId);
  }

  await recordAuditEvent({
    action: "IPO_TRANSACTION_DELETED",
    entityType: "ipoTransaction",
    entityId: tx.id,
    summary: `Deleted IPO trade ${tx.txCode} (${tx.ipoName}).`
  });
}

export function calculateIpoPositionMetrics(transactions) {
  let boughtQty = 0;
  let soldQty = 0;
  let totalBuyNet = 0;
  let totalSellNet = 0;
  let totalBrokerage = 0;
  let totalOtherCharges = 0;

  // Compute weighted average cost basis for realized P&L on sold shares
  const sorted = [...transactions]
    .filter((t) => t.settlementStatus !== "Cancelled")
    .sort((a, b) => {
      const dateCmp = String(a.transactionDate || "").localeCompare(String(b.transactionDate || ""));
      if (dateCmp !== 0) return dateCmp;
      const aRank = a.transactionType === "Buy" ? 0 : 1;
      const bRank = b.transactionType === "Buy" ? 0 : 1;
      return aRank - bRank;
    });

  let openQty = 0;
  let openCost = 0;
  let realizedPnl = 0;

  for (const tx of sorted) {
    const qty = Number(tx.quantity || 0);
    const net = Number(tx.netAmount || 0);
    totalBrokerage += Number(tx.brokerage || 0);
    totalOtherCharges += Number(tx.otherCharges || 0);

    if (tx.transactionType === "Buy") {
      boughtQty += qty;
      totalBuyNet += net;
      openQty += qty;
      openCost += net;
    } else {
      soldQty += qty;
      totalSellNet += net;
      if (openQty > 0) {
        const avgCostPerShare = openCost / openQty;
        const matchedQty = Math.min(qty, openQty);
        const costOfSold = avgCostPerShare * matchedQty;
        realizedPnl += net - costOfSold;
        openQty -= matchedQty;
        openCost -= costOfSold;
      } else {
        realizedPnl += net;
      }
    }
  }

  return {
    boughtQty,
    soldQty,
    remainingQty: Math.max(0, boughtQty - soldQty),
    totalBuyNet: roundCurrency(totalBuyNet),
    totalSellNet: roundCurrency(totalSellNet),
    totalBrokerage: roundCurrency(totalBrokerage),
    totalOtherCharges: roundCurrency(totalOtherCharges),
    realizedPnl: roundCurrency(realizedPnl)
  };
}

export function computeApplicationPendingRefund(app, ipoRefunds = []) {
  if (!["Refund Pending", "Not Allotted", "Partially Allotted"].includes(app.applicationStatus)) {
    return 0;
  }
  const recordedRefunds = ipoRefunds
    .filter((r) => r.applicationId === app.id && r.refundStatus !== "Failed")
    .reduce((sum, r) => sum + Number(r.refundAmount || 0), 0);
  const effectiveRefunded = Math.max(Number(app.refundAmount || 0), recordedRefunds);
  return roundCurrency(
    Math.max(0, Number(app.appliedAmount || 0) - Number(app.allottedAmount || 0) - effectiveRefunded)
  );
}

export function computeTotalIpoInvestment(ipoApps = []) {
  const activeStatuses = new Set(["Applied", "Mandate Pending", "Mandate Approved"]);
  return roundCurrency(
    ipoApps.reduce((sum, a) => {
      if (a.applicationStatus === "Cancelled" || a.applicationStatus === "Not Allotted") {
        return sum;
      }
      if (Number(a.allottedAmount || 0) > 0) {
        return sum + Number(a.allottedAmount);
      }
      if (a.allotmentStatus === "Allotted" || a.allotmentStatus === "Partially Allotted" || activeStatuses.has(a.applicationStatus)) {
        return sum + Number(a.appliedAmount || 0);
      }
      return sum;
    }, 0)
  );
}

export function computePendingSellRefunds(ipoTransactions = []) {
  return ipoTransactions.filter(
    (t) => t.transactionType === "Sell" && t.settlementStatus === "Pending"
  );
}

export async function settlePendingSellRefund(tx, input) {
  const uid = requireOwnerUid();
  if (!tx?.id || tx.transactionType !== "Sell") {
    throw new Error("Select a valid Pending Sell transaction.");
  }

  const grossAmount = roundCurrency(
    tx.grossAmount || Number(tx.quantity || 0) * Number(tx.pricePerShare || 0)
  );
  const receivedAmount = roundCurrency(input.receivedAmount);
  if (receivedAmount <= 0) {
    throw new Error("Amount received must be greater than zero.");
  }
  if (receivedAmount > grossAmount) {
    throw new Error(
      `Amount received (${receivedAmount}) cannot exceed gross sale value (${grossAmount}).`
    );
  }

  const chargesDiff = roundCurrency(Math.max(0, grossAmount - receivedAmount));
  const refundDate = String(input.refundDate || new Date().toISOString().split("T")[0]).trim();
  const referenceNumber = String(input.referenceNumber || tx.txCode || "").trim();
  const notes = String(input.notes || "").trim();
  const bank = input.bankAccountId
    ? storeState.bankAccounts.find((b) => b.id === input.bankAccountId)
    : null;
  const postToLedger = Boolean(input.postToLedger) && Boolean(tx.tradingAccountId);

  const txRef = doc(db, "users", uid, "ipoTransactions", tx.id);
  await updateDoc(txRef, {
    brokerage: chargesDiff,
    otherCharges: 0,
    netAmount: receivedAmount,
    settlementStatus: "Settled",
    postToLedger,
    updatedAt: serverTimestamp()
  });

  if (postToLedger && tx.tradingAccountId) {
    const trading = storeState.tradingAccounts.find((t) => t.id === tx.tradingAccountId);
    const linkedSnap = await getDocs(
      query(collection(db, "users", uid, "tradingLedger"), where("linkedTransactionId", "==", tx.id))
    );
    const ledgerPatch = {
      date: refundDate,
      tradingAccountId: tx.tradingAccountId,
      tradingAccountLabel: trading
        ? `${trading.brokerName} (${trading.tradingCode})`
        : tx.tradingAccountLabel,
      customerId: tx.customerId,
      customerName: tx.customerName,
      transactionType: "Share Sale Proceeds",
      debitAmount: 0,
      creditAmount: receivedAmount,
      description: `${tx.ipoName} (Sell ${tx.quantity} @ ${tx.pricePerShare} · Refunded)`,
      referenceNumber: tx.txCode,
      linkedIpoId: tx.ipoId
    };
    if (!linkedSnap.empty) {
      await updateDoc(linkedSnap.docs[0].ref, ledgerPatch);
    } else {
      await addDoc(collection(db, "users", uid, "tradingLedger"), {
        ownerUid: uid,
        ledgerCode: generateCode("LDG"),
        ...ledgerPatch,
        balanceAfter: 0,
        linkedTransactionId: tx.id,
        adjustmentReason: "",
        createdAt: serverTimestamp()
      });
    }
    await recomputeTradingAccountLedger(uid, tx.tradingAccountId);
  }

  const refundRef = await addDoc(collection(db, "users", uid, "ipoRefunds"), {
    ownerUid: uid,
    customerId: tx.customerId,
    customerName: tx.customerName,
    ipoId: tx.ipoId,
    ipoName: tx.ipoName,
    applicationId: "",
    applicationNumber: "",
    transactionId: tx.id,
    txCode: tx.txCode,
    bankAccountId: bank?.id || "",
    bankAccountLabel: bank
      ? `${bank.bankName} (${bank.accountNumberMasked})`
      : tx.tradingAccountLabel || "",
    grossAmount,
    refundAmount: receivedAmount,
    chargesDeducted: chargesDiff,
    refundDate,
    referenceNumber,
    refundStatus: "Completed",
    notes,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp()
  });

  await recordAuditEvent({
    action: "IPO_SELL_REFUND_COMPLETED",
    entityType: "ipoRefund",
    entityId: refundRef.id,
    summary: `Settled ${tx.txCode} (${tx.ipoName}): received ${receivedAmount}, brokerage & charges ${chargesDiff}.`
  });

  return refundRef.id;
}

export async function saveIpoRefund(input, existing = null) {
  const uid = requireOwnerUid();
  const refundAmount = roundCurrency(input.refundAmount);
  if (refundAmount <= 0) {
    throw new Error("Refund amount must be greater than zero.");
  }

  if (existing?.transactionId) {
    const linkedTx = storeState.ipoTransactions.find((t) => t.id === existing.transactionId);
    const grossAmount = roundCurrency(existing.grossAmount || linkedTx?.grossAmount || refundAmount);
    if (refundAmount > grossAmount) {
      throw new Error(`Refund amount (${refundAmount}) cannot exceed gross sale value (${grossAmount}).`);
    }
    const chargesDeducted = roundCurrency(Math.max(0, grossAmount - refundAmount));
    const bank = input.bankAccountId
      ? storeState.bankAccounts.find((b) => b.id === input.bankAccountId)
      : null;

    await updateDoc(doc(db, "users", uid, "ipoRefunds", existing.id), {
      bankAccountId: bank?.id || "",
      bankAccountLabel: bank
        ? `${bank.bankName} (${bank.accountNumberMasked})`
        : existing.bankAccountLabel || "",
      grossAmount,
      refundAmount,
      chargesDeducted,
      refundDate: String(input.refundDate || existing.refundDate || "").trim(),
      referenceNumber: String(input.referenceNumber ?? existing.referenceNumber ?? "").trim(),
      refundStatus: String(input.refundStatus || "Completed"),
      notes: String(input.notes ?? existing.notes ?? "").trim(),
      updatedAt: serverTimestamp()
    });

    if (linkedTx) {
      await updateDoc(doc(db, "users", uid, "ipoTransactions", linkedTx.id), {
        brokerage: chargesDeducted,
        otherCharges: 0,
        netAmount: refundAmount,
        updatedAt: serverTimestamp()
      });
      if (linkedTx.postToLedger && linkedTx.tradingAccountId) {
        const linkedSnap = await getDocs(
          query(collection(db, "users", uid, "tradingLedger"), where("linkedTransactionId", "==", linkedTx.id))
        );
        if (!linkedSnap.empty) {
          await updateDoc(linkedSnap.docs[0].ref, { creditAmount: refundAmount });
          await recomputeTradingAccountLedger(uid, linkedTx.tradingAccountId);
        }
      }
    }
    return existing.id;
  }

  const app = input.applicationId
    ? storeState.ipoApplications.find((a) => a.id === input.applicationId)
    : null;
  const bank = input.bankAccountId
    ? storeState.bankAccounts.find((b) => b.id === input.bankAccountId)
    : null;
  if (!app) {
    throw new Error("Select a valid IPO Allotment or Pending Sell entry.");
  }

  const payload = {
    ownerUid: uid,
    customerId: app.customerId,
    customerName: app.customerName,
    ipoId: app.ipoId,
    ipoName: app.ipoName,
    applicationId: app.id,
    applicationNumber: app.applicationNumber || "",
    bankAccountId: bank?.id || "",
    bankAccountLabel: bank ? `${bank.bankName} (${bank.accountNumberMasked})` : "",
    refundAmount,
    refundDate: String(input.refundDate || "").trim(),
    referenceNumber: String(input.referenceNumber || "").trim(),
    refundStatus: String(input.refundStatus || "Completed"),
    notes: String(input.notes || "").trim(),
    updatedAt: serverTimestamp()
  };

  if (existing?.id) {
    await updateDoc(doc(db, "users", uid, "ipoRefunds", existing.id), payload);
    return existing.id;
  }
  const ref = await addDoc(collection(db, "users", uid, "ipoRefunds"), {
    ...payload,
    createdAt: serverTimestamp()
  });
  return ref.id;
}

export async function deleteIpoRefund(refund) {
  const uid = requireOwnerUid();
  if (!refund?.id) throw new Error("Refund record not found.");
  await deleteDoc(doc(db, "users", uid, "ipoRefunds", refund.id));

  if (refund.transactionId) {
    const txRef = doc(db, "users", uid, "ipoTransactions", refund.transactionId);
    const txSnap = await getDoc(txRef).catch(() => null);
    if (txSnap?.exists()) {
      const txData = txSnap.data();
      await updateDoc(txRef, {
        brokerage: 0,
        otherCharges: 0,
        netAmount: roundCurrency(refund.grossAmount || txData.grossAmount || 0),
        settlementStatus: "Pending",
        postToLedger: false,
        updatedAt: serverTimestamp()
      });
      const linkedSnap = await getDocs(
        query(collection(db, "users", uid, "tradingLedger"), where("linkedTransactionId", "==", refund.transactionId))
      );
      for (const d of linkedSnap.docs) {
        await deleteDoc(d.ref);
      }
      if (!linkedSnap.empty && txData.tradingAccountId) {
        await recomputeTradingAccountLedger(uid, txData.tradingAccountId);
      }
    }
  }

  await recordAuditEvent({
    action: "IPO_REFUND_DELETED",
    entityType: "ipoRefund",
    entityId: refund.id,
    summary: `Deleted IPO refund for ${refund.ipoName}${refund.txCode ? ` (${refund.txCode})` : ""}.`
  });
}

// ---------- Fixed Deposits ----------

export async function saveFixedDeposit(input, existing = null) {
  const uid = requireOwnerUid();
  const customer = storeState.customers.find((c) => c.id === input.customerId);
  const bank = storeState.bankAccounts.find((b) => b.id === input.bankAccountId);
  if (!customer || !bank) {
    throw new Error("Customer and Bank Account are required.");
  }

  const principalAmount = roundCurrency(input.principalAmount);
  const interestRate = roundCurrency(input.interestRate);
  const maturityAmount = roundCurrency(input.maturityAmount);
  if (principalAmount <= 0 || maturityAmount < principalAmount) {
    throw new Error("Principal must be positive and maturity amount must be >= principal.");
  }

  const expectedInterest = roundCurrency(maturityAmount - principalAmount);
  const payload = {
    ownerUid: uid,
    customerId: customer.id,
    customerName: customer.displayName,
    bankAccountId: bank.id,
    bankAccountLabel: `${bank.bankName} (${bank.accountNumberMasked})`,
    bankName: bank.bankName,
    fdNumber: String(input.fdNumber || "").trim(),
    principalAmount,
    interestRate,
    interestType: String(input.interestType || "Cumulative"),
    startDate: String(input.startDate || "").trim(),
    maturityDate: String(input.maturityDate || "").trim(),
    maturityAmount,
    expectedInterest,
    interestPayoutFrequency: String(input.interestPayoutFrequency || "On Maturity"),
    status: String(input.status || "Active"),
    notes: String(input.notes || "").trim(),
    updatedAt: serverTimestamp()
  };

  if (existing?.id) {
    await updateDoc(doc(db, "users", uid, "fixedDeposits", existing.id), payload);
    return existing.id;
  }
  const ref = await addDoc(collection(db, "users", uid, "fixedDeposits"), {
    ...payload,
    createdAt: serverTimestamp()
  });
  return ref.id;
}

// ---------- Mutual Funds ----------

export async function saveMutualFund(input, existing = null) {
  const uid = requireOwnerUid();
  const customer = storeState.customers.find((c) => c.id === input.customerId);
  if (!customer) throw new Error("Select a valid customer.");

  const investedAmount = roundCurrency(input.investedAmount);
  const unitsPurchased = roundCurrency(input.unitsPurchased);
  const navAtPurchase = roundCurrency(input.navAtPurchase);
  const currentUnits = roundCurrency(input.currentUnits ?? unitsPurchased);
  const manualValuation =
    input.manualValuation === "" || input.manualValuation === null || input.manualValuation === undefined
      ? null
      : roundCurrency(input.manualValuation);

  if (investedAmount <= 0 || unitsPurchased <= 0 || navAtPurchase <= 0) {
    throw new Error("Invested amount, units purchased, and NAV must be positive.");
  }

  const payload = {
    ownerUid: uid,
    customerId: customer.id,
    customerName: customer.displayName,
    amcName: String(input.amcName || "").trim(),
    schemeName: String(input.schemeName || "").trim(),
    schemeCategory: String(input.schemeCategory || "Equity"),
    folioNumber: String(input.folioNumber || "").trim(),
    investmentType: input.investmentType === "SIP" ? "SIP" : "Lumpsum",
    investmentDate: String(input.investmentDate || "").trim(),
    investedAmount,
    unitsPurchased,
    navAtPurchase,
    currentUnits,
    manualValuation,
    valuationUpdatedAt: manualValuation !== null ? new Date().toISOString().split("T")[0] : "",
    redemptions: existing?.redemptions || [],
    redemptionAmount: roundCurrency(existing?.redemptionAmount || 0),
    redemptionDate: existing?.redemptionDate || "",
    status:
      currentUnits <= 0
        ? "Redeemed"
        : currentUnits < unitsPurchased
          ? "Partially Redeemed"
          : "Active",
    notes: String(input.notes || "").trim(),
    updatedAt: serverTimestamp()
  };

  if (existing?.id) {
    await updateDoc(doc(db, "users", uid, "mutualFunds", existing.id), payload);
    return existing.id;
  }
  const ref = await addDoc(collection(db, "users", uid, "mutualFunds"), {
    ...payload,
    createdAt: serverTimestamp()
  });
  return ref.id;
}

export async function recordMutualFundRedemption(mfId, redemption) {
  const uid = requireOwnerUid();
  const mf = storeState.mutualFunds.find((m) => m.id === mfId);
  if (!mf) throw new Error("Mutual fund record not found.");

  const units = roundCurrency(redemption.units);
  const amount = roundCurrency(redemption.amount);
  const nav = roundCurrency(redemption.nav || (units > 0 ? amount / units : 0));
  const date = String(redemption.date || new Date().toISOString().split("T")[0]);

  if (units <= 0 || units > mf.currentUnits) {
    throw new Error(`Redemption units must be between 0.01 and ${mf.currentUnits}.`);
  }
  if (amount <= 0) {
    throw new Error("Redemption amount must be positive.");
  }

  const nextUnits = roundCurrency(mf.currentUnits - units);
  const nextRedemptionAmount = roundCurrency((mf.redemptionAmount || 0) + amount);
  const nextHistory = [
    ...(Array.isArray(mf.redemptions) ? mf.redemptions : []),
    {
      date,
      units,
      amount,
      nav,
      remarks: String(redemption.remarks || "").trim()
    }
  ].slice(-100);

  await updateDoc(doc(db, "users", uid, "mutualFunds", mfId), {
    currentUnits: nextUnits,
    redemptions: nextHistory,
    redemptionAmount: nextRedemptionAmount,
    redemptionDate: date,
    status: nextUnits <= 0 ? "Redeemed" : "Partially Redeemed",
    updatedAt: serverTimestamp()
  });
}

// ---------- Preferences (Brokerage Rules) ----------

export async function saveBrokeragePreferences(input) {
  const uid = requireOwnerUid();
  const defaultBrokerageType = input.defaultBrokerageType === "percentage" ? "percentage" : "flat";
  const defaultBrokerageValue = roundCurrency(input.defaultBrokerageValue || 0);
  const defaultOtherChargesRate = roundCurrency(input.defaultOtherChargesRate || 0);

  await setDoc(doc(db, "users", uid, "settings", "preferences"), {
    ownerUid: uid,
    defaultBrokerageType,
    defaultBrokerageValue,
    defaultOtherChargesRate,
    updatedAt: serverTimestamp()
  });
}

// ---------- Customer Platform Passwords ----------

const PASSWORD_CATEGORIES = [
  "Broker / Trading",
  "Banking",
  "Demat / Depository",
  "Mutual Fund",
  "Government / Tax",
  "Email",
  "Other"
];

export async function savePasswordEntry(input, existing = null) {
  const uid = requireOwnerUid();
  const customer = storeState.customers.find((c) => c.id === input.customerId);
  if (!customer) throw new Error("Select a valid customer.");

  const platformName = String(input.platformName || "").trim();
  const platformCategory = PASSWORD_CATEGORIES.includes(input.platformCategory)
    ? input.platformCategory
    : "Other";
  const loginUrl = String(input.loginUrl || "").trim();
  const username = String(input.username || "").trim();
  const notes = String(input.notes || "").trim();

  if (!platformName || platformName.length > 100) {
    throw new Error("Platform name must be between 1 and 100 characters.");
  }
  if (!username || username.length > 150) {
    throw new Error("Username / Login ID must be between 1 and 150 characters.");
  }
  if (loginUrl && !/^https?:\/\/.+/i.test(loginUrl)) {
    throw new Error("Login URL must start with https:// or http://.");
  }

  const rawPassword = String(input.password || "").trim();
  let passwordEnc = existing?.passwordEnc || null;
  if (rawPassword) {
    if (rawPassword.length > 200) {
      throw new Error("Password must be 200 characters or fewer.");
    }
    passwordEnc = await encryptSensitiveValue(rawPassword);
  }
  if (!passwordEnc) {
    throw new Error("Password is required.");
  }

  const rawTpin = String(input.tpin || "").trim();
  let tpinEnc = null;
  if (rawTpin) {
    if (rawTpin.length > 100) {
      throw new Error("PIN / TPIN must be 100 characters or fewer.");
    }
    tpinEnc = await encryptSensitiveValue(rawTpin);
  }

  const payload = {
    ownerUid: uid,
    customerId: customer.id,
    customerName: customer.displayName,
    platformName,
    platformCategory,
    loginUrl,
    username,
    passwordEnc,
    tpinEnc,
    notes,
    updatedAt: serverTimestamp()
  };

  if (existing?.id) {
    await updateDoc(doc(db, "users", uid, "passwords", existing.id), payload);
    await recordAuditEvent({
      action: "PASSWORD_UPDATED",
      entityType: "password",
      entityId: existing.id,
      summary: `Updated ${platformName} credentials for ${customer.displayName}.`
    });
    return existing.id;
  }

  const ref = await addDoc(collection(db, "users", uid, "passwords"), {
    ...payload,
    createdAt: serverTimestamp()
  });
  await recordAuditEvent({
    action: "PASSWORD_CREATED",
    entityType: "password",
    entityId: ref.id,
    summary: `Saved ${platformName} credentials for ${customer.displayName}.`
  });
  return ref.id;
}

export async function deletePasswordEntry(entry) {
  const uid = requireOwnerUid();
  if (!entry?.id) throw new Error("Password entry not found.");
  await deleteDoc(doc(db, "users", uid, "passwords", entry.id));
  await recordAuditEvent({
    action: "PASSWORD_DELETED",
    entityType: "password",
    entityId: entry.id,
    summary: `Deleted ${entry.platformName} credentials for ${entry.customerName}.`
  });
}
