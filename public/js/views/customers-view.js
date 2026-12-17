/**
 * Customer Management & Customer Detail Profile View (Phase 2).
 * Handles Customer CRUD, encrypted Aadhaar/PAN masking & authorized reveal,
 * Bank Accounts, Trading Accounts, and PCI-compliant Card metadata.
 */

import { createIcon } from "/js/icons.js";
import { recordAuditEvent } from "/js/services/audit-service.js";
import { runBackgroundTask } from "/js/services/background-tasks.js";
import {
  decryptSensitiveValue,
  getCachedDecryptedValue,
  isVaultUnlocked,
  subscribeVaultStatus
} from "/js/services/crypto-vault.js";
import {
  deleteCustomerSafely,
  getCustomerLinkedCounts,
  saveBankAccount,
  saveCardMetadata,
  saveCustomer,
  saveTradingAccount,
  toggleBankAccountArchive,
  toggleCustomerArchive,
  toggleTradingAccountArchive
} from "/js/services/portfolio-store.js";
import { ROUTES } from "/js/router.js";
import { renderAvatar } from "/js/ui.js";
import { buildPasswordsTable, openPasswordModal } from "/js/views/passwords-view.js";
import {
  createDataTable,
  createEmptyState,
  createField,
  createFormSection,
  createPageHeader,
  createStatCard,
  createVaultTextNode,
  el,
  ensureVaultUnlocked,
  formatInr,
  formatShortDate,
  getToneForStatus,
  openConfirmDialog,
  openModalDialog,
  statusBadge
} from "/js/views/components.js";
import {
  calculateAgeFromDob,
  isValidAadhaar,
  isValidHttpsUrl,
  isValidIfsc,
  isValidLastFourDigits,
  isValidMobile,
  isValidPan,
  setFieldCustomValidator
} from "/js/validation.js";

const revealedSecretCache = new Map();
let revealedCustomerScope = null;

subscribeVaultStatus((v) => {
  if (!v.unlocked) {
    revealedSecretCache.clear();
  }
});

export function clearRevealedSecrets() {
  revealedSecretCache.clear();
  revealedCustomerScope = null;
}

async function openCustomerModal(existing = null) {
  const unlocked = isVaultUnlocked();
  const currentAadhaarLabel =
    unlocked && existing?.aadhaarEnc
      ? (getCachedDecryptedValue(existing.aadhaarEnc) ?? (await decryptSensitiveValue(existing.aadhaarEnc).catch(() => existing.aadhaarMasked)))
      : existing?.aadhaarMasked || "";
  const currentPanLabel =
    unlocked && existing?.panEnc
      ? (getCachedDecryptedValue(existing.panEnc) ?? (await decryptSensitiveValue(existing.panEnc).catch(() => existing.panMasked)))
      : existing?.panMasked || "";

  openModalDialog({
    title: existing ? `Edit Customer · ${existing.customerCode}` : "Add New Customer",
    subtitle: unlocked
      ? "Encryption Vault is unlocked — Aadhaar and PAN are encrypted client-side (AES-256-GCM) and shown unmasked."
      : "Aadhaar and PAN are encrypted client-side (AES-256-GCM) and masked while the vault is locked.",
    wide: true,
    buildBody: ({ closeDialog, showError, clearError, bindFormValidation }) => {
      const fullNameF = createField({
        id: "cust-full-name",
        label: "Full Name",
        value: existing?.fullName || "",
        required: true,
        attrs: { minlength: "2", maxlength: "100", autocomplete: "off" }
      });
      const displayNameF = createField({
        id: "cust-display-name",
        label: "Display / Short Name",
        value: existing?.displayName || "",
        required: true,
        attrs: { minlength: "2", maxlength: "50", autocomplete: "off" }
      });
      const dobF = createField({
        id: "cust-dob",
        label: "Date of Birth",
        type: "date",
        value: existing?.dateOfBirth || "",
        required: false,
        attrs: { max: new Date().toISOString().split("T")[0] }
      });
      const agePreviewF = createField({
        id: "cust-age",
        label: "Calculated Age",
        value: typeof existing?.age === "number" ? `${existing.age} years` : "—",
        attrs: { readonly: true }
      });
      const aadhaarF = createField({
        id: "cust-aadhaar",
        label: currentAadhaarLabel ? `Aadhaar Number (Current: ${currentAadhaarLabel})` : "Aadhaar Number",
        value: "",
        hint: currentAadhaarLabel ? "Leave blank to keep existing encrypted Aadhaar." : "12 digits (encrypted before storage).",
        attrs: { maxlength: "14", inputmode: "numeric", placeholder: "1234 5678 9012", autocomplete: "off" }
      });
      const panF = createField({
        id: "cust-pan",
        label: currentPanLabel ? `PAN Number (Current: ${currentPanLabel})` : "PAN Number",
        value: "",
        hint: currentPanLabel ? "Leave blank to keep existing encrypted PAN." : "10 characters (e.g. ABCDE1234F).",
        attrs: { maxlength: "10", placeholder: "ABCDE1234F", autocomplete: "off" }
      });
      const mobileF = createField({
        id: "cust-mobile",
        label: "Mobile Number",
        type: "tel",
        value: existing?.mobile || "",
        required: false,
        attrs: { maxlength: "15", placeholder: "+91 9876543210" }
      });
      const emailF = createField({
        id: "cust-email",
        label: "Email Address",
        type: "email",
        value: existing?.email || "",
        attrs: { maxlength: "254", placeholder: "customer@example.com" }
      });
      const photoF = createField({
        id: "cust-photo",
        label: "Profile Photograph URL",
        type: "url",
        value: existing?.photoURL || "",
        attrs: { maxlength: "500", placeholder: "https://example.com/photo.jpg" }
      });
      const addressF = createField({
        id: "cust-address",
        label: "Address",
        type: "textarea",
        value: existing?.address || "",
        attrs: { maxlength: "500" }
      });
      const notesF = createField({
        id: "cust-notes",
        label: "Additional Notes",
        type: "textarea",
        value: existing?.notes || "",
        hint: "Do not store passwords, PINs, or CVVs in notes.",
        attrs: { maxlength: "1000" }
      });

      const dobInput = dobF.querySelector("input");
      const ageInput = agePreviewF.querySelector("input");
      const aadhaarInput = aadhaarF.querySelector("input");
      const panInput = panF.querySelector("input");
      const mobileInput = mobileF.querySelector("input");
      const photoInput = photoF.querySelector("input");

      dobInput.addEventListener("change", () => {
        const age = calculateAgeFromDob(dobInput.value);
        ageInput.value = age !== null && age >= 0 ? `${age} years` : "—";
      });

      setFieldCustomValidator(aadhaarInput, (v) => (isValidAadhaar(v) ? "" : "Enter a valid 12-digit Aadhaar number."));
      setFieldCustomValidator(panInput, (v) => (isValidPan(v) ? "" : "Enter a valid 10-character PAN (e.g. ABCDE1234F)."));
      setFieldCustomValidator(mobileInput, (v) => (!v.trim() || isValidMobile(v) ? "" : "Enter a valid mobile number (10–15 digits)."));
      setFieldCustomValidator(photoInput, (v) => (isValidHttpsUrl(v) ? "" : "Enter a valid https:// image URL."));

      const submitBtn = el("button", { type: "submit", class: "btn btn-primary" }, existing ? "Save Customer" : "Create Customer");
      const form = el(
        "form",
        { class: "auth-form", novalidate: true },
        createFormSection(
          "Identity & KYC Details",
          el("div", { class: "form-grid-2" }, fullNameF, displayNameF),
          el("div", { class: "form-grid-2" }, dobF, agePreviewF),
          el("div", { class: "form-grid-2" }, aadhaarF, panF)
        ),
        createFormSection(
          "Contact & Address",
          el("div", { class: "form-grid-2" }, mobileF, emailF),
          addressF
        ),
        createFormSection("Profile & Notes", photoF, notesF),
        el(
          "div",
          { class: "modal-actions" },
          el("button", { type: "button", class: "btn btn-secondary", onClick: () => closeDialog("cancel") }, "Cancel"),
          submitBtn
        )
      );

      const validate = bindFormValidation(form);
      form.addEventListener("submit", async (e) => {
        e.preventDefault();
        clearError();
        if (!validate()) return;

        const hasSensitiveInput = Boolean(aadhaarInput.value.trim() || panInput.value.trim());
        if (hasSensitiveInput) {
          const unlocked = await ensureVaultUnlocked();
          if (!unlocked) {
            showError("Encryption Vault unlock is required to encrypt Aadhaar or PAN.");
            return;
          }
        }

        const payload = {
          fullName: fullNameF.querySelector("input").value,
          displayName: displayNameF.querySelector("input").value,
          dateOfBirth: dobInput.value,
          aadhaar: aadhaarInput.value,
          pan: panInput.value,
          mobile: mobileInput.value,
          email: emailF.querySelector("input").value,
          photoURL: photoInput.value,
          address: addressF.querySelector("textarea").value,
          notes: notesF.querySelector("textarea").value
        };
        const label = payload.displayName.trim() || existing?.displayName || "customer";
        closeDialog("submitted");
        runBackgroundTask({
          title: existing ? `Updating customer "${label}"…` : `Saving customer "${label}"…`,
          successMessage: existing
            ? `Customer "${label}" updated successfully.`
            : `Customer "${label}" saved successfully.`,
          errorMessage: existing ? `Failed to update "${label}"` : `Failed to save "${label}"`,
          dedupeKey: existing?.id ? `save:customer:${existing.id}` : "",
          lockKeys: [
            ...(hasSensitiveInput ? ["vault:write"] : []),
            ...(existing?.id ? [`customer:${existing.id}`] : [])
          ],
          retryable: true,
          task: () => saveCustomer(payload, existing)
        });
      });

      return form;
    }
  });
}

export async function openBankAccountModal(customerId, customers, existing = null) {
  const unlocked = isVaultUnlocked();
  const currentAcctLabel =
    unlocked && existing?.accountNumberEnc
      ? (getCachedDecryptedValue(existing.accountNumberEnc) ?? (await decryptSensitiveValue(existing.accountNumberEnc).catch(() => existing.accountNumberMasked)))
      : existing?.accountNumberMasked || "";

  openModalDialog({
    title: existing ? `Edit Bank Account · ${existing.bankAccountCode}` : "Add Bank Account",
    subtitle: unlocked
      ? "Encryption Vault is unlocked — account numbers are encrypted client-side (AES-256-GCM)."
      : "Account numbers are encrypted client-side (AES-256-GCM) and masked while the vault is locked.",
    wide: true,
    buildBody: ({ closeDialog, showError, clearError, bindFormValidation }) => {
      const custField = createField({
        id: "bnk-customer",
        label: "Customer",
        type: "select",
        value: existing?.customerId || customerId || "",
        required: true,
        options: customers
          .filter((c) => c.status !== "archived" || c.id === (existing?.customerId || customerId))
          .map((c) => ({ value: c.id, label: `${c.displayName} (${c.customerCode})` }))
      });
      const bankNameF = createField({
        id: "bnk-name",
        label: "Bank Name",
        value: existing?.bankName || "",
        required: true,
        attrs: { maxlength: "100", placeholder: "HDFC Bank" }
      });
      const holderF = createField({
        id: "bnk-holder",
        label: "Account Holder Name",
        value: existing?.accountHolderName || "",
        required: true,
        attrs: { maxlength: "100" }
      });
      const acctNoF = createField({
        id: "bnk-number",
        label: currentAcctLabel ? `Account Number (Current: ${currentAcctLabel})` : "Account Number",
        value: "",
        required: !existing,
        hint: existing ? "Leave blank to keep existing encrypted account number." : "Encrypted with AES-256-GCM before storage.",
        attrs: { maxlength: "26", autocomplete: "off" }
      });
      const ifscF = createField({
        id: "bnk-ifsc",
        label: "IFSC Code",
        value: existing?.ifscCode || "",
        required: true,
        attrs: { maxlength: "11", placeholder: "HDFC0001234" }
      });
      const bankCustIdF = createField({
        id: "bnk-cif",
        label: "Bank Customer ID / CIF",
        value: existing?.bankCustomerId || "",
        attrs: { maxlength: "40" }
      });
      const mobileF = createField({
        id: "bnk-mobile",
        label: "Linked Mobile Number",
        type: "tel",
        value: existing?.linkedMobile || "",
        required: true,
        attrs: { maxlength: "15" }
      });
      const branchF = createField({
        id: "bnk-branch",
        label: "Branch Name",
        value: existing?.branchName || "",
        attrs: { maxlength: "100" }
      });
      const typeF = createField({
        id: "bnk-type",
        label: "Account Type",
        type: "select",
        value: existing?.accountType || "Savings",
        required: true,
        options: ["Savings", "Current", "NRE", "NRO", "Other"]
      });
      const notesF = createField({
        id: "bnk-notes",
        label: "Additional Notes",
        type: "textarea",
        value: existing?.notes || "",
        hint: "Never store internet banking passwords, UPI PINs, or OTPs.",
        attrs: { maxlength: "500" }
      });

      const ifscInput = ifscF.querySelector("input");
      const mobileInput = mobileF.querySelector("input");
      const acctInput = acctNoF.querySelector("input");
      setFieldCustomValidator(ifscInput, (v) => (isValidIfsc(v) ? "" : "Enter a valid 11-character IFSC (e.g. HDFC0001234)."));
      setFieldCustomValidator(mobileInput, (v) => (isValidMobile(v) ? "" : "Enter a valid mobile number."));

      const submitBtn = el("button", { type: "submit", class: "btn btn-primary" }, existing ? "Save Bank Account" : "Add Bank Account");
      const form = el(
        "form",
        { class: "auth-form", novalidate: true },
        createFormSection(
          "Account Ownership",
          el("div", { class: "form-grid-2" }, custField, typeF),
          el("div", { class: "form-grid-2" }, bankNameF, holderF)
        ),
        createFormSection(
          "Banking Coordinates",
          el("div", { class: "form-grid-2" }, acctNoF, ifscF),
          el("div", { class: "form-grid-3" }, bankCustIdF, mobileF, branchF)
        ),
        createFormSection("Remarks", notesF),
        el(
          "div",
          { class: "modal-actions" },
          el("button", { type: "button", class: "btn btn-secondary", onClick: () => closeDialog("cancel") }, "Cancel"),
          submitBtn
        )
      );

      const validate = bindFormValidation(form);
      form.addEventListener("submit", async (e) => {
        e.preventDefault();
        clearError();
        if (!validate()) return;

        if (acctInput.value.trim()) {
          const unlocked = await ensureVaultUnlocked();
          if (!unlocked) {
            showError("Unlock Encryption Vault to encrypt the bank account number.");
            return;
          }
        }

        const payload = {
          customerId: custField.querySelector("select").value,
          bankName: bankNameF.querySelector("input").value,
          accountHolderName: holderF.querySelector("input").value,
          accountNumber: acctInput.value,
          ifscCode: ifscInput.value,
          bankCustomerId: bankCustIdF.querySelector("input").value,
          linkedMobile: mobileInput.value,
          branchName: branchF.querySelector("input").value,
          accountType: typeF.querySelector("select").value,
          notes: notesF.querySelector("textarea").value
        };
        const label = payload.bankName.trim() || "bank account";
        closeDialog("submitted");
        runBackgroundTask({
          title: existing ? `Updating ${label}…` : `Saving ${label}…`,
          successMessage: existing
            ? `Bank account (${label}) updated successfully.`
            : `Bank account (${label}) saved successfully.`,
          errorMessage: `Failed to save ${label}`,
          dedupeKey: existing?.id ? `save:bank:${existing.id}` : "",
          lockKeys: ["vault:write", ...(existing?.id ? [`bank:${existing.id}`] : [])],
          retryable: true,
          task: () => saveBankAccount(payload, existing)
        });
      });

      return form;
    }
  });
}

export function openTradingAccountModal(customerId, customers, existing = null) {
  openModalDialog({
    title: existing ? `Edit Trading Account · ${existing.tradingAccountCode}` : "Add Trading Account",
    subtitle: "Balances are managed exclusively through the Trading Account Ledger. Never store broker passwords or TPINs.",
    wide: true,
    buildBody: ({ closeDialog, showError, clearError, bindFormValidation }) => {
      const custField = createField({
        id: "trd-customer",
        label: "Customer",
        type: "select",
        value: existing?.customerId || customerId || "",
        required: true,
        options: customers
          .filter((c) => c.status !== "archived" || c.id === (existing?.customerId || customerId))
          .map((c) => ({ value: c.id, label: `${c.displayName} (${c.customerCode})` }))
      });
      const brokerF = createField({
        id: "trd-broker",
        label: "Broker Name",
        value: existing?.brokerName || "",
        required: true,
        attrs: { maxlength: "80", placeholder: "Zerodha / Groww / Angel One" }
      });
      const codeF = createField({
        id: "trd-code",
        label: "Trading Code / Client ID",
        value: existing?.tradingCode || "",
        required: true,
        attrs: { maxlength: "40" }
      });
      const dematF = createField({
        id: "trd-demat",
        label: "Demat / Beneficiary ID (BEN ID)",
        value: existing?.dematNumber || "",
        required: true,
        attrs: { maxlength: "30" }
      });
      const depositoryF = createField({
        id: "trd-dep",
        label: "Depository",
        type: "select",
        value: existing?.depository || "CDSL",
        required: true,
        options: ["CDSL", "NSDL"]
      });
      const holderF = createField({
        id: "trd-holder",
        label: "Account Holder Name",
        value: existing?.accountHolderName || "",
        required: true,
        attrs: { maxlength: "100" }
      });
      const mobileF = createField({
        id: "trd-mobile",
        label: "Linked Mobile",
        type: "tel",
        value: existing?.linkedMobile || "",
        required: true,
        attrs: { maxlength: "15" }
      });
      const emailF = createField({
        id: "trd-email",
        label: "Linked Email",
        type: "email",
        value: existing?.linkedEmail || "",
        attrs: { maxlength: "254" }
      });
      const openingF = !existing
        ? createField({
            id: "trd-opening",
            label: "Opening Balance (INR)",
            type: "number",
            value: "0",
            required: true,
            attrs: { min: "0", step: "0.01" }
          })
        : null;
      const notesF = createField({
        id: "trd-notes",
        label: "Additional Notes",
        type: "textarea",
        value: existing?.notes || "",
        hint: "Never store broker passwords, TPINs, or OTPs.",
        attrs: { maxlength: "500" }
      });

      const submitBtn = el("button", { type: "submit", class: "btn btn-primary" }, existing ? "Save Trading Account" : "Create Trading Account");
      const form = el(
        "form",
        { class: "auth-form", novalidate: true },
        createFormSection(
          "Broker & Demat Details",
          el("div", { class: "form-grid-2" }, custField, brokerF),
          el("div", { class: "form-grid-2" }, codeF, dematF),
          el("div", { class: "form-grid-2" }, depositoryF, holderF)
        ),
        createFormSection(
          "Contact & Opening Balance",
          el("div", { class: "form-grid-2" }, mobileF, emailF),
          openingF,
          notesF
        ),
        el(
          "div",
          { class: "modal-actions" },
          el("button", { type: "button", class: "btn btn-secondary", onClick: () => closeDialog("cancel") }, "Cancel"),
          submitBtn
        )
      );

      const validate = bindFormValidation(form);
      form.addEventListener("submit", async (e) => {
        e.preventDefault();
        clearError();
        if (!validate()) return;
        const payload = {
          customerId: custField.querySelector("select").value,
          brokerName: brokerF.querySelector("input").value,
          tradingCode: codeF.querySelector("input").value,
          dematNumber: dematF.querySelector("input").value,
          depository: depositoryF.querySelector("select").value,
          accountHolderName: holderF.querySelector("input").value,
          linkedMobile: mobileF.querySelector("input").value,
          linkedEmail: emailF.querySelector("input").value,
          openingBalance: openingF ? Number(openingF.querySelector("input").value) : 0,
          notes: notesF.querySelector("textarea").value
        };
        const label = payload.brokerName.trim() || "trading account";
        closeDialog("submitted");
        runBackgroundTask({
          title: existing ? `Updating ${label}…` : `Creating ${label}…`,
          successMessage: existing
            ? `Trading account (${label}) updated successfully.`
            : `Trading account (${label}) created successfully.`,
          errorMessage: `Failed to save ${label}`,
          dedupeKey: existing?.id ? `save:trading:${existing.id}` : "",
          lockKey: existing?.id ? `tradingAccount:${existing.id}` : "",
          retryable: true,
          task: () => saveTradingAccount(payload, existing)
        });
      });

      return form;
    }
  });
}

function openCardModal(customerId, customers, existing = null) {
  openModalDialog({
    title: existing ? `Edit Card · ${existing.cardCode}` : "Add Card Metadata",
    subtitle: "PCI DSS Compliance: Only the last 4 digits and expiry metadata are stored. Never enter full card numbers, CVV/CVC, or PINs.",
    wide: true,
    buildBody: ({ closeDialog, showError, clearError, bindFormValidation }) => {
      const custField = createField({
        id: "crd-customer",
        label: "Customer",
        type: "select",
        value: existing?.customerId || customerId || "",
        required: true,
        options: customers.map((c) => ({ value: c.id, label: `${c.displayName} (${c.customerCode})` }))
      });
      const cardNameF = createField({
        id: "crd-name",
        label: "Card Name / Label",
        value: existing?.cardName || "",
        required: true,
        attrs: { maxlength: "80", placeholder: "Millennia / Coral RuPay" }
      });
      const bankF = createField({
        id: "crd-bank",
        label: "Issuer Bank",
        value: existing?.issuerBank || "",
        required: true,
        attrs: { maxlength: "80" }
      });
      const holderF = createField({
        id: "crd-holder",
        label: "Cardholder Name",
        value: existing?.cardholderName || "",
        required: true,
        attrs: { maxlength: "100" }
      });
      const last4F = createField({
        id: "crd-last4",
        label: "Last 4 Digits",
        value: existing?.lastFourDigits || "",
        required: true,
        attrs: { maxlength: "4", minlength: "4", inputmode: "numeric", placeholder: "1234", autocomplete: "off" }
      });
      const expMonthF = createField({
        id: "crd-month",
        label: "Expiry Month (1–12)",
        type: "number",
        value: existing?.expiryMonth || "",
        required: true,
        attrs: { min: "1", max: "12", step: "1" }
      });
      const expYearF = createField({
        id: "crd-year",
        label: "Expiry Year",
        type: "number",
        value: existing?.expiryYear || "",
        required: true,
        attrs: { min: "2000", max: "2099", step: "1", placeholder: "2029" }
      });
      const netF = createField({
        id: "crd-network",
        label: "Card Network",
        type: "select",
        value: existing?.cardNetwork || "Visa",
        required: true,
        options: ["Visa", "Mastercard", "RuPay", "Amex", "Diners", "Other"]
      });
      const typeF = createField({
        id: "crd-type",
        label: "Card Type",
        type: "select",
        value: existing?.cardType || "Debit",
        required: true,
        options: ["Debit", "Credit"]
      });
      const notesF = createField({
        id: "crd-notes",
        label: "Additional Notes",
        type: "textarea",
        value: existing?.notes || "",
        hint: "Never store CVV, CVC, PIN, or OTP.",
        attrs: { maxlength: "400" }
      });

      const last4Input = last4F.querySelector("input");
      setFieldCustomValidator(last4Input, (v) => (isValidLastFourDigits(v) ? "" : "Enter exactly 4 numeric digits."));

      const submitBtn = el("button", { type: "submit", class: "btn btn-primary" }, existing ? "Save Card" : "Add Card");
      const form = el(
        "form",
        { class: "auth-form", novalidate: true },
        createFormSection(
          "Card Ownership & Issuer",
          el("div", { class: "form-grid-2" }, custField, cardNameF),
          el("div", { class: "form-grid-2" }, bankF, holderF)
        ),
        createFormSection(
          "Card Metadata",
          el("div", { class: "form-grid-3" }, last4F, expMonthF, expYearF),
          el("div", { class: "form-grid-2" }, netF, typeF),
          notesF
        ),
        el(
          "div",
          { class: "modal-actions" },
          el("button", { type: "button", class: "btn btn-secondary", onClick: () => closeDialog("cancel") }, "Cancel"),
          submitBtn
        )
      );

      const validate = bindFormValidation(form);
      form.addEventListener("submit", async (e) => {
        e.preventDefault();
        clearError();
        if (!validate()) return;
        const payload = {
          customerId: custField.querySelector("select").value,
          cardName: cardNameF.querySelector("input").value,
          issuerBank: bankF.querySelector("input").value,
          cardholderName: holderF.querySelector("input").value,
          lastFourDigits: last4Input.value,
          expiryMonth: Number(expMonthF.querySelector("input").value),
          expiryYear: Number(expYearF.querySelector("input").value),
          cardNetwork: netF.querySelector("select").value,
          cardType: typeF.querySelector("select").value,
          notes: notesF.querySelector("textarea").value
        };
        const label = payload.cardName.trim() || "card";
        closeDialog("submitted");
        runBackgroundTask({
          title: existing ? `Updating ${label}…` : `Saving ${label}…`,
          successMessage: existing
            ? `Card "${label}" updated successfully.`
            : `Card "${label}" saved successfully.`,
          errorMessage: `Failed to save card "${label}"`,
          dedupeKey: existing?.id ? `save:card:${existing.id}` : "",
          retryable: true,
          task: () => saveCardMetadata(payload, existing)
        });
      });

      return form;
    }
  });
}

function renderCustomerDetail(container, customerId, state, navigate) {
  const customer = state.customers.find((c) => c.id === customerId);
  if (!customer) {
    container.replaceChildren(
      createPageHeader({
        eyebrow: "Customers",
        title: "Customer not found",
        subtitle: "This customer record does not exist or belongs to another account.",
        actions: [
          el(
            "button",
            { type: "button", class: "btn btn-secondary", onClick: () => navigate(ROUTES.CUSTOMERS) },
            createIcon("arrow-left", 16),
            "Back to Customers"
          )
        ]
      })
    );
    return;
  }

  const banks = state.bankAccounts.filter((b) => b.customerId === customer.id);
  const tradings = state.tradingAccounts.filter((t) => t.customerId === customer.id);
  const cards = state.cards.filter((c) => c.customerId === customer.id);
  const ipoApps = state.ipoApplications.filter((a) => a.customerId === customer.id);
  const fds = state.fixedDeposits.filter((f) => f.customerId === customer.id);
  const mfs = state.mutualFunds.filter((m) => m.customerId === customer.id);
  const custPasswords = (state.passwords || []).filter((p) => p.customerId === customer.id);

  const totalTradingBal = tradings.reduce((sum, t) => sum + Number(t.currentBalance || 0), 0);
  const totalIpoApplied = ipoApps.reduce((sum, a) => sum + Number(a.appliedAmount || 0), 0);
  const totalFd = fds.filter((f) => f.status === "Active").reduce((sum, f) => sum + Number(f.principalAmount || 0), 0);
  const totalMf = mfs.filter((m) => m.status !== "Redeemed").reduce((sum, m) => sum + Number(m.investedAmount || 0), 0);

  const avatarEl = el("div", { class: "avatar-lg", "aria-hidden": "true" });
  renderAvatar(avatarEl, customer.photoURL, customer.displayName);

  if (revealedCustomerScope !== customer.id) {
    revealedSecretCache.clear();
    revealedCustomerScope = customer.id;
  }

  const activeTabKey = container.dataset.customerTab || "overview";
  const tabContent = el("div", { class: "tab-panel-body" });

  function renderSensitiveFieldRow(label, maskedVal, encBlob, auditFieldLabel) {
    if (isVaultUnlocked() && encBlob) {
      return el(
        "div",
        { class: "detail-row" },
        el("dt", {}, label),
        el("dd", { class: "detail-mono-group" }, createVaultTextNode(encBlob, maskedVal || "Not provided", "code"))
      );
    }

    const cacheKey = `${customer.id}:${auditFieldLabel}`;
    const isRevealedInitially = isVaultUnlocked() && revealedSecretCache.has(cacheKey);
    const valSpan = el("code", {}, isRevealedInitially ? revealedSecretCache.get(cacheKey) : maskedVal || "Not provided");

    const revealBtn = encBlob
      ? el(
          "button",
          {
            type: "button",
            class: "btn btn-ghost btn-sm",
            onClick: async () => {
              const unlocked = await ensureVaultUnlocked();
              if (!unlocked) return;
              try {
                const plain = await decryptSensitiveValue(encBlob);
                revealedSecretCache.set(cacheKey, plain);
                renderCustomerDetail(container, customerId, state, navigate);
                await recordAuditEvent({
                  action: "SENSITIVE_ID_REVEALED",
                  entityType: "customer",
                  entityId: customer.id,
                  summary: `Authorized reveal of ${auditFieldLabel} for ${customer.customerCode}.`
                });
              } catch (err) {
                alert(err?.message || "Unable to decrypt identifier.");
              }
            }
          },
          createIcon("lock-open", 14),
          "Unlock & Reveal"
        )
      : null;

    return el(
      "div",
      { class: "detail-row" },
      el("dt", {}, label),
      el("dd", { class: "detail-mono-group" }, valSpan, revealBtn)
    );
  }

  function renderTabContent(tab) {
    container.dataset.customerTab = tab;
    tabContent.replaceChildren();

    if (tab === "overview") {
      tabContent.append(
        el(
          "div",
          { class: "dash-grid" },
          el(
            "section",
            { class: "dash-card" },
            el("div", { class: "card-head" }, el("h2", {}, "Personal Information")),
            el(
              "dl",
              { class: "detail-list" },
              el("div", { class: "detail-row" }, el("dt", {}, "Customer ID"), el("dd", {}, el("code", {}, customer.customerCode))),
              el("div", { class: "detail-row" }, el("dt", {}, "Full Name"), el("dd", {}, customer.fullName)),
              el("div", { class: "detail-row" }, el("dt", {}, "Display Name"), el("dd", {}, customer.displayName)),
              el("div", { class: "detail-row" }, el("dt", {}, "Date of Birth"), el("dd", {}, formatShortDate(customer.dateOfBirth))),
              el("div", { class: "detail-row" }, el("dt", {}, "Age"), el("dd", {}, typeof customer.age === "number" ? `${customer.age} years` : "Not provided")),
              renderSensitiveFieldRow("Aadhaar Number", customer.aadhaarMasked, customer.aadhaarEnc, "Aadhaar"),
              renderSensitiveFieldRow("PAN Number", customer.panMasked, customer.panEnc, "PAN")
            )
          ),
          el(
            "section",
            { class: "dash-card" },
            el("div", { class: "card-head" }, el("h2", {}, "Contact & Notes")),
            el(
              "dl",
              { class: "detail-list" },
              el("div", { class: "detail-row" }, el("dt", {}, "Mobile"), el("dd", {}, customer.mobile || "—")),
              el("div", { class: "detail-row" }, el("dt", {}, "Email"), el("dd", {}, customer.email || "—")),
              el("div", { class: "detail-row" }, el("dt", {}, "Address"), el("dd", {}, customer.address || "—")),
              el("div", { class: "detail-row" }, el("dt", {}, "Status"), el("dd", {}, statusBadge(customer.status, getToneForStatus(customer.status)))),
              el("div", { class: "detail-row" }, el("dt", {}, "Notes"), el("dd", {}, customer.notes || "No notes"))
            )
          )
        )
      );
      return;
    }

    if (tab === "banks") {
      tabContent.append(
        el(
          "div",
          { class: "dash-card" },
          el(
            "div",
            { class: "card-head" },
            el("h2", {}, `Bank Accounts (${banks.length})`),
            el(
              "button",
              { type: "button", class: "btn btn-primary btn-sm", onClick: () => openBankAccountModal(customer.id, state.customers) },
              createIcon("plus", 15),
              "Add Bank Account"
            )
          ),
          createDataTable({
            id: "cust-banks-table",
            caption: "Customer bank accounts",
            rows: banks,
            emptyTitle: "No bank accounts linked",
            emptyDescription: "Add one or more savings/current bank accounts for IPO mandates and refunds.",
            columns: [
              { key: "bankAccountCode", label: "ID", render: (r) => el("code", {}, r.bankAccountCode) },
              { key: "bankName", label: "Bank" },
              { key: "accountHolderName", label: "Holder" },
              {
                key: "accountNumberMasked",
                label: "Account No.",
                render: (r) => {
                  if (isVaultUnlocked() && r.accountNumberEnc) {
                    return createVaultTextNode(r.accountNumberEnc, r.accountNumberMasked, "code");
                  }
                  const codeEl = el("code", {}, r.accountNumberMasked);
                  const btn = el(
                    "button",
                    {
                      type: "button",
                      class: "btn btn-ghost btn-sm",
                      onClick: async () => {
                        const ok = await ensureVaultUnlocked();
                        if (!ok) return;
                        renderCustomerDetail(container, customerId, state, navigate);
                      }
                    },
                    "Unlock"
                  );
                  return el("span", { class: "detail-mono-group" }, codeEl, btn);
                }
              },
              { key: "ifscCode", label: "IFSC" },
              { key: "accountType", label: "Type" },
              { key: "status", label: "Status", render: (r) => statusBadge(r.status, getToneForStatus(r.status)) },
              {
                key: "actions",
                label: "Actions",
                sortable: false,
                render: (r) =>
                  el(
                    "div",
                    { class: "table-actions" },
                    el("button", { type: "button", class: "btn btn-ghost btn-sm", onClick: () => openBankAccountModal(customer.id, state.customers, r) }, "Edit"),
                    el("button", { type: "button", class: "btn btn-ghost btn-sm", onClick: () => runBackgroundTask({ title: `${r.status === "archived" ? "Restoring" : "Archiving"} ${r.bankName}…`, successMessage: `${r.bankName} ${r.status === "archived" ? "restored" : "archived"}.`, dedupeKey: `archive:bank:${r.id}`, retryable: true, task: () => toggleBankAccountArchive(r) }) }, r.status === "archived" ? "Restore" : "Archive")
                  )
              }
            ]
          })
        )
      );
      return;
    }

    if (tab === "trading") {
      tabContent.append(
        el(
          "div",
          { class: "dash-card" },
          el(
            "div",
            { class: "card-head" },
            el("h2", {}, `Trading Accounts (${tradings.length})`),
            el(
              "button",
              { type: "button", class: "btn btn-primary btn-sm", onClick: () => openTradingAccountModal(customer.id, state.customers) },
              createIcon("plus", 15),
              "Add Trading Account"
            )
          ),
          createDataTable({
            id: "cust-trading-table",
            caption: "Customer trading accounts",
            rows: tradings,
            emptyTitle: "No trading accounts linked",
            emptyDescription: "Add broker trading and demat accounts to track balances and IPO allotments.",
            columns: [
              { key: "tradingAccountCode", label: "ID", render: (r) => el("code", {}, r.tradingAccountCode) },
              { key: "brokerName", label: "Broker" },
              { key: "tradingCode", label: "Trading Code" },
              { key: "dematNumber", label: "Demat / BEN ID" },
              { key: "depository", label: "Depository" },
              {
                key: "currentBalance",
                label: "Balance",
                type: "number",
                align: "right",
                render: (r) => formatInr(r.currentBalance)
              },
              { key: "status", label: "Status", render: (r) => statusBadge(r.status, getToneForStatus(r.status)) },
              {
                key: "actions",
                label: "Actions",
                sortable: false,
                render: (r) =>
                  el(
                    "div",
                    { class: "table-actions" },
                    el("button", { type: "button", class: "btn btn-ghost btn-sm", onClick: () => navigate(ROUTES.TRADING_ACCOUNTS) }, "Ledger"),
                    el("button", { type: "button", class: "btn btn-ghost btn-sm", onClick: () => openTradingAccountModal(customer.id, state.customers, r) }, "Edit"),
                    el("button", { type: "button", class: "btn btn-ghost btn-sm", onClick: () => runBackgroundTask({ title: `${r.status === "archived" ? "Restoring" : "Archiving"} ${r.brokerName}…`, successMessage: `${r.brokerName} ${r.status === "archived" ? "restored" : "archived"}.`, dedupeKey: `archive:trading:${r.id}`, retryable: true, task: () => toggleTradingAccountArchive(r) }) }, r.status === "archived" ? "Restore" : "Archive")
                  )
              }
            ]
          })
        )
      );
      return;
    }

    if (tab === "cards") {
      tabContent.append(
        el(
          "div",
          { class: "dash-card" },
          el(
            "div",
            { class: "card-head" },
            el("div", {}, el("h2", {}, `Debit & Credit Cards (${cards.length})`), el("p", { class: "card-intro" }, "PCI DSS safe metadata only (last 4 digits & expiry). CVV and PINs are never stored.")),
            el(
              "button",
              { type: "button", class: "btn btn-primary btn-sm", onClick: () => openCardModal(customer.id, state.customers) },
              createIcon("plus", 15),
              "Add Card"
            )
          ),
          createDataTable({
            id: "cust-cards-table",
            caption: "Customer card metadata",
            rows: cards,
            emptyTitle: "No cards added",
            emptyDescription: "Record masked debit or credit card metadata (last 4 digits and expiry).",
            columns: [
              { key: "cardCode", label: "ID", render: (r) => el("code", {}, r.cardCode) },
              { key: "cardName", label: "Card Name" },
              { key: "issuerBank", label: "Issuer Bank" },
              { key: "lastFourDigits", label: "Card No.", render: (r) => el("code", {}, isVaultUnlocked() ? `Ending ${r.lastFourDigits}` : `•••• •••• •••• ${r.lastFourDigits}`) },
              { key: "expiry", label: "Expiry", sortable: false, render: (r) => `${String(r.expiryMonth).padStart(2, "0")}/${r.expiryYear}` },
              { key: "cardNetwork", label: "Network" },
              { key: "cardType", label: "Type" },
              {
                key: "actions",
                label: "Actions",
                sortable: false,
                render: (r) => el("button", { type: "button", class: "btn btn-ghost btn-sm", onClick: () => openCardModal(customer.id, state.customers, r) }, "Edit")
              }
            ]
          })
        )
      );
      return;
    }

    if (tab === "passwords") {
      tabContent.append(
        el(
          "div",
          { class: "dash-card" },
          el(
            "div",
            { class: "card-head" },
            el(
              "div",
              {},
              el("h2", {}, `Platform Passwords (${custPasswords.length})`),
              el("p", { class: "card-intro" }, isVaultUnlocked() ? "Vault unlocked — full credentials displayed in plain text." : "Unlock Encryption Vault to view decrypted passwords.")
            ),
            el(
              "button",
              {
                type: "button",
                class: "btn btn-primary btn-sm",
                onClick: () => openPasswordModal(state, customer.id)
              },
              createIcon("plus", 15),
              "Add Password"
            )
          ),
          buildPasswordsTable(custPasswords, state, { showCustomerColumn: false })
        )
      );
    }
  }

  const tabs = [
    ["overview", "Overview & KYC"],
    ["banks", `Bank Accounts (${banks.length})`],
    ["trading", `Trading Accounts (${tradings.length})`],
    ["cards", `Cards (${cards.length})`],
    ["passwords", `Passwords (${custPasswords.length})`]
  ];

  const tabBar = el(
    "div",
    { class: "module-tabs", role: "tablist", "aria-label": "Customer profile sections" },
    tabs.map(([key, label]) =>
      el(
        "button",
        {
          type: "button",
          class: `module-tab ${activeTabKey === key ? "is-active" : ""}`,
          role: "tab",
          "aria-selected": String(activeTabKey === key),
          onClick: (e) => {
            for (const b of tabBar.querySelectorAll("[role='tab']")) {
              b.classList.remove("is-active");
              b.setAttribute("aria-selected", "false");
            }
            e.currentTarget.classList.add("is-active");
            e.currentTarget.setAttribute("aria-selected", "true");
            renderTabContent(key);
          }
        },
        label
      )
    )
  );

  renderTabContent(activeTabKey);

  container.replaceChildren(
    createPageHeader({
      eyebrow: `Customer Profile · ${customer.customerCode}`,
      title: customer.displayName,
      subtitle: `${customer.fullName} · ${customer.mobile || "No mobile"}`,
      actions: [
        el(
          "button",
          { type: "button", class: "btn btn-secondary", onClick: () => navigate(ROUTES.CUSTOMERS) },
          createIcon("arrow-left", 16),
          "All Customers"
        ),
        el(
          "button",
          { type: "button", class: "btn btn-secondary", onClick: () => openCustomerModal(customer) },
          createIcon("pencil", 15),
          "Edit"
        ),
        el(
          "button",
          {
            type: "button",
            class: "btn btn-secondary",
            onClick: () =>
              runBackgroundTask({
                title: `${customer.status === "archived" ? "Restoring" : "Archiving"} ${customer.displayName}…`,
                successMessage: `Customer "${customer.displayName}" ${customer.status === "archived" ? "restored" : "archived"}.`,
                dedupeKey: `archive:customer:${customer.id}`,
                retryable: true,
                task: () => toggleCustomerArchive(customer)
              })
          },
          createIcon("archive", 15),
          customer.status === "archived" ? "Restore" : "Archive"
        )
      ]
    }),
    el(
      "div",
      { class: "profile-banner-card" },
      el("div", { class: "profile-banner-identity" }, avatarEl, el("div", {}, el("h2", {}, customer.fullName), el("p", {}, `${customer.customerCode} · ${customer.email || "No email"}`))),
      statusBadge(customer.status, getToneForStatus(customer.status))
    ),
    el(
      "div",
      { class: "stats-grid-4" },
      createStatCard({ label: "Trading Balance", value: formatInr(totalTradingBal), hint: `${tradings.length} trading account(s)` }),
      createStatCard({ label: "IPO Applied", value: formatInr(totalIpoApplied), hint: `${ipoApps.length} application(s)` }),
      createStatCard({ label: "Active FD Principal", value: formatInr(totalFd), hint: `${fds.length} FD record(s)` }),
      createStatCard({ label: "Active MF Invested", value: formatInr(totalMf), hint: `${mfs.length} mutual fund(s)` })
    ),
    tabBar,
    tabContent
  );
}

export function renderCustomersView(container, state, navigate, customerId = null) {
  if (customerId) {
    renderCustomerDetail(container, customerId, state, navigate);
    return;
  }

  let searchTerm = container.dataset.custSearch || "";
  let statusFilter = container.dataset.custStatus || "active";

  const tableHost = el("div");

  function renderTable() {
    const unlocked = isVaultUnlocked();
    const q = searchTerm.trim().toLowerCase();
    const filtered = state.customers.filter((c) => {
      if (statusFilter !== "all" && c.status !== statusFilter) return false;
      if (!q) return true;
      const panPlain = unlocked && c.panEnc ? (getCachedDecryptedValue(c.panEnc) || "") : "";
      const aadhaarPlain = unlocked && c.aadhaarEnc ? (getCachedDecryptedValue(c.aadhaarEnc) || "") : "";
      return (
        String(c.fullName || "").toLowerCase().includes(q) ||
        String(c.displayName || "").toLowerCase().includes(q) ||
        String(c.customerCode || "").toLowerCase().includes(q) ||
        String(c.panMasked || "").toLowerCase().includes(q) ||
        panPlain.toLowerCase().includes(q) ||
        aadhaarPlain.toLowerCase().includes(q) ||
        String(c.mobile || "").toLowerCase().includes(q) ||
        String(c.email || "").toLowerCase().includes(q)
      );
    });

    tableHost.replaceChildren(
      createDataTable({
        id: "customers-table",
        caption: "Managed customers directory",
        rows: filtered,
        initialSortKey: null,
        pageSize: 25,
        emptyTitle: state.customers.length ? "No matching customers" : "No customers yet",
        emptyDescription: state.customers.length
          ? "Try clearing your search query or switching the status filter."
          : "Add your first customer to begin managing bank accounts, trading accounts, IPOs, and investments.",
        emptyAction: !state.customers.length
          ? el("button", { type: "button", class: "btn btn-primary", onClick: () => openCustomerModal() }, createIcon("plus", 16), "Add First Customer")
          : null,
        columns: [
          {
            key: "customerCode",
            label: "Customer ID",
            render: (r) => el("code", {}, r.customerCode)
          },
          {
            key: "displayName",
            label: "Customer",
            render: (r) =>
              el(
                "button",
                {
                  type: "button",
                  class: "table-link-btn",
                  onClick: () => navigate(`${ROUTES.CUSTOMERS}/${r.id}`)
                },
                el("strong", {}, r.displayName),
                el("span", { class: "table-subtext" }, r.fullName)
              )
          },
          {
            key: "panMasked",
            label: unlocked ? "PAN" : "Masked PAN",
            render: (r) =>
              unlocked && r.panEnc
                ? createVaultTextNode(r.panEnc, r.panMasked || "—", "code")
                : el("code", {}, r.panMasked || "—")
          },
          {
            key: "aadhaarMasked",
            label: unlocked ? "Aadhaar" : "Masked Aadhaar",
            render: (r) =>
              unlocked && r.aadhaarEnc
                ? createVaultTextNode(r.aadhaarEnc, r.aadhaarMasked || "—", "code")
                : el("code", {}, r.aadhaarMasked || "—")
          },
          { key: "mobile", label: "Mobile" },
          {
            key: "linked",
            label: "Accounts",
            sortable: false,
            render: (r) => {
              const counts = getCustomerLinkedCounts(r.id);
              return `${counts.bankAccounts} Bank · ${counts.tradingAccounts} Trading`;
            }
          },
          {
            key: "status",
            label: "Status",
            render: (r) => statusBadge(r.status, getToneForStatus(r.status))
          },
          {
            key: "actions",
            label: "Actions",
            sortable: false,
            render: (r) =>
              el(
                "div",
                { class: "table-actions" },
                el("button", { type: "button", class: "btn btn-secondary btn-sm", onClick: () => navigate(`${ROUTES.CUSTOMERS}/${r.id}`) }, "Open"),
                el("button", { type: "button", class: "btn btn-ghost btn-sm", onClick: () => openCustomerModal(r) }, "Edit"),
                el(
                  "button",
                  {
                    type: "button",
                    class: "btn btn-ghost btn-sm",
                    onClick: () =>
                      runBackgroundTask({
                        title: `${r.status === "archived" ? "Restoring" : "Archiving"} ${r.displayName}…`,
                        successMessage: `Customer "${r.displayName}" ${r.status === "archived" ? "restored" : "archived"}.`,
                        dedupeKey: `archive:customer:${r.id}`,
                        retryable: true,
                        task: () => toggleCustomerArchive(r)
                      })
                  },
                  r.status === "archived" ? "Restore" : "Archive"
                ),
                el(
                  "button",
                  {
                    type: "button",
                    class: "btn btn-ghost btn-sm text-danger",
                    onClick: () => {
                      const counts = getCustomerLinkedCounts(r.id);
                      const total = Object.values(counts).reduce((a, b) => a + b, 0);
                      openConfirmDialog({
                        title: `Delete ${r.displayName}?`,
                        message:
                          total > 0
                            ? `${r.displayName} has ${total} linked records (banks, trading accounts, IPOs, FDs, or MFs). Deleting will permanently remove this customer AND all ${total} linked records.`
                            : `Permanently delete ${r.displayName} (${r.customerCode})? This cannot be undone.`,
                        confirmLabel: total > 0 ? "Delete Customer & Linked Data" : "Delete Customer",
                        onConfirm: () => {
                          runBackgroundTask({
                            title: `Deleting customer "${r.displayName}"…`,
                            successMessage: `Customer "${r.displayName}" deleted successfully.`,
                            errorMessage: `Failed to delete "${r.displayName}"`,
                            dedupeKey: `delete:customer:${r.id}`,
                            lockKey: `customer:${r.id}`,
                            retryable: true,
                            task: () => deleteCustomerSafely(r, { cascade: total > 0 })
                          });
                        }
                      });
                    }
                  },
                  "Delete"
                )
              )
          }
        ]
      })
    );
  }

  const searchInput = el("input", {
    type: "search",
    id: "cust-search-input",
    placeholder: isVaultUnlocked()
      ? "Search by name, CUST ID, PAN, Aadhaar, or mobile…"
      : "Search by name, CUST ID, masked PAN, or mobile…",
    value: searchTerm,
    onInput: (e) => {
      searchTerm = e.target.value;
      container.dataset.custSearch = searchTerm;
      renderTable();
    }
  });

  const statusSelect = el(
    "select",
    {
      id: "cust-status-filter",
      "aria-label": "Filter by customer status",
      onChange: (e) => {
        statusFilter = e.target.value;
        container.dataset.custStatus = statusFilter;
        renderTable();
      }
    },
    el("option", { value: "active", selected: statusFilter === "active" }, "Active Customers"),
    el("option", { value: "archived", selected: statusFilter === "archived" }, "Archived Customers"),
    el("option", { value: "all", selected: statusFilter === "all" }, "All Customers")
  );

  renderTable();

  container.replaceChildren(
    createPageHeader({
      eyebrow: "Portfolio Directory",
      title: "Customers",
      subtitle: "Private customer profiles with encrypted KYC identifiers, bank accounts, trading accounts, and card metadata.",
      actions: [
        el(
          "button",
          { type: "button", class: "btn btn-primary", onClick: () => openCustomerModal() },
          createIcon("plus", 16),
          "Add Customer"
        )
      ]
    }),
    el(
      "div",
      { class: "dash-card" },
      el(
        "div",
        { class: "toolbar-row" },
        el("search", { class: "search-box" }, createIcon("search", 16), searchInput),
        el("div", { class: "toolbar-filters" }, statusSelect)
      ),
      tableHost
    )
  );
}
