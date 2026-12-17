/**
 * IPO Management System View (Phase 3).
 * Covers IPO Master, IPO Applications, Buy/Sell Transactions with P&L, and Refund Management.
 */

import { createIcon } from "/js/icons.js";
import { runBackgroundTask } from "/js/services/background-tasks.js";
import {
  calculateIpoPositionMetrics,
  computeApplicationPendingRefund,
  computeSuggestedBrokerage,
  deleteIpoRefund,
  deleteIpoTransaction,
  saveIpoApplication,
  saveIpoMaster,
  saveIpoRefund,
  saveIpoTransaction
} from "/js/services/portfolio-store.js";
import {
  createBankAccountDisplayNode,
  createDataTable,
  createField,
  createPageHeader,
  createStatCard,
  el,
  formatInr,
  formatShortDate,
  getBankOptionLabel,
  getToneForStatus,
  openConfirmDialog,
  openModalDialog,
  statusBadge
} from "/js/views/components.js";
import { roundCurrency } from "/js/validation.js";

const APPLICATION_STATUSES = [
  "Applied",
  "Mandate Pending",
  "Mandate Approved",
  "Allotted",
  "Partially Allotted",
  "Not Allotted",
  "Refund Pending",
  "Refunded",
  "Cancelled"
];

function openIpoMasterModal(existing = null) {
  openModalDialog({
    title: existing ? `Edit IPO · ${existing.ipoCode}` : "Add IPO Master Record",
    wide: true,
    buildBody: ({ closeDialog, showError, clearError, bindFormValidation }) => {
      const companyF = createField({ id: "ipo-company", label: "Company Name", value: existing?.companyName || "", required: true, attrs: { maxlength: "120" } });
      const nameF = createField({ id: "ipo-name", label: "IPO Name", value: existing?.ipoName || "", required: true, attrs: { maxlength: "120" } });
      const typeF = createField({ id: "ipo-type", label: "IPO Type", type: "select", value: existing?.ipoType || "Mainboard", required: true, options: ["Mainboard", "SME"] });
      const lotF = createField({ id: "ipo-lot", label: "Lot Size (Shares)", type: "number", value: existing?.lotSize || "", required: true, attrs: { min: "1", step: "1" } });
      const minPriceF = createField({ id: "ipo-pmin", label: "Price Band Min (INR)", type: "number", value: existing?.priceBandMin ?? "", required: true, attrs: { min: "0", step: "0.01" } });
      const maxPriceF = createField({ id: "ipo-pmax", label: "Price Band Max (INR)", type: "number", value: existing?.priceBandMax ?? "", required: true, attrs: { min: "0", step: "0.01" } });
      const issueSizeF = createField({ id: "ipo-issue", label: "Issue Size", value: existing?.issueSize || "", attrs: { maxlength: "60", placeholder: "e.g. INR 1,200 Cr" } });
      const openDateF = createField({ id: "ipo-open", label: "Open Date", type: "date", value: existing?.openDate || "", required: true });
      const closeDateF = createField({ id: "ipo-close", label: "Close Date", type: "date", value: existing?.closeDate || "", required: true });
      const allotDateF = createField({ id: "ipo-allot", label: "Allotment Date", type: "date", value: existing?.allotmentDate || "" });
      const listDateF = createField({ id: "ipo-list", label: "Listing Date", type: "date", value: existing?.listingDate || "" });
      const notesF = createField({ id: "ipo-notes", label: "Additional Notes", type: "textarea", value: existing?.notes || "", attrs: { maxlength: "600" } });

      const submitBtn = el("button", { type: "submit", class: "btn btn-primary" }, existing ? "Save IPO" : "Create IPO");
      const form = el(
        "form",
        { class: "auth-form", novalidate: true },
        el("div", { class: "form-grid-2" }, companyF, nameF),
        el("div", { class: "form-grid-3" }, typeF, lotF, issueSizeF),
        el("div", { class: "form-grid-2" }, minPriceF, maxPriceF),
        el("div", { class: "form-grid-2" }, openDateF, closeDateF),
        el("div", { class: "form-grid-2" }, allotDateF, listDateF),
        notesF,
        el(
          "div",
          { class: "modal-actions" },
          el("button", { type: "button", class: "btn btn-secondary", onClick: () => closeDialog("cancel") }, "Cancel"),
          submitBtn
        )
      );

      const validate = bindFormValidation(form);
      form.addEventListener("submit", (e) => {
        e.preventDefault();
        clearError();
        if (!validate()) return;
        const payload = {
          companyName: companyF.querySelector("input").value,
          ipoName: nameF.querySelector("input").value,
          ipoType: typeF.querySelector("select").value,
          lotSize: Number(lotF.querySelector("input").value),
          priceBandMin: Number(minPriceF.querySelector("input").value),
          priceBandMax: Number(maxPriceF.querySelector("input").value),
          issueSize: issueSizeF.querySelector("input").value,
          openDate: openDateF.querySelector("input").value,
          closeDate: closeDateF.querySelector("input").value,
          allotmentDate: allotDateF.querySelector("input").value,
          listingDate: listDateF.querySelector("input").value,
          notes: notesF.querySelector("textarea").value
        };
        const label = payload.ipoName.trim() || "IPO";
        closeDialog("submitted");
        runBackgroundTask({
          title: existing ? `Updating ${label}…` : `Saving ${label}…`,
          successMessage: existing
            ? `IPO "${label}" updated successfully.`
            : `IPO "${label}" created successfully.`,
          errorMessage: `Failed to save IPO "${label}"`,
          dedupeKey: existing?.id ? `save:ipo:${existing.id}` : "",
          retryable: true,
          task: () => saveIpoMaster(payload, existing)
        });
      });

      return form;
    }
  });
}

function openIpoApplicationModal(state, existing = null) {
  openModalDialog({
    title: existing ? `Edit IPO Application · ${existing.applicationNumber}` : "New IPO Application",
    wide: true,
    buildBody: ({ closeDialog, showError, clearError, bindFormValidation }) => {
      const activeCustomers = state.customers.filter((c) => c.status !== "archived" || c.id === existing?.customerId);
      const initialCustomerId = existing?.customerId || activeCustomers[0]?.id || "";
      const initialIpoId = existing?.ipoId || state.ipos[0]?.id || "";

      const custF = createField({
        id: "app-cust",
        label: "Customer",
        type: "select",
        value: initialCustomerId,
        required: true,
        options: activeCustomers.map((c) => ({ value: c.id, label: `${c.displayName} (${c.customerCode})` }))
      });
      const ipoF = createField({
        id: "app-ipo",
        label: "IPO",
        type: "select",
        value: initialIpoId,
        required: true,
        options: state.ipos.map((i) => ({ value: i.id, label: `${i.ipoName} (${i.ipoType})` }))
      });
      const bankF = createField({ id: "app-bank", label: "Bank Account", type: "select", value: existing?.bankAccountId || "", required: true, options: [] });
      const tradingF = createField({ id: "app-trading", label: "Trading Account", type: "select", value: existing?.tradingAccountId || "", required: true, options: [] });
      const appNoF = createField({ id: "app-no", label: "Application Number", value: existing?.applicationNumber || "", required: true, attrs: { maxlength: "50" } });
      const appDateF = createField({ id: "app-date", label: "Application Date", type: "date", value: existing?.applicationDate || new Date().toISOString().split("T")[0], required: true });
      const lotsF = createField({ id: "app-lots", label: "Applied Lots", type: "number", value: existing?.lotsApplied ?? 1, required: true, attrs: { min: "1", step: "1" } });
      const qtyF = createField({ id: "app-qty", label: "Applied Quantity", type: "number", value: existing?.appliedQuantity ?? "", required: true, attrs: { min: "1", step: "1" } });
      const amtF = createField({ id: "app-amt", label: "Applied Amount (INR)", type: "number", value: existing?.appliedAmount ?? "", required: true, attrs: { min: "0", step: "0.01" } });
      const mandateF = createField({ id: "app-mandate", label: "Mandate Amount (INR)", type: "number", value: existing?.mandateAmount ?? "", required: true, attrs: { min: "0", step: "0.01" } });
      const statusF = createField({ id: "app-status", label: "Application Status", type: "select", value: existing?.applicationStatus || "Applied", required: true, options: APPLICATION_STATUSES });
      const allotStatusF = createField({ id: "app-allot-status", label: "Allotment Status", type: "select", value: existing?.allotmentStatus || "Pending", required: true, options: ["Pending", "Allotted", "Partially Allotted", "Not Allotted"] });
      const allotQtyF = createField({ id: "app-allot-qty", label: "Allotted Quantity", type: "number", value: existing?.allottedQuantity ?? 0, attrs: { min: "0", step: "1" } });
      const allotAmtF = createField({ id: "app-allot-amt", label: "Allotted Amount (INR)", type: "number", value: existing?.allottedAmount ?? 0, attrs: { min: "0", step: "0.01" } });
      const refundAmtF = createField({ id: "app-ref-amt", label: "Refund Amount (INR)", type: "number", value: existing?.refundAmount ?? 0, attrs: { min: "0", step: "0.01" } });
      const refundDateF = createField({ id: "app-ref-date", label: "Refund Date", type: "date", value: existing?.refundDate || "" });

      const custSelect = custF.querySelector("select");
      const ipoSelect = ipoF.querySelector("select");
      const bankSelect = bankF.querySelector("select");
      const tradingSelect = tradingF.querySelector("select");
      const lotsInput = lotsF.querySelector("input");
      const qtyInput = qtyF.querySelector("input");
      const amtInput = amtF.querySelector("input");
      const mandateInput = mandateF.querySelector("input");

      function populateCustomerAccounts(cid) {
        const custBanks = state.bankAccounts.filter((b) => b.customerId === cid && (b.status !== "archived" || b.id === existing?.bankAccountId));
        const bankOpts = custBanks.length
          ? custBanks.map((b) => el("option", { value: b.id, selected: b.id === existing?.bankAccountId }, getBankOptionLabel(b)))
          : [el("option", { value: "" }, "No bank accounts for customer")];
        bankSelect.replaceChildren(...bankOpts);

        const custTradings = state.tradingAccounts.filter((t) => t.customerId === cid && (t.status !== "archived" || t.id === existing?.tradingAccountId));
        const tradingOpts = custTradings.length
          ? custTradings.map((t) => el("option", { value: t.id, selected: t.id === existing?.tradingAccountId }, `${t.brokerName} (${t.tradingCode})`))
          : [el("option", { value: "" }, "No trading accounts for customer")];
        tradingSelect.replaceChildren(...tradingOpts);
      }

      function recalcFromIpoAndLots() {
        const ipo = state.ipos.find((i) => i.id === ipoSelect.value);
        if (!ipo) return;
        const lots = Number(lotsInput.value || 0);
        if (lots > 0) {
          const qty = lots * Number(ipo.lotSize || 1);
          const amt = roundCurrency(qty * Number(ipo.priceBandMax || 0));
          qtyInput.value = String(qty);
          amtInput.value = String(amt);
          mandateInput.value = String(amt);
        }
      }

      populateCustomerAccounts(custSelect.value);
      if (!existing) recalcFromIpoAndLots();

      custSelect.addEventListener("change", () => populateCustomerAccounts(custSelect.value));
      ipoSelect.addEventListener("change", recalcFromIpoAndLots);
      lotsInput.addEventListener("input", recalcFromIpoAndLots);

      const submitBtn = el("button", { type: "submit", class: "btn btn-primary" }, existing ? "Save Application" : "Submit Application");
      const form = el(
        "form",
        { class: "auth-form", novalidate: true },
        el("div", { class: "form-grid-2" }, custF, ipoF),
        el("div", { class: "form-grid-2" }, bankF, tradingF),
        el("div", { class: "form-grid-2" }, appNoF, appDateF),
        el("div", { class: "form-grid-4" }, lotsF, qtyF, amtF, mandateF),
        el("div", { class: "form-grid-2" }, statusF, allotStatusF),
        el("div", { class: "form-grid-4" }, allotQtyF, allotAmtF, refundAmtF, refundDateF),
        el(
          "div",
          { class: "modal-actions" },
          el("button", { type: "button", class: "btn btn-secondary", onClick: () => closeDialog("cancel") }, "Cancel"),
          submitBtn
        )
      );

      const validate = bindFormValidation(form);
      form.addEventListener("submit", (e) => {
        e.preventDefault();
        clearError();
        if (!validate()) return;
        const payload = {
          customerId: custSelect.value,
          ipoId: ipoSelect.value,
          bankAccountId: bankSelect.value,
          tradingAccountId: tradingSelect.value,
          applicationNumber: appNoF.querySelector("input").value,
          applicationDate: appDateF.querySelector("input").value,
          lotsApplied: Number(lotsInput.value),
          appliedQuantity: Number(qtyInput.value),
          appliedAmount: Number(amtInput.value),
          mandateAmount: Number(mandateInput.value),
          applicationStatus: statusF.querySelector("select").value,
          allotmentStatus: allotStatusF.querySelector("select").value,
          allottedQuantity: Number(allotQtyF.querySelector("input").value || 0),
          allottedAmount: Number(allotAmtF.querySelector("input").value || 0),
          refundAmount: Number(refundAmtF.querySelector("input").value || 0),
          refundDate: refundDateF.querySelector("input").value
        };
        const appNo = payload.applicationNumber.trim() || "IPO application";
        closeDialog("submitted");
        runBackgroundTask({
          title: existing ? `Updating application ${appNo}…` : `Submitting application ${appNo}…`,
          successMessage: existing
            ? `Application ${appNo} updated successfully.`
            : `Application ${appNo} submitted successfully.`,
          errorMessage: `Failed to save application ${appNo}`,
          dedupeKey: existing?.id ? `save:ipoApp:${existing.id}` : "",
          retryable: true,
          task: () => saveIpoApplication(payload, existing)
        });
      });

      return form;
    }
  });
}

export function openIpoTransactionModal(state, existing = null) {
  openModalDialog({
    title: existing ? `Edit IPO Transaction · ${existing.txCode}` : "Record IPO Buy / Sell Transaction",
    subtitle: "Calculates gross amount, brokerage, other charges, and net debit/credit automatically.",
    wide: true,
    buildBody: ({ closeDialog, showError, clearError, bindFormValidation }) => {
      const activeCustomers = state.customers.filter((c) => c.status !== "archived" || c.id === existing?.customerId);
      const custF = createField({
        id: "itx-cust",
        label: "Customer",
        type: "select",
        value: existing?.customerId || activeCustomers[0]?.id || "",
        required: true,
        options: activeCustomers.map((c) => ({ value: c.id, label: `${c.displayName} (${c.customerCode})` }))
      });
      const ipoF = createField({
        id: "itx-ipo",
        label: "IPO",
        type: "select",
        value: existing?.ipoId || state.ipos[0]?.id || "",
        required: true,
        options: state.ipos.map((i) => ({ value: i.id, label: i.ipoName }))
      });
      const tradingF = createField({ id: "itx-trd", label: "Trading Account", type: "select", value: existing?.tradingAccountId || "", required: true, options: [] });
      const typeF = createField({ id: "itx-type", label: "Transaction Type", type: "select", value: existing?.transactionType || "Sell", required: true, options: ["Buy", "Sell"] });
      const dateF = createField({ id: "itx-date", label: "Transaction Date", type: "date", value: existing?.transactionDate || new Date().toISOString().split("T")[0], required: true });
      const qtyF = createField({ id: "itx-qty", label: "Quantity", type: "number", value: existing?.quantity ?? "", required: true, attrs: { min: "1", step: "1" } });
      const priceF = createField({ id: "itx-price", label: "Price Per Share (INR)", type: "number", value: existing?.pricePerShare ?? "", required: true, attrs: { min: "0.01", step: "0.01" } });
      const grossF = createField({ id: "itx-gross", label: "Gross Amount (INR)", value: "0.00", attrs: { readonly: true } });
      const brokF = createField({ id: "itx-brok", label: "Brokerage (INR)", type: "number", value: String(existing?.brokerage ?? state.preferences?.defaultBrokerageValue ?? 20), required: true, attrs: { min: "0", step: "0.01" } });
      const chargesF = createField({ id: "itx-charges", label: "Other Charges (STT/GST/Stamp)", type: "number", value: String(existing?.otherCharges ?? 0), required: true, attrs: { min: "0", step: "0.01" } });
      const netF = createField({ id: "itx-net", label: "Net Debit / Credit (INR)", value: "0.00", attrs: { readonly: true } });
      const settleF = createField({ id: "itx-settle", label: "Settlement Status", type: "select", value: existing?.settlementStatus || "Settled", required: true, options: ["Settled", "Pending", "Cancelled"] });
      const remarksF = createField({ id: "itx-remarks", label: "Remarks", type: "textarea", value: existing?.remarks || "", attrs: { maxlength: "400" } });

      const postLedgerCheckbox = el("input", {
        type: "checkbox",
        id: "itx-post-ledger",
        checked: existing ? Boolean(existing.postToLedger) : true
      });

      const custSelect = custF.querySelector("select");
      const tradingSelect = tradingF.querySelector("select");
      const typeSelect = typeF.querySelector("select");
      const qtyInput = qtyF.querySelector("input");
      const priceInput = priceF.querySelector("input");
      const grossInput = grossF.querySelector("input");
      const brokInput = brokF.querySelector("input");
      const chargesInput = chargesF.querySelector("input");
      const netInput = netF.querySelector("input");

      let brokerageEditedManually = Boolean(existing);

      function populateTrading(cid) {
        const list = state.tradingAccounts.filter((t) => t.customerId === cid && (t.status !== "archived" || t.id === existing?.tradingAccountId));
        const opts = list.length
          ? list.map((t) => el("option", { value: t.id, selected: t.id === existing?.tradingAccountId }, `${t.brokerName} (${t.tradingCode}) · ${formatInr(t.currentBalance)}`))
          : [el("option", { value: "" }, "No trading accounts for customer")];
        tradingSelect.replaceChildren(...opts);
      }

      function recalcAmounts(fromQtyOrPrice = false) {
        const qty = Number(qtyInput.value || 0);
        const price = Number(priceInput.value || 0);
        const gross = roundCurrency(qty * price);
        grossInput.value = formatInr(gross);

        if (fromQtyOrPrice && !brokerageEditedManually) {
          brokInput.value = String(computeSuggestedBrokerage(gross));
          const otherRate = Number(state.preferences?.defaultOtherChargesRate || 0);
          if (otherRate > 0) {
            chargesInput.value = String(roundCurrency((gross * otherRate) / 100));
          }
        }

        const brok = roundCurrency(brokInput.value || 0);
        const oth = roundCurrency(chargesInput.value || 0);
        const net =
          typeSelect.value === "Buy"
            ? roundCurrency(gross + brok + oth)
            : roundCurrency(gross - brok - oth);
        netInput.value = `${typeSelect.value === "Buy" ? "Debit" : "Credit"} ${formatInr(net)}`;
      }

      populateTrading(custSelect.value);
      if (existing) recalcAmounts(false);
      custSelect.addEventListener("change", () => populateTrading(custSelect.value));
      qtyInput.addEventListener("input", () => recalcAmounts(true));
      priceInput.addEventListener("input", () => recalcAmounts(true));
      brokInput.addEventListener("input", () => {
        brokerageEditedManually = true;
        recalcAmounts(false);
      });
      chargesInput.addEventListener("input", () => recalcAmounts(false));
      typeSelect.addEventListener("change", () => recalcAmounts(false));

      const submitBtn = el("button", { type: "submit", class: "btn btn-primary" }, existing ? "Save Transaction" : "Record Transaction");
      const form = el(
        "form",
        { class: "auth-form", novalidate: true },
        el("div", { class: "form-grid-2" }, custF, ipoF),
        el("div", { class: "form-grid-3" }, tradingF, typeF, dateF),
        el("div", { class: "form-grid-3" }, qtyF, priceF, grossF),
        el("div", { class: "form-grid-3" }, brokF, chargesF, netF),
        el("div", { class: "form-grid-2" }, settleF, el("div", { class: "field" }, el("label", { class: "checkbox-label", for: "itx-post-ledger" }, postLedgerCheckbox, el("span", {}, "Automatically post debit/credit to Trading Account Ledger")))),
        remarksF,
        el(
          "div",
          { class: "modal-actions" },
          el("button", { type: "button", class: "btn btn-secondary", onClick: () => closeDialog("cancel") }, "Cancel"),
          submitBtn
        )
      );

      const validate = bindFormValidation(form);
      form.addEventListener("submit", (e) => {
        e.preventDefault();
        clearError();
        if (!validate()) return;
        const payload = {
          customerId: custSelect.value,
          ipoId: ipoF.querySelector("select").value,
          tradingAccountId: tradingSelect.value,
          transactionType: typeSelect.value,
          transactionDate: dateF.querySelector("input").value,
          quantity: Number(qtyInput.value),
          pricePerShare: Number(priceInput.value),
          brokerage: Number(brokInput.value),
          otherCharges: Number(chargesInput.value),
          settlementStatus: settleF.querySelector("select").value,
          postToLedger: postLedgerCheckbox.checked,
          remarks: remarksF.querySelector("textarea").value
        };
        const lockKeys = [
          existing?.tradingAccountId ? `tradingAccount:${existing.tradingAccountId}` : "",
          payload.tradingAccountId ? `tradingAccount:${payload.tradingAccountId}` : ""
        ].filter(Boolean);
        closeDialog("submitted");
        runBackgroundTask({
          title: existing ? `Updating transaction ${existing.txCode}…` : "Recording IPO transaction…",
          successMessage: existing
            ? `Transaction ${existing.txCode} updated successfully.`
            : "IPO transaction recorded successfully.",
          errorMessage: existing ? `Failed to update ${existing.txCode}` : "Failed to record IPO transaction",
          dedupeKey: existing?.id ? `save:ipoTx:${existing.id}` : "",
          lockKeys,
          retryable: true,
          task: () => saveIpoTransaction(payload, existing)
        });
      });

      return form;
    }
  });
}

export function openIpoRefundModal(state, existing = null) {
  openModalDialog({
    title: existing ? "Edit IPO Refund" : "Record IPO Refund",
    subtitle: "Supports partial and multiple refund entries per IPO application.",
    wide: true,
    buildBody: ({ closeDialog, showError, clearError, bindFormValidation }) => {
      const appF = createField({
        id: "ref-app",
        label: "IPO Application",
        type: "select",
        value: existing?.applicationId || state.ipoApplications[0]?.id || "",
        required: true,
        options: state.ipoApplications.map((a) => ({
          value: a.id,
          label: `${a.customerName} · ${a.ipoName} (#${a.applicationNumber})`
        }))
      });
      const bankF = createField({ id: "ref-bank", label: "Bank Account", type: "select", value: existing?.bankAccountId || "", required: true, options: [] });
      const amtF = createField({ id: "ref-amt", label: "Refund Amount (INR)", type: "number", value: existing?.refundAmount ?? "", required: true, attrs: { min: "0.01", step: "0.01" } });
      const dateF = createField({ id: "ref-date", label: "Refund Date", type: "date", value: existing?.refundDate || new Date().toISOString().split("T")[0], required: true });
      const refNoF = createField({ id: "ref-no", label: "Refund Reference Number", value: existing?.referenceNumber || "", attrs: { maxlength: "60" } });
      const statusF = createField({ id: "ref-status", label: "Refund Status", type: "select", value: existing?.refundStatus || "Completed", required: true, options: ["Pending", "Partial", "Completed", "Failed"] });
      const notesF = createField({ id: "ref-notes", label: "Notes", type: "textarea", value: existing?.notes || "", attrs: { maxlength: "400" } });

      const appSelect = appF.querySelector("select");
      const bankSelect = bankF.querySelector("select");

      function syncBankFromApp() {
        const app = state.ipoApplications.find((a) => a.id === appSelect.value);
        const list = app ? state.bankAccounts.filter((b) => b.customerId === app.customerId) : state.bankAccounts;
        const preferred = existing?.bankAccountId || app?.bankAccountId || "";
        const opts = list.length
          ? list.map((b) => el("option", { value: b.id, selected: b.id === preferred }, getBankOptionLabel(b)))
          : [el("option", { value: "" }, "No bank accounts")];
        bankSelect.replaceChildren(...opts);
      }
      syncBankFromApp();
      appSelect.addEventListener("change", syncBankFromApp);

      const submitBtn = el("button", { type: "submit", class: "btn btn-primary" }, existing ? "Save Refund" : "Record Refund");
      const form = el(
        "form",
        { class: "auth-form", novalidate: true },
        el("div", { class: "form-grid-2" }, appF, bankF),
        el("div", { class: "form-grid-2" }, amtF, dateF),
        el("div", { class: "form-grid-2" }, refNoF, statusF),
        notesF,
        el(
          "div",
          { class: "modal-actions" },
          el("button", { type: "button", class: "btn btn-secondary", onClick: () => closeDialog("cancel") }, "Cancel"),
          submitBtn
        )
      );

      const validate = bindFormValidation(form);
      form.addEventListener("submit", (e) => {
        e.preventDefault();
        clearError();
        if (!validate()) return;
        const payload = {
          applicationId: appSelect.value,
          bankAccountId: bankSelect.value,
          refundAmount: Number(amtF.querySelector("input").value),
          refundDate: dateF.querySelector("input").value,
          referenceNumber: refNoF.querySelector("input").value,
          refundStatus: statusF.querySelector("select").value,
          notes: notesF.querySelector("textarea").value
        };
        closeDialog("submitted");
        runBackgroundTask({
          title: existing ? "Updating IPO refund…" : "Recording IPO refund…",
          successMessage: existing
            ? "IPO refund updated successfully."
            : "IPO refund recorded successfully.",
          errorMessage: "Failed to save IPO refund",
          dedupeKey: existing?.id ? `save:ipoRefund:${existing.id}` : "",
          retryable: true,
          task: () => saveIpoRefund(payload, existing)
        });
      });

      return form;
    }
  });
}

export function renderIpoView(container, state) {
  const activeTab = container.dataset.ipoTab || "applications";
  const tabBody = el("div", { class: "tab-panel-body" });

  // Build realized P&L summary per Customer + IPO
  const positionGroups = new Map();
  for (const tx of state.ipoTransactions) {
    const key = `${tx.customerId}__${tx.ipoId}`;
    if (!positionGroups.has(key)) {
      positionGroups.set(key, { customerName: tx.customerName, ipoName: tx.ipoName, items: [] });
    }
    positionGroups.get(key).items.push(tx);
  }
  const positionSummaries = Array.from(positionGroups.values()).map((g) => ({
    customerName: g.customerName,
    ipoName: g.ipoName,
    ...calculateIpoPositionMetrics(g.items)
  }));

  const totalApplied = state.ipoApplications.reduce((s, a) => s + Number(a.appliedAmount || 0), 0);
  const totalRealizedPnl = positionSummaries.reduce((s, p) => s + p.realizedPnl, 0);
  const pendingRefundTotal = state.ipoApplications.reduce(
    (s, a) => s + computeApplicationPendingRefund(a, state.ipoRefunds),
    0
  );

  function renderTab(tab) {
    container.dataset.ipoTab = tab;
    tabBody.replaceChildren();

    if (tab === "master") {
      tabBody.append(
        el(
          "div",
          { class: "dash-card" },
          el(
            "div",
            { class: "card-head" },
            el("h2", {}, `IPO Master (${state.ipos.length})`),
            el("button", { type: "button", class: "btn btn-primary btn-sm", onClick: () => openIpoMasterModal() }, createIcon("plus", 15), "Add IPO")
          ),
          createDataTable({
            id: "ipo-master-table",
            caption: "IPO master list",
            rows: state.ipos,
            initialSortKey: "openDate",
            initialSortDir: "descending",
            columns: [
              { key: "ipoCode", label: "IPO ID", render: (r) => el("code", {}, r.ipoCode) },
              { key: "ipoName", label: "IPO Name", render: (r) => el("div", {}, el("strong", {}, r.ipoName), el("div", { class: "table-subtext" }, r.companyName)) },
              { key: "ipoType", label: "Type", render: (r) => statusBadge(r.ipoType, r.ipoType === "Mainboard" ? "info" : "warning") },
              { key: "priceBandMax", label: "Price Band", type: "number", render: (r) => `${formatInr(r.priceBandMin)} – ${formatInr(r.priceBandMax)}` },
              { key: "lotSize", label: "Lot Size", type: "number", align: "right" },
              { key: "openDate", label: "Open / Close", render: (r) => `${formatShortDate(r.openDate)} – ${formatShortDate(r.closeDate)}` },
              { key: "allotmentDate", label: "Allotment", render: (r) => formatShortDate(r.allotmentDate) },
              {
                key: "actions",
                label: "Actions",
                sortable: false,
                render: (r) => el("button", { type: "button", class: "btn btn-ghost btn-sm", onClick: () => openIpoMasterModal(r) }, "Edit")
              }
            ]
          })
        )
      );
      return;
    }

    if (tab === "applications") {
      tabBody.append(
        el(
          "div",
          { class: "dash-card" },
          el(
            "div",
            { class: "card-head" },
            el("h2", {}, `IPO Applications (${state.ipoApplications.length})`),
            el(
              "button",
              {
                type: "button",
                class: "btn btn-primary btn-sm",
                disabled: !state.customers.length || !state.ipos.length,
                onClick: () => openIpoApplicationModal(state)
              },
              createIcon("plus", 15),
              "New Application"
            )
          ),
          createDataTable({
            id: "ipo-apps-table",
            caption: "IPO application records",
            rows: state.ipoApplications,
            initialSortKey: "applicationDate",
            initialSortDir: "descending",
            emptyDescription: !state.customers.length || !state.ipos.length
              ? "Add at least one Customer, Bank Account, Trading Account, and IPO Master record first."
              : "No IPO applications recorded yet.",
            columns: [
              { key: "applicationNumber", label: "App No.", render: (r) => el("code", {}, r.applicationNumber) },
              { key: "customerName", label: "Customer" },
              { key: "ipoName", label: "IPO" },
              { key: "bankAccountLabel", label: "Bank", render: (r) => createBankAccountDisplayNode(r.bankAccountId, r.bankAccountLabel, state.bankAccounts) },
              { key: "appliedQuantity", label: "Qty", type: "number", align: "right" },
              { key: "appliedAmount", label: "Applied Amt", type: "number", align: "right", render: (r) => formatInr(r.appliedAmount) },
              { key: "allottedQuantity", label: "Allotted Qty", type: "number", align: "right" },
              { key: "applicationStatus", label: "Status", render: (r) => statusBadge(r.applicationStatus, getToneForStatus(r.applicationStatus)) },
              {
                key: "actions",
                label: "Actions",
                sortable: false,
                render: (r) => el("button", { type: "button", class: "btn btn-ghost btn-sm", onClick: () => openIpoApplicationModal(state, r) }, "Update")
              }
            ]
          })
        )
      );
      return;
    }

    if (tab === "transactions") {
      tabBody.append(
        el(
          "div",
          { class: "dash-card" },
          el(
            "div",
            { class: "card-head" },
            el("h2", {}, `Buy & Sell Transactions (${state.ipoTransactions.length})`),
            el(
              "button",
              {
                type: "button",
                class: "btn btn-primary btn-sm",
                disabled: !state.customers.length || !state.ipos.length || !state.tradingAccounts.length,
                onClick: () => openIpoTransactionModal(state)
              },
              createIcon("plus", 15),
              "Record Buy / Sell"
            )
          ),
          createDataTable({
            id: "ipo-tx-table",
            caption: "IPO buy and sell transactions",
            rows: state.ipoTransactions,
            initialSortKey: "transactionDate",
            initialSortDir: "descending",
            columns: [
              { key: "txCode", label: "Tx ID", render: (r) => el("code", {}, r.txCode) },
              { key: "transactionDate", label: "Date", render: (r) => formatShortDate(r.transactionDate) },
              { key: "customerName", label: "Customer" },
              { key: "ipoName", label: "IPO" },
              { key: "transactionType", label: "Type", render: (r) => statusBadge(r.transactionType, getToneForStatus(r.transactionType)) },
              { key: "quantity", label: "Qty", type: "number", align: "right" },
              { key: "pricePerShare", label: "Price", type: "number", align: "right", render: (r) => formatInr(r.pricePerShare) },
              { key: "brokerage", label: "Brokerage", type: "number", align: "right", render: (r) => formatInr(r.brokerage) },
              { key: "netAmount", label: "Net Amt", type: "number", align: "right", render: (r) => formatInr(r.netAmount) },
              { key: "settlementStatus", label: "Status", render: (r) => statusBadge(r.settlementStatus, getToneForStatus(r.settlementStatus)) },
              {
                key: "actions",
                label: "Actions",
                sortable: false,
                render: (r) =>
                  el(
                    "div",
                    { class: "table-actions" },
                    el(
                      "button",
                      { type: "button", class: "btn btn-ghost btn-sm", onClick: () => openIpoTransactionModal(state, r) },
                      "Edit"
                    ),
                    el(
                      "button",
                      {
                        type: "button",
                        class: "btn btn-ghost btn-sm text-danger",
                        onClick: () =>
                          openConfirmDialog({
                            title: `Delete IPO transaction ${r.txCode}?`,
                            message: `Permanently delete ${r.transactionType} transaction ${r.txCode} for ${r.ipoName} (${r.customerName})?${r.postToLedger ? " Any linked trading ledger entry will also be removed and account balance recalculated." : ""}`,
                            confirmLabel: "Delete Transaction",
                            onConfirm: () => {
                              runBackgroundTask({
                                title: `Deleting transaction ${r.txCode}…`,
                                successMessage: `Transaction ${r.txCode} deleted successfully.`,
                                errorMessage: `Failed to delete ${r.txCode}`,
                                dedupeKey: `delete:ipoTx:${r.id}`,
                                lockKey: r.tradingAccountId ? `tradingAccount:${r.tradingAccountId}` : "",
                                retryable: true,
                                task: () => deleteIpoTransaction(r)
                              });
                            }
                          })
                      },
                      "Delete"
                    )
                  )
              }
            ]
          })
        ),
        el(
          "div",
          { class: "dash-card" },
          el("div", { class: "card-head" }, el("h2", {}, "Realized Profit / Loss & Remaining Quantity Summary")),
          createDataTable({
            id: "ipo-pnl-table",
            caption: "Customer IPO realized P&L summary",
            rows: positionSummaries,
            columns: [
              { key: "customerName", label: "Customer" },
              { key: "ipoName", label: "IPO" },
              { key: "boughtQty", label: "Bought Qty", type: "number", align: "right" },
              { key: "soldQty", label: "Sold Qty", type: "number", align: "right" },
              { key: "remainingQty", label: "Remaining Qty", type: "number", align: "right" },
              { key: "totalBrokerage", label: "Brokerage", type: "number", align: "right", render: (r) => formatInr(r.totalBrokerage) },
              {
                key: "realizedPnl",
                label: "Realized P&L",
                type: "number",
                align: "right",
                render: (r) =>
                  el("span", { class: r.realizedPnl >= 0 ? "text-success-bold" : "text-danger-bold" }, formatInr(r.realizedPnl))
              }
            ]
          })
        )
      );
      return;
    }

    if (tab === "refunds") {
      tabBody.append(
        el(
          "div",
          { class: "dash-card" },
          el(
            "div",
            { class: "card-head" },
            el("h2", {}, `IPO Refunds (${state.ipoRefunds.length})`),
            el(
              "button",
              {
                type: "button",
                class: "btn btn-primary btn-sm",
                disabled: !state.ipoApplications.length,
                onClick: () => openIpoRefundModal(state)
              },
              createIcon("plus", 15),
              "Record Refund"
            )
          ),
          createDataTable({
            id: "ipo-refunds-table",
            caption: "IPO refund records",
            rows: state.ipoRefunds,
            initialSortKey: "refundDate",
            initialSortDir: "descending",
            columns: [
              { key: "refundDate", label: "Refund Date", render: (r) => formatShortDate(r.refundDate) },
              { key: "customerName", label: "Customer" },
              { key: "ipoName", label: "IPO" },
              { key: "applicationNumber", label: "Application", render: (r) => el("code", {}, r.applicationNumber) },
              { key: "bankAccountLabel", label: "Bank Account", render: (r) => createBankAccountDisplayNode(r.bankAccountId, r.bankAccountLabel, state.bankAccounts) },
              { key: "refundAmount", label: "Amount", type: "number", align: "right", render: (r) => formatInr(r.refundAmount) },
              { key: "referenceNumber", label: "Reference No." },
              { key: "refundStatus", label: "Status", render: (r) => statusBadge(r.refundStatus, getToneForStatus(r.refundStatus)) },
              {
                key: "actions",
                label: "Actions",
                sortable: false,
                render: (r) =>
                  el(
                    "div",
                    { class: "table-actions" },
                    el("button", { type: "button", class: "btn btn-ghost btn-sm", onClick: () => openIpoRefundModal(state, r) }, "Edit"),
                    el(
                      "button",
                      {
                        type: "button",
                        class: "btn btn-ghost btn-sm text-danger",
                        onClick: () =>
                          openConfirmDialog({
                            title: `Delete IPO refund for ${r.ipoName}?`,
                            message: `Permanently delete refund of ${formatInr(r.refundAmount)} for ${r.customerName}?`,
                            confirmLabel: "Delete Refund",
                            onConfirm: () => {
                              runBackgroundTask({
                                title: `Deleting IPO refund (${r.ipoName})…`,
                                successMessage: "IPO refund deleted successfully.",
                                errorMessage: "Failed to delete IPO refund",
                                dedupeKey: `delete:ipoRefund:${r.id}`,
                                retryable: true,
                                task: () => deleteIpoRefund(r)
                              });
                            }
                          })
                      },
                      "Delete"
                    )
                  )
              }
            ]
          })
        )
      );
    }
  }

  const tabs = [
    ["applications", `Applications (${state.ipoApplications.length})`],
    ["master", `IPO Master (${state.ipos.length})`],
    ["transactions", `Buy / Sell & P&L (${state.ipoTransactions.length})`],
    ["refunds", `Refunds (${state.ipoRefunds.length})`]
  ];

  const tabBar = el(
    "div",
    { class: "module-tabs", role: "tablist", "aria-label": "IPO modules" },
    tabs.map(([key, label]) =>
      el(
        "button",
        {
          type: "button",
          class: `module-tab ${activeTab === key ? "is-active" : ""}`,
          role: "tab",
          "aria-selected": String(activeTab === key),
          onClick: (e) => {
            for (const b of tabBar.querySelectorAll("[role='tab']")) {
              b.classList.remove("is-active");
              b.setAttribute("aria-selected", "false");
            }
            e.currentTarget.classList.add("is-active");
            e.currentTarget.setAttribute("aria-selected", "true");
            renderTab(key);
          }
        },
        label
      )
    )
  );

  renderTab(activeTab);

  container.replaceChildren(
    createPageHeader({
      eyebrow: "Primary & Listing Market",
      title: "IPO Management",
      subtitle: "Manage IPO master records, customer applications, allotment statuses, buy/sell brokerage & P&L, and bank refunds."
    }),
    el(
      "div",
      { class: "stats-grid-4" },
      createStatCard({ label: "Total IPOs", value: String(state.ipos.length), hint: "Master records" }),
      createStatCard({ label: "Total Applied", value: formatInr(totalApplied), hint: `${state.ipoApplications.length} application(s)` }),
      createStatCard({ label: "Pending Refunds", value: formatInr(pendingRefundTotal), hint: "Unallotted / pending" }),
      createStatCard({ label: "Realized P&L", value: formatInr(totalRealizedPnl), tone: totalRealizedPnl >= 0 ? "success" : "danger", hint: "Net after brokerage" })
    ),
    tabBar,
    tabBody
  );
}
