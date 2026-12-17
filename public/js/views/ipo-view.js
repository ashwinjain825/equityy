/**
 * IPO Management System View.
 * Covers IPO Master (Name, Price Band, Lot Size, Allotment Date),
 * Allotment Details (customer + IPO + allotted quantity/amount without application numbers),
 * Buy/Sell Transactions (combined Brokerage & Other Charges, NA/Pending on Sell),
 * and Refunds (Pending Sell settlements where difference becomes Brokerage & Other Charges).
 */

import { createIcon } from "/js/icons.js";
import { runBackgroundTask } from "/js/services/background-tasks.js";
import {
  calculateIpoPositionMetrics,
  computeApplicationPendingRefund,
  computePendingSellRefunds,
  computeSuggestedBrokerage,
  deleteIpoApplication,
  deleteIpoMaster,
  deleteIpoRefund,
  deleteIpoTransaction,
  ipoHasAllotments,
  saveIpoApplication,
  saveIpoMaster,
  saveIpoRefund,
  saveIpoTransaction,
  settlePendingSellRefund
} from "/js/services/portfolio-store.js";
import {
  createBankAccountDisplayNode,
  createDataTable,
  createField,
  createFormSection,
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

function openIpoMasterModal(existing = null) {
  openModalDialog({
    title: existing ? `Edit IPO · ${existing.ipoCode}` : "Add IPO Master Record",
    subtitle: "Store IPO Name, Price Band, Lot Size, and Allotment Date. All fields can be edited anytime.",
    buildBody: ({ closeDialog, showError, clearError, bindFormValidation }) => {
      const nameF = createField({
        id: "ipo-name",
        label: "IPO Name",
        value: existing?.ipoName || "",
        required: true,
        attrs: { maxlength: "120", autofocus: true, placeholder: "e.g. Waaree Energies Ltd" }
      });
      const minPriceF = createField({
        id: "ipo-pmin",
        label: "Price Band Min (INR)",
        type: "number",
        value: existing?.priceBandMin ?? "",
        required: true,
        attrs: { min: "0", step: "0.01" }
      });
      const maxPriceF = createField({
        id: "ipo-pmax",
        label: "Price Band Max (INR)",
        type: "number",
        value: existing?.priceBandMax ?? "",
        required: true,
        attrs: { min: "0", step: "0.01" }
      });
      const lotF = createField({
        id: "ipo-lot",
        label: "Lot Size (Shares)",
        type: "number",
        value: existing?.lotSize ?? "",
        required: true,
        attrs: { min: "1", step: "1" }
      });
      const allotDateF = createField({
        id: "ipo-allot",
        label: "Allotment Date",
        type: "date",
        value: existing?.allotmentDate || "",
        required: true
      });

      const minInput = minPriceF.querySelector("input");
      const maxInput = maxPriceF.querySelector("input");
      minInput.addEventListener("input", () => {
        if (!maxInput.value && minInput.value) {
          maxInput.value = minInput.value;
        }
      });

      const submitBtn = el(
        "button",
        { type: "submit", class: "btn btn-primary" },
        existing ? "Save IPO" : "Add IPO"
      );
      const form = el(
        "form",
        { class: "auth-form", novalidate: true },
        createFormSection("IPO Details", nameF),
        createFormSection(
          "Price Band, Lot & Allotment",
          el("div", { class: "form-grid-2" }, minPriceF, maxPriceF),
          el("div", { class: "form-grid-2" }, lotF, allotDateF)
        ),
        el(
          "div",
          { class: "modal-actions" },
          el(
            "button",
            { type: "button", class: "btn btn-secondary", onClick: () => closeDialog("cancel") },
            "Cancel"
          ),
          submitBtn
        )
      );

      const validate = bindFormValidation(form);
      form.addEventListener("submit", (e) => {
        e.preventDefault();
        clearError();
        if (!validate()) return;
        const pMin = Number(minInput.value);
        const pMax = Number(maxInput.value);
        if (pMax < pMin) {
          showError("Max price band cannot be less than min price band.");
          return;
        }
        const payload = {
          ipoName: nameF.querySelector("input").value,
          priceBandMin: pMin,
          priceBandMax: pMax,
          lotSize: Number(lotF.querySelector("input").value),
          allotmentDate: allotDateF.querySelector("input").value
        };
        const label = payload.ipoName.trim() || "IPO";
        closeDialog("submitted");
        runBackgroundTask({
          title: existing ? `Updating ${label}…` : `Saving ${label}…`,
          successMessage: existing
            ? `IPO "${label}" updated successfully.`
            : `IPO "${label}" saved successfully.`,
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

function openIpoAllotmentModal(state, existing = null) {
  openModalDialog({
    title: existing ? `Edit Allotment · ${existing.ipoName}` : "Add IPO Allotment",
    subtitle: "Record which customer received an allotment and the allotted quantity/amount.",
    wide: true,
    buildBody: ({ closeDialog, showError, clearError, bindFormValidation }) => {
      const activeCustomers = state.customers.filter(
        (c) => c.status !== "archived" || c.id === existing?.customerId
      );
      const initialCustomerId = existing?.customerId || activeCustomers[0]?.id || "";
      const initialIpoId = existing?.ipoId || state.ipos[0]?.id || "";
      const initialIpo = state.ipos.find((i) => i.id === initialIpoId);

      const custF = createField({
        id: "allot-cust",
        label: "Customer",
        type: "select",
        value: initialCustomerId,
        required: true,
        options: activeCustomers.map((c) => ({
          value: c.id,
          label: `${c.displayName} (${c.customerCode})`
        }))
      });
      const ipoF = createField({
        id: "allot-ipo",
        label: "IPO",
        type: "select",
        value: initialIpoId,
        required: true,
        options: state.ipos.map((i) => ({ value: i.id, label: i.ipoName }))
      });
      const tradingF = createField({
        id: "allot-trading",
        label: "Trading / Demat Account (Optional)",
        type: "select",
        value: existing?.tradingAccountId || "",
        options: []
      });
      const statusF = createField({
        id: "allot-status",
        label: "Allotment Status",
        type: "select",
        value: existing?.allotmentStatus || "Allotted",
        required: true,
        options: ["Allotted", "Partially Allotted"]
      });
      const initialLots =
        existing && initialIpo?.lotSize
          ? Math.max(1, Math.round(Number(existing.allottedQuantity || 0) / Number(initialIpo.lotSize || 1)))
          : 1;
      const lotsF = createField({
        id: "allot-lots",
        label: "Allotted Lots",
        type: "number",
        value: initialLots,
        attrs: { min: "1", step: "1" }
      });
      const qtyF = createField({
        id: "allot-qty",
        label: "Allotted Quantity (Shares)",
        type: "number",
        value: existing?.allottedQuantity ?? "",
        required: true,
        attrs: { min: "1", step: "1" }
      });
      const amtF = createField({
        id: "allot-amt",
        label: "Allotted Amount (INR)",
        type: "number",
        value: existing?.allottedAmount ?? "",
        required: true,
        attrs: { min: "0", step: "0.01" }
      });
      const dateF = createField({
        id: "allot-date",
        label: "Allotment Date",
        type: "date",
        value: existing?.applicationDate || initialIpo?.allotmentDate || new Date().toISOString().split("T")[0]
      });
      const notesF = createField({
        id: "allot-notes",
        label: "Notes (Optional)",
        type: "textarea",
        value: existing?.notes || "",
        attrs: { maxlength: "500" }
      });

      const custSelect = custF.querySelector("select");
      const ipoSelect = ipoF.querySelector("select");
      const tradingSelect = tradingF.querySelector("select");
      const lotsInput = lotsF.querySelector("input");
      const qtyInput = qtyF.querySelector("input");
      const amtInput = amtF.querySelector("input");
      const dateInput = dateF.querySelector("input");

      function populateCustomerTrading(cid) {
        const custTradings = state.tradingAccounts.filter(
          (t) => t.customerId === cid && (t.status !== "archived" || t.id === existing?.tradingAccountId)
        );
        const preferred = existing?.tradingAccountId ?? custTradings[0]?.id ?? "";
        const opts = [
          el("option", { value: "", selected: preferred === "" }, "— Not specified —"),
          ...custTradings.map((t) =>
            el(
              "option",
              { value: t.id, selected: t.id === preferred },
              `${t.brokerName} (${t.tradingCode})`
            )
          )
        ];
        tradingSelect.replaceChildren(...opts);
      }

      function recalcFromIpoAndLots(syncDate = false) {
        const ipo = state.ipos.find((i) => i.id === ipoSelect.value);
        if (!ipo) return;
        const lots = Number(lotsInput.value || 0);
        if (lots > 0) {
          const qty = lots * Number(ipo.lotSize || 1);
          const price = Number(ipo.priceBandMax || ipo.priceBandMin || 0);
          qtyInput.value = String(qty);
          amtInput.value = String(roundCurrency(qty * price));
        }
        if (syncDate && ipo.allotmentDate) {
          dateInput.value = ipo.allotmentDate;
        }
      }

      populateCustomerTrading(custSelect.value);
      if (!existing) recalcFromIpoAndLots(true);

      custSelect.addEventListener("change", () => populateCustomerTrading(custSelect.value));
      ipoSelect.addEventListener("change", () => recalcFromIpoAndLots(!existing));
      lotsInput.addEventListener("input", () => recalcFromIpoAndLots(false));
      qtyInput.addEventListener("input", () => {
        const ipo = state.ipos.find((i) => i.id === ipoSelect.value);
        const qty = Number(qtyInput.value || 0);
        if (ipo && qty > 0) {
          const price = Number(ipo.priceBandMax || ipo.priceBandMin || 0);
          amtInput.value = String(roundCurrency(qty * price));
        }
      });

      const submitBtn = el(
        "button",
        { type: "submit", class: "btn btn-primary" },
        existing ? "Save Allotment" : "Save Allotment"
      );
      const form = el(
        "form",
        { class: "auth-form", novalidate: true },
        createFormSection(
          "Customer & IPO Selection",
          el("div", { class: "form-grid-2" }, custF, ipoF),
          el("div", { class: "form-grid-2" }, tradingF, statusF)
        ),
        createFormSection(
          "Allotment Breakdown",
          el("div", { class: "form-grid-4" }, lotsF, qtyF, amtF, dateF),
          notesF
        ),
        el(
          "div",
          { class: "modal-actions" },
          el(
            "button",
            { type: "button", class: "btn btn-secondary", onClick: () => closeDialog("cancel") },
            "Cancel"
          ),
          submitBtn
        )
      );

      const validate = bindFormValidation(form);
      form.addEventListener("submit", (e) => {
        e.preventDefault();
        clearError();
        if (!validate()) return;
        const allotStatus = statusF.querySelector("select").value;
        const payload = {
          customerId: custSelect.value,
          ipoId: ipoSelect.value,
          tradingAccountId: tradingSelect.value,
          allotmentStatus: allotStatus,
          applicationStatus: allotStatus,
          lotsApplied: Number(lotsInput.value || 1),
          allottedQuantity: Number(qtyInput.value),
          allottedAmount: Number(amtInput.value),
          allotmentDate: dateInput.value,
          notes: notesF.querySelector("textarea").value
        };
        const ipoName = state.ipos.find((i) => i.id === payload.ipoId)?.ipoName || "IPO";
        closeDialog("submitted");
        runBackgroundTask({
          title: existing ? `Updating allotment (${ipoName})…` : `Saving allotment (${ipoName})…`,
          successMessage: existing
            ? `Allotment for ${ipoName} updated successfully.`
            : `Allotment for ${ipoName} saved successfully.`,
          errorMessage: `Failed to save allotment for ${ipoName}`,
          dedupeKey: existing?.id ? `save:ipoAllot:${existing.id}` : "",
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
    subtitle:
      "Brokerage & Other Charges are combined. New Sell entries set charges to NA and go to Pending status in Refunds.",
    wide: true,
    buildBody: ({ closeDialog, showError, clearError, bindFormValidation }) => {
      const activeCustomers = state.customers.filter(
        (c) => c.status !== "archived" || c.id === existing?.customerId
      );
      const custF = createField({
        id: "itx-cust",
        label: "Customer",
        type: "select",
        value: existing?.customerId || activeCustomers[0]?.id || "",
        required: true,
        options: activeCustomers.map((c) => ({
          value: c.id,
          label: `${c.displayName} (${c.customerCode})`
        }))
      });
      const ipoF = createField({
        id: "itx-ipo",
        label: "IPO",
        type: "select",
        value: existing?.ipoId || state.ipos[0]?.id || "",
        required: true,
        options: state.ipos.map((i) => ({ value: i.id, label: i.ipoName }))
      });
      const tradingF = createField({
        id: "itx-trd",
        label: "Trading Account",
        type: "select",
        value: existing?.tradingAccountId || "",
        required: true,
        options: []
      });
      const typeF = createField({
        id: "itx-type",
        label: "Transaction Type",
        type: "select",
        value: existing?.transactionType || "Sell",
        required: true,
        options: ["Buy", "Sell"]
      });
      const dateF = createField({
        id: "itx-date",
        label: "Transaction Date",
        type: "date",
        value: existing?.transactionDate || new Date().toISOString().split("T")[0],
        required: true
      });
      const qtyF = createField({
        id: "itx-qty",
        label: "Quantity",
        type: "number",
        value: existing?.quantity ?? "",
        required: true,
        attrs: { min: "1", step: "1" }
      });
      const priceF = createField({
        id: "itx-price",
        label: "Price Per Share (INR)",
        type: "number",
        value: existing?.pricePerShare ?? "",
        required: true,
        attrs: { min: "0.01", step: "0.01" }
      });
      const grossF = createField({
        id: "itx-gross",
        label: "Gross Amount (INR)",
        value: "0.00",
        attrs: { readonly: true }
      });
      const existingCombinedCharges = existing
        ? roundCurrency(Number(existing.brokerage || 0) + Number(existing.otherCharges || 0))
        : Number(state.preferences?.defaultBrokerageValue ?? 20);
      const chargesF = createField({
        id: "itx-charges-combined",
        label: "Brokerage & Other Charges (INR)",
        type: "text",
        value: String(existingCombinedCharges),
        hint: "Combined brokerage, STT, GST, and stamp charges.",
        attrs: { inputmode: "decimal" }
      });
      const netF = createField({
        id: "itx-net",
        label: "Net Debit / Credit (INR)",
        value: "0.00",
        attrs: { readonly: true }
      });
      const settleF = createField({
        id: "itx-settle",
        label: "Settlement Status",
        type: "select",
        value: existing?.settlementStatus || "Pending",
        required: true,
        options: ["Pending", "Settled", "Cancelled"]
      });
      const remarksF = createField({
        id: "itx-remarks",
        label: "Remarks",
        type: "textarea",
        value: existing?.remarks || "",
        attrs: { maxlength: "400" }
      });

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
      const chargesInput = chargesF.querySelector("input");
      const chargesHint = chargesF.querySelector(".field-hint");
      const netInput = netF.querySelector("input");
      const settleSelect = settleF.querySelector("select");

      let chargesEditedManually = Boolean(existing);

      function isPendingSellMode() {
        return typeSelect.value === "Sell" && (!existing || settleSelect.value === "Pending");
      }

      function populateTrading(cid) {
        const list = state.tradingAccounts.filter(
          (t) => t.customerId === cid && (t.status !== "archived" || t.id === existing?.tradingAccountId)
        );
        const opts = list.length
          ? list.map((t) =>
              el(
                "option",
                { value: t.id, selected: t.id === existing?.tradingAccountId },
                `${t.brokerName} (${t.tradingCode}) · ${formatInr(t.currentBalance)}`
              )
            )
          : [el("option", { value: "" }, "No trading accounts for customer")];
        tradingSelect.replaceChildren(...opts);
      }

      function syncTypeAndStatus(isUserTypeChange = false) {
        if (isUserTypeChange && !existing) {
          settleSelect.value = typeSelect.value === "Sell" ? "Pending" : "Settled";
          postLedgerCheckbox.checked = typeSelect.value === "Buy";
        }
        const pendingSell = isPendingSellMode();
        if (pendingSell) {
          chargesInput.type = "text";
          chargesInput.value = "NA";
          chargesInput.readOnly = true;
          chargesInput.disabled = true;
          settleSelect.value = "Pending";
          settleSelect.disabled = !existing;
          postLedgerCheckbox.checked = false;
          postLedgerCheckbox.disabled = true;
          if (chargesHint) {
            chargesHint.textContent =
              "Set to NA on Sell — calculated automatically after entering actual refund received.";
          }
        } else {
          chargesInput.type = "number";
          chargesInput.min = "0";
          chargesInput.step = "0.01";
          chargesInput.readOnly = false;
          chargesInput.disabled = false;
          if (chargesInput.value === "NA" || chargesInput.value === "") {
            chargesInput.value = existing
              ? String(existingCombinedCharges)
              : String(state.preferences?.defaultBrokerageValue ?? 20);
          }
          settleSelect.disabled = false;
          postLedgerCheckbox.disabled = settleSelect.value !== "Settled";
          if (chargesHint) {
            chargesHint.textContent = "Combined brokerage, STT, GST, and stamp charges.";
          }
        }
        recalcAmounts(false);
      }

      function recalcAmounts(fromQtyOrPrice = false) {
        const qty = Number(qtyInput.value || 0);
        const price = Number(priceInput.value || 0);
        const gross = roundCurrency(qty * price);
        grossInput.value = formatInr(gross);

        if (isPendingSellMode()) {
          netInput.value = `Pending ${formatInr(gross)}`;
          return;
        }

        if (fromQtyOrPrice && !chargesEditedManually) {
          const brok = computeSuggestedBrokerage(gross);
          const otherRate = Number(state.preferences?.defaultOtherChargesRate || 0);
          const other = otherRate > 0 ? roundCurrency((gross * otherRate) / 100) : 0;
          chargesInput.value = String(roundCurrency(brok + other));
        }

        const charges = roundCurrency(chargesInput.value || 0);
        const net =
          typeSelect.value === "Buy"
            ? roundCurrency(gross + charges)
            : roundCurrency(gross - charges);
        netInput.value = `${typeSelect.value === "Buy" ? "Debit" : "Credit"} ${formatInr(net)}`;
      }

      populateTrading(custSelect.value);
      syncTypeAndStatus(false);

      custSelect.addEventListener("change", () => populateTrading(custSelect.value));
      qtyInput.addEventListener("input", () => recalcAmounts(true));
      priceInput.addEventListener("input", () => recalcAmounts(true));
      chargesInput.addEventListener("input", () => {
        chargesEditedManually = true;
        recalcAmounts(false);
      });
      typeSelect.addEventListener("change", () => syncTypeAndStatus(true));
      settleSelect.addEventListener("change", () => syncTypeAndStatus(false));

      const submitBtn = el(
        "button",
        { type: "submit", class: "btn btn-primary" },
        existing ? "Save Transaction" : "Record Transaction"
      );
      const form = el(
        "form",
        { class: "auth-form", novalidate: true },
        createFormSection(
          "Account & Trade Details",
          el("div", { class: "form-grid-2" }, custF, ipoF),
          el("div", { class: "form-grid-3" }, tradingF, typeF, dateF)
        ),
        createFormSection(
          "Quantity, Pricing & Charges",
          el("div", { class: "form-grid-3" }, qtyF, priceF, grossF),
          el("div", { class: "form-grid-2" }, chargesF, netF)
        ),
        createFormSection(
          "Settlement & Ledger",
          el(
            "div",
            { class: "form-grid-2" },
            settleF,
            el(
              "div",
              { class: "field" },
              el(
                "label",
                { class: "checkbox-label", for: "itx-post-ledger" },
                postLedgerCheckbox,
                el("span", {}, "Automatically post debit/credit to Trading Account Ledger")
              )
            )
          ),
          remarksF
        ),
        el(
          "div",
          { class: "modal-actions" },
          el(
            "button",
            { type: "button", class: "btn btn-secondary", onClick: () => closeDialog("cancel") },
            "Cancel"
          ),
          submitBtn
        )
      );

      const validate = bindFormValidation(form);
      form.addEventListener("submit", (e) => {
        e.preventDefault();
        clearError();
        if (!validate()) return;
        const pendingSell = isPendingSellMode();
        const combinedCharges = pendingSell ? 0 : roundCurrency(chargesInput.value || 0);
        if (!pendingSell && (!Number.isFinite(combinedCharges) || combinedCharges < 0)) {
          showError("Brokerage & Other Charges must be 0 or greater.");
          return;
        }
        const payload = {
          customerId: custSelect.value,
          ipoId: ipoF.querySelector("select").value,
          tradingAccountId: tradingSelect.value,
          transactionType: typeSelect.value,
          transactionDate: dateF.querySelector("input").value,
          quantity: Number(qtyInput.value),
          pricePerShare: Number(priceInput.value),
          brokerageAndCharges: combinedCharges,
          settlementStatus: pendingSell ? "Pending" : settleSelect.value,
          postToLedger: pendingSell ? false : postLedgerCheckbox.checked,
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
            : pendingSell
              ? "Sell transaction added in Pending status (available in Refunds)."
              : "IPO transaction recorded successfully.",
          errorMessage: existing
            ? `Failed to update ${existing.txCode}`
            : "Failed to record IPO transaction",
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

function openSettleSellRefundModal(state, tx) {
  const grossAmount = roundCurrency(
    tx.grossAmount || Number(tx.quantity || 0) * Number(tx.pricePerShare || 0)
  );
  openModalDialog({
    title: `Mark Refunded · ${tx.txCode}`,
    subtitle: `${tx.customerName} · ${tx.ipoName} · Gross Sale: ${formatInr(grossAmount)}`,
    wide: true,
    buildBody: ({ closeDialog, showError, clearError, bindFormValidation }) => {
      const custBanks = state.bankAccounts.filter(
        (b) => b.customerId === tx.customerId && b.status !== "archived"
      );

      const grossPreviewF = createField({
        id: "settle-gross",
        label: "Expected Gross Sale Amount (INR)",
        value: formatInr(grossAmount),
        attrs: { readonly: true }
      });
      const receivedF = createField({
        id: "settle-received",
        label: "Actual Amount Received (INR)",
        type: "number",
        value: String(grossAmount),
        required: true,
        attrs: { min: "0.01", max: String(grossAmount), step: "0.01", autofocus: true }
      });
      const diffPreviewF = createField({
        id: "settle-diff",
        label: "Brokerage & Other Charges (Difference)",
        value: formatInr(0),
        hint: "Automatically recorded as Gross Amount − Amount Received.",
        attrs: { readonly: true }
      });
      const bankF = createField({
        id: "settle-bank",
        label: "Credited Bank Account (Optional)",
        type: "select",
        value: custBanks[0]?.id || "",
        options: [
          { value: "", label: "— Trading Account / Not specified —" },
          ...custBanks.map((b) => ({ value: b.id, label: getBankOptionLabel(b) }))
        ]
      });
      const dateF = createField({
        id: "settle-date",
        label: "Refund Received Date",
        type: "date",
        value: new Date().toISOString().split("T")[0],
        required: true
      });
      const refNoF = createField({
        id: "settle-ref",
        label: "Reference Number",
        value: tx.txCode || "",
        attrs: { maxlength: "60" }
      });
      const notesF = createField({
        id: "settle-notes",
        label: "Notes (Optional)",
        type: "textarea",
        value: tx.remarks || "",
        attrs: { maxlength: "400" }
      });
      const postLedgerCheckbox = el("input", {
        type: "checkbox",
        id: "settle-post-ledger",
        checked: Boolean(tx.tradingAccountId)
      });

      const receivedInput = receivedF.querySelector("input");
      const diffInput = diffPreviewF.querySelector("input");

      function updateDiff() {
        const rec = roundCurrency(receivedInput.value || 0);
        const diff = roundCurrency(Math.max(0, grossAmount - rec));
        diffInput.value = formatInr(diff);
      }
      updateDiff();
      receivedInput.addEventListener("input", updateDiff);

      const submitBtn = el(
        "button",
        { type: "submit", class: "btn btn-primary" },
        "Confirm Refund Received"
      );
      const form = el(
        "form",
        { class: "auth-form", novalidate: true },
        createFormSection(
          "Refund Calculation",
          el("div", { class: "form-grid-3" }, grossPreviewF, receivedF, diffPreviewF)
        ),
        createFormSection(
          "Settlement & Bank Credit",
          el("div", { class: "form-grid-3" }, bankF, dateF, refNoF),
          tx.tradingAccountId
            ? el(
                "div",
                { class: "field" },
                el(
                  "label",
                  { class: "checkbox-label", for: "settle-post-ledger" },
                  postLedgerCheckbox,
                  el("span", {}, `Post received amount to ${tx.tradingAccountLabel} ledger`)
                )
              )
            : null,
          notesF
        ),
        el(
          "div",
          { class: "modal-actions" },
          el(
            "button",
            { type: "button", class: "btn btn-secondary", onClick: () => closeDialog("cancel") },
            "Cancel"
          ),
          submitBtn
        )
      );

      const validate = bindFormValidation(form);
      form.addEventListener("submit", (e) => {
        e.preventDefault();
        clearError();
        if (!validate()) return;
        const receivedAmount = roundCurrency(receivedInput.value);
        if (receivedAmount <= 0 || receivedAmount > grossAmount) {
          showError(`Amount received must be between ₹0.01 and ${formatInr(grossAmount)}.`);
          return;
        }
        const payload = {
          receivedAmount,
          bankAccountId: bankF.querySelector("select").value,
          refundDate: dateF.querySelector("input").value,
          referenceNumber: refNoF.querySelector("input").value,
          postToLedger: postLedgerCheckbox.checked,
          notes: notesF.querySelector("textarea").value
        };
        closeDialog("submitted");
        runBackgroundTask({
          title: `Settling refund for ${tx.txCode}…`,
          successMessage: `Refund recorded for ${tx.txCode}; charges set to ${formatInr(roundCurrency(grossAmount - receivedAmount))}.`,
          errorMessage: `Failed to settle refund for ${tx.txCode}`,
          dedupeKey: `settle:sell:${tx.id}`,
          lockKey: tx.tradingAccountId ? `tradingAccount:${tx.tradingAccountId}` : "",
          retryable: true,
          task: () => settlePendingSellRefund(tx, payload)
        });
      });

      return form;
    }
  });
}

export function openIpoRefundModal(state, existing = null) {
  openModalDialog({
    title: existing ? "Edit IPO Refund" : "Record IPO Refund",
    subtitle: existing?.transactionId
      ? `Editing Sell Refund · Gross Sale: ${formatInr(existing.grossAmount || existing.refundAmount)}`
      : "Record a completed refund entry.",
    wide: true,
    buildBody: ({ closeDialog, showError, clearError, bindFormValidation }) => {
      const isSellLinked = Boolean(existing?.transactionId);
      const grossAmount = roundCurrency(existing?.grossAmount || existing?.refundAmount || 0);

      const appF = !isSellLinked
        ? createField({
            id: "ref-app",
            label: "IPO Allotment",
            type: "select",
            value: existing?.applicationId || state.ipoApplications[0]?.id || "",
            required: true,
            options: state.ipoApplications.map((a) => ({
              value: a.id,
              label: `${a.customerName} · ${a.ipoName} (${a.allottedQuantity} shares)`
            }))
          })
        : null;

      const bankF = createField({
        id: "ref-bank",
        label: "Bank Account (Optional)",
        type: "select",
        value: existing?.bankAccountId || "",
        options: []
      });
      const amtF = createField({
        id: "ref-amt",
        label: isSellLinked ? "Amount Received (INR)" : "Refund Amount (INR)",
        type: "number",
        value: existing?.refundAmount ?? "",
        required: true,
        attrs: { min: "0.01", ...(isSellLinked ? { max: String(grossAmount) } : {}), step: "0.01" }
      });
      const diffF = isSellLinked
        ? createField({
            id: "ref-diff",
            label: "Brokerage & Other Charges (Difference)",
            value: formatInr(Math.max(0, grossAmount - Number(existing?.refundAmount || 0))),
            attrs: { readonly: true }
          })
        : null;
      const dateF = createField({
        id: "ref-date",
        label: "Refund Date",
        type: "date",
        value: existing?.refundDate || new Date().toISOString().split("T")[0],
        required: true
      });
      const refNoF = createField({
        id: "ref-no",
        label: "Refund Reference Number",
        value: existing?.referenceNumber || "",
        attrs: { maxlength: "60" }
      });
      const statusF = createField({
        id: "ref-status",
        label: "Refund Status",
        type: "select",
        value: existing?.refundStatus || "Completed",
        required: true,
        options: ["Pending", "Partial", "Completed", "Failed"]
      });
      const notesF = createField({
        id: "ref-notes",
        label: "Notes",
        type: "textarea",
        value: existing?.notes || "",
        attrs: { maxlength: "400" }
      });

      const appSelect = appF?.querySelector("select") || null;
      const bankSelect = bankF.querySelector("select");
      const amtInput = amtF.querySelector("input");

      if (diffF) {
        const diffInput = diffF.querySelector("input");
        amtInput.addEventListener("input", () => {
          const val = roundCurrency(amtInput.value || 0);
          diffInput.value = formatInr(Math.max(0, roundCurrency(grossAmount - val)));
        });
      }

      function syncBankList() {
        const custId = isSellLinked
          ? existing.customerId
          : state.ipoApplications.find((a) => a.id === appSelect?.value)?.customerId;
        const list = custId
          ? state.bankAccounts.filter((b) => b.customerId === custId)
          : state.bankAccounts;
        const preferred = existing?.bankAccountId || "";
        const opts = [
          el("option", { value: "", selected: preferred === "" }, "— Not specified —"),
          ...list.map((b) =>
            el("option", { value: b.id, selected: b.id === preferred }, getBankOptionLabel(b))
          )
        ];
        bankSelect.replaceChildren(...opts);
      }
      syncBankList();
      if (appSelect) appSelect.addEventListener("change", syncBankList);

      const submitBtn = el(
        "button",
        { type: "submit", class: "btn btn-primary" },
        existing ? "Save Refund" : "Record Refund"
      );
      const form = el(
        "form",
        { class: "auth-form", novalidate: true },
        createFormSection(
          "Allotment & Credit Bank",
          el("div", { class: "form-grid-2" }, appF || diffF, bankF)
        ),
        createFormSection(
          "Refund Amount & Status",
          el("div", { class: "form-grid-2" }, amtF, dateF),
          el("div", { class: "form-grid-2" }, refNoF, statusF),
          notesF
        ),
        el(
          "div",
          { class: "modal-actions" },
          el(
            "button",
            { type: "button", class: "btn btn-secondary", onClick: () => closeDialog("cancel") },
            "Cancel"
          ),
          submitBtn
        )
      );

      const validate = bindFormValidation(form);
      form.addEventListener("submit", (e) => {
        e.preventDefault();
        clearError();
        if (!validate()) return;
        const amtVal = roundCurrency(amtInput.value);
        if (isSellLinked && amtVal > grossAmount) {
          showError(`Amount received cannot exceed gross sale amount (${formatInr(grossAmount)}).`);
          return;
        }
        const payload = {
          applicationId: appSelect ? appSelect.value : existing?.applicationId || "",
          bankAccountId: bankSelect.value,
          refundAmount: amtVal,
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
  const activeTab = container.dataset.ipoTab || "allotments";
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

  const pendingSellTxs = computePendingSellRefunds(state.ipoTransactions);
  const totalAllottedAmt = state.ipoApplications.reduce(
    (s, a) => s + Number(a.allottedAmount || a.appliedAmount || 0),
    0
  );
  const totalRealizedPnl = positionSummaries.reduce((s, p) => s + p.realizedPnl, 0);
  const pendingSellAmount = pendingSellTxs.reduce(
    (s, t) => s + Number(t.grossAmount || 0),
    0
  );
  const legacyPendingRefund = state.ipoApplications.reduce(
    (s, a) => s + computeApplicationPendingRefund(a, state.ipoRefunds),
    0
  );
  const pendingRefundTotal = roundCurrency(pendingSellAmount + legacyPendingRefund);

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
            el(
              "button",
              { type: "button", class: "btn btn-primary btn-sm", onClick: () => openIpoMasterModal() },
              createIcon("plus", 15),
              "Add IPO"
            )
          ),
          createDataTable({
            id: "ipo-master-table",
            caption: "IPO master list",
            rows: state.ipos,
            initialSortKey: "allotmentDate",
            initialSortDir: "descending",
            columns: [
              { key: "ipoCode", label: "IPO ID", render: (r) => el("code", {}, r.ipoCode) },
              { key: "ipoName", label: "IPO Name", render: (r) => el("strong", {}, r.ipoName) },
              {
                key: "priceBandMax",
                label: "Price Band",
                type: "number",
                render: (r) =>
                  r.priceBandMin === r.priceBandMax
                    ? formatInr(r.priceBandMax)
                    : `${formatInr(r.priceBandMin)} – ${formatInr(r.priceBandMax)}`
              },
              { key: "lotSize", label: "Lot Size", type: "number", align: "right" },
              { key: "allotmentDate", label: "Allotment Date", render: (r) => formatShortDate(r.allotmentDate) },
              {
                key: "actions",
                label: "Actions",
                sortable: false,
                render: (r) => {
                  const hasAllotment = ipoHasAllotments(r.id);
                  return el(
                    "div",
                    { class: "table-actions" },
                    el(
                      "button",
                      {
                        type: "button",
                        class: "btn btn-ghost btn-sm",
                        onClick: () => openIpoMasterModal(r)
                      },
                      "Edit"
                    ),
                    el(
                      "button",
                      {
                        type: "button",
                        class: "btn btn-ghost btn-sm text-danger",
                        disabled: hasAllotment,
                        title: hasAllotment
                          ? "Cannot delete: one or more customer accounts have an allotment for this IPO."
                          : "Delete IPO",
                        onClick: () => {
                          if (hasAllotment) return;
                          openConfirmDialog({
                            title: `Delete IPO "${r.ipoName}"?`,
                            message: `Permanently delete ${r.ipoName} (${r.ipoCode}) from IPO Master?`,
                            confirmLabel: "Delete IPO",
                            onConfirm: () => {
                              runBackgroundTask({
                                title: `Deleting IPO "${r.ipoName}"…`,
                                successMessage: `IPO "${r.ipoName}" deleted successfully.`,
                                errorMessage: `Failed to delete IPO "${r.ipoName}"`,
                                dedupeKey: `delete:ipo:${r.id}`,
                                retryable: true,
                                task: () => deleteIpoMaster(r)
                              });
                            }
                          });
                        }
                      },
                      "Delete"
                    )
                  );
                }
              }
            ]
          })
        )
      );
      return;
    }

    if (tab === "allotments" || tab === "applications") {
      tabBody.append(
        el(
          "div",
          { class: "dash-card" },
          el(
            "div",
            { class: "card-head" },
            el("h2", {}, `Allotment Details (${state.ipoApplications.length})`),
            el(
              "button",
              {
                type: "button",
                class: "btn btn-primary btn-sm",
                disabled: !state.customers.length || !state.ipos.length,
                onClick: () => openIpoAllotmentModal(state)
              },
              createIcon("plus", 15),
              "Add Allotment"
            )
          ),
          createDataTable({
            id: "ipo-apps-table",
            caption: "IPO allotment details by customer",
            rows: state.ipoApplications,
            initialSortKey: "applicationDate",
            initialSortDir: "descending",
            emptyTitle: "No allotments recorded yet",
            emptyDescription: !state.customers.length || !state.ipos.length
              ? "Add at least one Customer and one IPO Master record first."
              : "Record which customer received an allotment for an IPO.",
            columns: [
              { key: "customerName", label: "Customer" },
              { key: "ipoName", label: "IPO" },
              { key: "tradingAccountLabel", label: "Trading Account", render: (r) => r.tradingAccountLabel || "—" },
              { key: "applicationDate", label: "Allotment Date", render: (r) => formatShortDate(r.applicationDate) },
              { key: "allottedQuantity", label: "Allotted Qty", type: "number", align: "right" },
              {
                key: "allottedAmount",
                label: "Allotted Amt",
                type: "number",
                align: "right",
                render: (r) => formatInr(r.allottedAmount || r.appliedAmount)
              },
              {
                key: "allotmentStatus",
                label: "Status",
                render: (r) =>
                  statusBadge(
                    r.allotmentStatus || r.applicationStatus,
                    getToneForStatus(r.allotmentStatus || r.applicationStatus)
                  )
              },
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
                      {
                        type: "button",
                        class: "btn btn-ghost btn-sm",
                        onClick: () => openIpoAllotmentModal(state, r)
                      },
                      "Edit"
                    ),
                    el(
                      "button",
                      {
                        type: "button",
                        class: "btn btn-ghost btn-sm text-danger",
                        onClick: () =>
                          openConfirmDialog({
                            title: `Delete allotment for ${r.customerName}?`,
                            message: `Permanently delete the ${r.ipoName} allotment (${r.allottedQuantity} shares) for ${r.customerName}?`,
                            confirmLabel: "Delete Allotment",
                            onConfirm: () => {
                              runBackgroundTask({
                                title: `Deleting allotment (${r.ipoName})…`,
                                successMessage: "Allotment deleted successfully.",
                                errorMessage: "Failed to delete allotment",
                                dedupeKey: `delete:ipoAllot:${r.id}`,
                                retryable: true,
                                task: () => deleteIpoApplication(r)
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
              {
                key: "transactionType",
                label: "Type",
                render: (r) => statusBadge(r.transactionType, getToneForStatus(r.transactionType))
              },
              { key: "quantity", label: "Qty", type: "number", align: "right" },
              {
                key: "pricePerShare",
                label: "Price",
                type: "number",
                align: "right",
                render: (r) => formatInr(r.pricePerShare)
              },
              {
                key: "brokerage",
                label: "Brokerage & Charges",
                type: "number",
                align: "right",
                render: (r) =>
                  r.transactionType === "Sell" && r.settlementStatus === "Pending"
                    ? statusBadge("NA", "warning")
                    : formatInr(Number(r.brokerage || 0) + Number(r.otherCharges || 0))
              },
              {
                key: "netAmount",
                label: "Net Amt",
                type: "number",
                align: "right",
                render: (r) => formatInr(r.netAmount)
              },
              {
                key: "settlementStatus",
                label: "Status",
                render: (r) => statusBadge(r.settlementStatus, getToneForStatus(r.settlementStatus))
              },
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
                      {
                        type: "button",
                        class: "btn btn-ghost btn-sm",
                        onClick: () => openIpoTransactionModal(state, r)
                      },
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
              {
                key: "totalBrokerage",
                label: "Brokerage & Charges",
                type: "number",
                align: "right",
                render: (r) => formatInr(Number(r.totalBrokerage || 0) + Number(r.totalOtherCharges || 0))
              },
              {
                key: "realizedPnl",
                label: "Realized P&L",
                type: "number",
                align: "right",
                render: (r) =>
                  el(
                    "span",
                    { class: r.realizedPnl >= 0 ? "text-success-bold" : "text-danger-bold" },
                    formatInr(r.realizedPnl)
                  )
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
            el(
              "div",
              {},
              el("h2", {}, `Pending Sell Settlements / Refunds (${pendingSellTxs.length})`),
              el(
                "p",
                { class: "card-intro" },
                "Sell transactions automatically appear here in Pending status. Enter the actual amount received to calculate Brokerage & Other Charges."
              )
            )
          ),
          createDataTable({
            id: "ipo-pending-sell-refunds-table",
            caption: "Pending IPO sell refunds awaiting settlement",
            rows: pendingSellTxs,
            initialSortKey: "transactionDate",
            initialSortDir: "descending",
            emptyTitle: "No pending sell refunds",
            emptyDescription: "New IPO Sell transactions automatically appear here until you confirm the amount received.",
            columns: [
              { key: "txCode", label: "Tx ID", render: (r) => el("code", {}, r.txCode) },
              { key: "transactionDate", label: "Sell Date", render: (r) => formatShortDate(r.transactionDate) },
              { key: "customerName", label: "Customer" },
              { key: "ipoName", label: "IPO" },
              { key: "tradingAccountLabel", label: "Trading Account" },
              { key: "quantity", label: "Qty", type: "number", align: "right" },
              {
                key: "grossAmount",
                label: "Gross Sale Amt",
                type: "number",
                align: "right",
                render: (r) => el("strong", {}, formatInr(r.grossAmount))
              },
              {
                key: "settlementStatus",
                label: "Status",
                render: () => statusBadge("Pending", "warning")
              },
              {
                key: "actions",
                label: "Actions",
                sortable: false,
                render: (r) =>
                  el(
                    "button",
                    {
                      type: "button",
                      class: "btn btn-primary btn-sm",
                      onClick: () => openSettleSellRefundModal(state, r)
                    },
                    "Mark Refunded"
                  )
              }
            ]
          })
        ),
        el(
          "div",
          { class: "dash-card" },
          el(
            "div",
            { class: "card-head" },
            el("h2", {}, `Completed Refunds (${state.ipoRefunds.length})`),
            state.ipoApplications.length
              ? el(
                  "button",
                  {
                    type: "button",
                    class: "btn btn-secondary btn-sm",
                    onClick: () => openIpoRefundModal(state)
                  },
                  createIcon("plus", 15),
                  "Record Manual Refund"
                )
              : null
          ),
          createDataTable({
            id: "ipo-refunds-table",
            caption: "Completed IPO refund records",
            rows: state.ipoRefunds,
            initialSortKey: "refundDate",
            initialSortDir: "descending",
            columns: [
              { key: "refundDate", label: "Refund Date", render: (r) => formatShortDate(r.refundDate) },
              { key: "customerName", label: "Customer" },
              { key: "ipoName", label: "IPO" },
              {
                key: "txCode",
                label: "Source Ref",
                render: (r) => el("code", {}, r.txCode || r.referenceNumber || r.applicationNumber || "—")
              },
              {
                key: "bankAccountLabel",
                label: "Account",
                render: (r) =>
                  r.bankAccountId
                    ? createBankAccountDisplayNode(r.bankAccountId, r.bankAccountLabel, state.bankAccounts)
                    : r.bankAccountLabel || "—"
              },
              {
                key: "grossAmount",
                label: "Gross Amt",
                type: "number",
                align: "right",
                render: (r) => (typeof r.grossAmount === "number" ? formatInr(r.grossAmount) : "—")
              },
              {
                key: "refundAmount",
                label: "Amount Received",
                type: "number",
                align: "right",
                render: (r) => el("strong", {}, formatInr(r.refundAmount))
              },
              {
                key: "chargesDeducted",
                label: "Brokerage & Charges",
                type: "number",
                align: "right",
                render: (r) => (typeof r.chargesDeducted === "number" ? formatInr(r.chargesDeducted) : "—")
              },
              {
                key: "refundStatus",
                label: "Status",
                render: (r) => statusBadge(r.refundStatus, getToneForStatus(r.refundStatus))
              },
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
                      {
                        type: "button",
                        class: "btn btn-ghost btn-sm",
                        onClick: () => openIpoRefundModal(state, r)
                      },
                      "Edit"
                    ),
                    el(
                      "button",
                      {
                        type: "button",
                        class: "btn btn-ghost btn-sm text-danger",
                        onClick: () =>
                          openConfirmDialog({
                            title: `Delete IPO refund for ${r.ipoName}?`,
                            message: `Permanently delete refund of ${formatInr(r.refundAmount)} for ${r.customerName}?${r.transactionId ? " The linked Sell transaction will return to Pending status." : ""}`,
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
    ["allotments", `Allotment Details (${state.ipoApplications.length})`],
    ["master", `IPO Master (${state.ipos.length})`],
    ["transactions", `Buy / Sell & P&L (${state.ipoTransactions.length})`],
    ["refunds", `Refunds (${pendingSellTxs.length} Pending · ${state.ipoRefunds.length})`]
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
      subtitle:
        "Manage IPO master records, customer allotments, buy/sell trades with combined charges, and pending sell refunds.",
      actions: []
    }),
    el(
      "div",
      { class: "stats-grid-4" },
      createStatCard({ label: "Total IPOs", value: String(state.ipos.length), hint: "Master records" }),
      createStatCard({
        label: "Total Allotted Value",
        value: formatInr(totalAllottedAmt),
        hint: `${state.ipoApplications.length} allotment(s)`
      }),
      createStatCard({
        label: "Pending Refunds",
        value: formatInr(pendingRefundTotal),
        tone: pendingRefundTotal > 0 ? "warning" : "default",
        hint: `${pendingSellTxs.length} pending sell trade(s)`
      }),
      createStatCard({
        label: "Realized P&L",
        value: formatInr(totalRealizedPnl),
        tone: totalRealizedPnl >= 0 ? "success" : "danger",
        hint: "Net after brokerage & charges"
      })
    ),
    tabBar,
    tabBody
  );
}
