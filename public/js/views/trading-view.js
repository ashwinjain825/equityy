/**
 * Trading Accounts & Independent Ledger Management View (Phase 4).
 * Implements Closing Balance = Opening Balance + Total Credits - Total Debits,
 * duplicate reference prevention, and mandatory audit reasons on manual adjustments.
 */

import { createIcon } from "/js/icons.js";
import { runBackgroundTask } from "/js/services/background-tasks.js";
import {
  deleteTradingLedgerEntry,
  postTradingLedgerEntry,
  toggleTradingAccountArchive,
  updateTradingLedgerEntry
} from "/js/services/portfolio-store.js";
import { openTradingAccountModal } from "/js/views/customers-view.js";
import {
  createDataTable,
  createField,
  createFormSection,
  createPageHeader,
  createStatCard,
  el,
  formatInr,
  formatShortDate,
  getToneForStatus,
  openConfirmDialog,
  openModalDialog,
  statusBadge
} from "/js/views/components.js";

const LEDGER_TYPES = [
  "Money Added",
  "Money Withdrawn",
  "IPO Purchase",
  "Share Sale Proceeds",
  "Brokerage Deduction",
  "Other Charges",
  "Refund",
  "Manual Adjustment"
];

const CREDIT_TYPES = new Set(["Money Added", "Share Sale Proceeds", "Refund"]);

export function openLedgerEntryModal(state, defaultTradingAccountId = "", forceManualAdjustment = false, existing = null) {
  const isEditing = Boolean(existing?.id);
  const isOpening = existing?.transactionType === "Opening Balance";
  openModalDialog({
    title: isEditing
      ? `Edit Ledger Entry · ${existing.ledgerCode}`
      : forceManualAdjustment
        ? "Manual Balance Adjustment (Audited)"
        : "Post Trading Ledger Entry",
    subtitle: "Balances update atomically via transaction ledger. Manual adjustments require an audit reason.",
    wide: true,
    buildBody: ({ closeDialog, showError, clearError, bindFormValidation }) => {
      const activeAccounts = state.tradingAccounts.filter((t) => t.status !== "archived" || t.id === existing?.tradingAccountId);
      const acctF = createField({
        id: "ldg-acct",
        label: "Trading Account",
        type: "select",
        value: existing?.tradingAccountId || defaultTradingAccountId || activeAccounts[0]?.id || "",
        required: true,
        options: activeAccounts.map((t) => ({
          value: t.id,
          label: `${t.customerName} · ${t.brokerName} (${t.tradingCode}) · Bal: ${formatInr(t.currentBalance)}`
        }))
      });
      const typeOptions = isOpening
        ? ["Opening Balance"]
        : forceManualAdjustment && !isEditing
          ? ["Manual Adjustment"]
          : LEDGER_TYPES;
      const typeF = createField({
        id: "ldg-type",
        label: "Transaction Type",
        type: "select",
        value: existing?.transactionType || (forceManualAdjustment ? "Manual Adjustment" : "Money Added"),
        required: true,
        options: typeOptions
      });
      const existingIsDebit = existing ? Number(existing.debitAmount || 0) > 0 : false;
      const existingAmount = existing
        ? existingIsDebit
          ? Number(existing.debitAmount || 0)
          : Number(existing.creditAmount || 0)
        : "";
      const dirF = createField({
        id: "ldg-dir",
        label: "Entry Direction",
        type: "select",
        value: existing ? (existingIsDebit ? "Debit" : "Credit") : "Credit",
        required: true,
        options: isOpening ? ["Credit"] : ["Credit", "Debit"]
      });
      const amtF = createField({
        id: "ldg-amt",
        label: "Amount (INR)",
        type: "number",
        value: existingAmount,
        required: true,
        attrs: { min: isOpening ? "0" : "0.01", step: "0.01" }
      });
      const dateF = createField({
        id: "ldg-date",
        label: "Transaction Date",
        type: "date",
        value: existing?.date || new Date().toISOString().split("T")[0],
        required: true
      });
      const refF = createField({
        id: "ldg-ref",
        label: "Reference Number",
        value: existing?.referenceNumber || "",
        hint: "Optional unique reference number (prevents duplicate entries).",
        attrs: { maxlength: "60" }
      });
      const ipoF = createField({
        id: "ldg-ipo",
        label: "Linked IPO (Optional)",
        type: "select",
        value: existing?.linkedIpoId || "",
        options: [{ value: "", label: "None" }, ...state.ipos.map((i) => ({ value: i.id, label: i.ipoName }))]
      });
      const descF = createField({
        id: "ldg-desc",
        label: "Description",
        value: existing?.description || "",
        required: true,
        attrs: { maxlength: "200" }
      });
      const reasonF = createField({
        id: "ldg-reason",
        label: "Audit Reason (Required for Manual Adjustments)",
        type: "textarea",
        value: existing?.adjustmentReason || "",
        required: forceManualAdjustment || existing?.transactionType === "Manual Adjustment",
        attrs: { maxlength: "300", minlength: forceManualAdjustment || existing?.transactionType === "Manual Adjustment" ? "5" : "0" }
      });

      const typeSelect = typeF.querySelector("select");
      const dirSelect = dirF.querySelector("select");
      const reasonInput = reasonF.querySelector("textarea");

      function syncTypeBehavior(isUserChange = false) {
        const t = typeSelect.value;
        if (t !== "Manual Adjustment" && t !== "Opening Balance" && (isUserChange || !isEditing)) {
          dirSelect.value = CREDIT_TYPES.has(t) ? "Credit" : "Debit";
        }
        const isAdj = t === "Manual Adjustment";
        reasonInput.required = isAdj;
        reasonF.hidden = !isAdj;
      }
      syncTypeBehavior(false);
      typeSelect.addEventListener("change", () => syncTypeBehavior(true));

      const submitBtn = el("button", { type: "submit", class: "btn btn-primary" }, isEditing ? "Save Ledger Entry" : "Post Ledger Entry");
      const form = el(
        "form",
        { class: "auth-form", novalidate: true },
        createFormSection(
          "Account & Entry Type",
          acctF,
          el("div", { class: "form-grid-3" }, typeF, dirF, amtF)
        ),
        createFormSection(
          "Reference & Audit Details",
          el("div", { class: "form-grid-3" }, dateF, refF, ipoF),
          descF,
          reasonF
        ),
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
        const amount = Number(amtF.querySelector("input").value);
        const isCredit = dirSelect.value === "Credit";
        const payload = {
          tradingAccountId: acctF.querySelector("select").value,
          transactionType: typeSelect.value,
          creditAmount: isCredit ? amount : 0,
          debitAmount: isCredit ? 0 : amount,
          date: dateF.querySelector("input").value,
          referenceNumber: refF.querySelector("input").value,
          linkedIpoId: ipoF.querySelector("select").value,
          description: descF.querySelector("input").value,
          adjustmentReason: reasonInput.value
        };
        const lockKeys = [
          existing?.tradingAccountId ? `tradingAccount:${existing.tradingAccountId}` : "",
          payload.tradingAccountId ? `tradingAccount:${payload.tradingAccountId}` : ""
        ].filter(Boolean);
        closeDialog("submitted");
        runBackgroundTask({
          title: isEditing ? `Updating transaction ${existing.ledgerCode}…` : "Posting ledger entry…",
          successMessage: isEditing
            ? `Transaction ${existing.ledgerCode} updated successfully.`
            : "Ledger entry posted successfully.",
          errorMessage: isEditing ? `Failed to update ${existing.ledgerCode}` : "Failed to post ledger entry",
          dedupeKey: isEditing ? `save:ledger:${existing.id}` : "",
          lockKeys,
          retryable: true,
          task: () => (isEditing ? updateTradingLedgerEntry(existing, payload) : postTradingLedgerEntry(payload))
        });
      });

      return form;
    }
  });
}

export function renderTradingView(container, state) {
  let selectedAccountId = container.dataset.trdAcctFilter || "all";
  let selectedCustomerId = container.dataset.trdCustFilter || "all";

  const accounts = state.tradingAccounts.filter(
    (t) => selectedCustomerId === "all" || t.customerId === selectedCustomerId
  );

  const scopedLedger = state.tradingLedger.filter((entry) => {
    if (selectedCustomerId !== "all" && entry.customerId !== selectedCustomerId) return false;
    if (selectedAccountId !== "all" && entry.tradingAccountId !== selectedAccountId) return false;
    return true;
  });

  // Ledger identity: Closing = Opening + Credits - Debits
  let openingTotal = 0;
  let totalCredits = 0;
  let totalDebits = 0;

  for (const entry of scopedLedger) {
    if (entry.transactionType === "Opening Balance") {
      openingTotal += Number(entry.creditAmount || 0);
    } else {
      totalCredits += Number(entry.creditAmount || 0);
      totalDebits += Number(entry.debitAmount || 0);
    }
  }
  const closingBalance = openingTotal + totalCredits - totalDebits;

  const accountSelect = el(
    "select",
    {
      id: "trd-ledger-filter",
      "aria-label": "Filter ledger by trading account",
      onChange: (e) => {
        container.dataset.trdAcctFilter = e.target.value;
        renderTradingView(container, state);
      }
    },
    el("option", { value: "all", selected: selectedAccountId === "all" }, "All Trading Accounts"),
    accounts.map((t) =>
      el("option", { value: t.id, selected: selectedAccountId === t.id }, `${t.customerName} · ${t.brokerName} (${t.tradingCode})`)
    )
  );

  const custSelect = el(
    "select",
    {
      id: "trd-cust-filter",
      "aria-label": "Filter by customer",
      onChange: (e) => {
        container.dataset.trdCustFilter = e.target.value;
        container.dataset.trdAcctFilter = "all";
        renderTradingView(container, state);
      }
    },
    el("option", { value: "all", selected: selectedCustomerId === "all" }, "All Customers"),
    state.customers.map((c) =>
      el("option", { value: c.id, selected: selectedCustomerId === c.id }, `${c.displayName} (${c.customerCode})`)
    )
  );

  container.replaceChildren(
    createPageHeader({
      eyebrow: "Brokerage & Ledger",
      title: "Trading Accounts & Ledgers",
      subtitle: "Independent broker ledgers tracking opening balances, credits, debits, and audited adjustments.",
      actions: [
        el(
          "button",
          {
            type: "button",
            class: "btn btn-secondary",
            disabled: !state.customers.length,
            onClick: () => openTradingAccountModal("", state.customers)
          },
          createIcon("plus", 15),
          "Add Trading Account"
        ),
        el(
          "button",
          {
            type: "button",
            class: "btn btn-secondary",
            disabled: !state.tradingAccounts.length,
            onClick: () => openLedgerEntryModal(state, selectedAccountId !== "all" ? selectedAccountId : "", true)
          },
          createIcon("pencil", 15),
          "Manual Adjustment"
        ),
        el(
          "button",
          {
            type: "button",
            class: "btn btn-primary",
            disabled: !state.tradingAccounts.length,
            onClick: () => openLedgerEntryModal(state, selectedAccountId !== "all" ? selectedAccountId : "", false)
          },
          createIcon("plus", 15),
          "Post Ledger Entry"
        )
      ]
    }),
    el(
      "div",
      { class: "stats-grid-4" },
      createStatCard({ label: "Opening Balance", value: formatInr(openingTotal), hint: "Initial ledger balance" }),
      createStatCard({ label: "Total Credits", value: formatInr(totalCredits), tone: "success", hint: "Deposits, sales, refunds" }),
      createStatCard({ label: "Total Debits", value: formatInr(totalDebits), tone: "danger", hint: "Withdrawals, buys, charges" }),
      createStatCard({ label: "Closing Balance", value: formatInr(closingBalance), hint: "Opening + Credits − Debits" })
    ),
    el(
      "div",
      { class: "dash-card" },
      el(
        "div",
        { class: "card-head" },
        el("h2", {}, `Trading Accounts (${accounts.length})`),
        el("div", { class: "toolbar-filters" }, custSelect)
      ),
      createDataTable({
        id: "all-trading-accounts-table",
        caption: "Trading accounts across brokers",
        rows: accounts,
        columns: [
          { key: "tradingAccountCode", label: "ID", render: (r) => el("code", {}, r.tradingAccountCode) },
          { key: "customerName", label: "Customer" },
          { key: "brokerName", label: "Broker" },
          { key: "tradingCode", label: "Trading Code" },
          { key: "dematNumber", label: "Demat / BEN ID" },
          { key: "depository", label: "Depository" },
          { key: "currentBalance", label: "Available Balance", type: "number", align: "right", render: (r) => el("strong", {}, formatInr(r.currentBalance)) },
          { key: "status", label: "Status", render: (r) => statusBadge(r.status, getToneForStatus(r.status)) },
          {
            key: "actions",
            label: "Actions",
            sortable: false,
            render: (r) =>
              el(
                "div",
                { class: "table-actions" },
                el("button", { type: "button", class: "btn btn-ghost btn-sm", onClick: () => openLedgerEntryModal(state, r.id, false) }, "Add Entry"),
                el("button", { type: "button", class: "btn btn-ghost btn-sm", onClick: () => openTradingAccountModal(r.customerId, state.customers, r) }, "Edit"),
                el("button", { type: "button", class: "btn btn-ghost btn-sm", onClick: () => runBackgroundTask({ title: `${r.status === "archived" ? "Restoring" : "Archiving"} ${r.brokerName}…`, successMessage: `${r.brokerName} ${r.status === "archived" ? "restored" : "archived"}.`, dedupeKey: `archive:trading:${r.id}`, retryable: true, task: () => toggleTradingAccountArchive(r) }) }, r.status === "archived" ? "Restore" : "Archive")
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
        el("h2", {}, `Transaction Ledger (${scopedLedger.length})`),
        el("div", { class: "toolbar-filters" }, accountSelect)
      ),
      createDataTable({
        id: "trading-ledger-table",
        caption: "Immutable trading account ledger",
        rows: scopedLedger,
        initialSortKey: "date",
        initialSortDir: "descending",
        columns: [
          { key: "ledgerCode", label: "Ledger ID", render: (r) => el("code", {}, r.ledgerCode) },
          { key: "date", label: "Date", render: (r) => formatShortDate(r.date) },
          { key: "customerName", label: "Customer" },
          { key: "tradingAccountLabel", label: "Trading Account" },
          { key: "transactionType", label: "Type", render: (r) => statusBadge(r.transactionType, getToneForStatus(r.transactionType)) },
          { key: "debitAmount", label: "Debit", type: "number", align: "right", render: (r) => (r.debitAmount > 0 ? el("span", { class: "text-danger-bold" }, formatInr(r.debitAmount)) : "—") },
          { key: "creditAmount", label: "Credit", type: "number", align: "right", render: (r) => (r.creditAmount > 0 ? el("span", { class: "text-success-bold" }, formatInr(r.creditAmount)) : "—") },
          { key: "balanceAfter", label: "Balance", type: "number", align: "right", render: (r) => el("strong", {}, formatInr(r.balanceAfter)) },
          {
            key: "description",
            label: "Description / Audit Reason",
            render: (r) =>
              el(
                "div",
                {},
                el("span", {}, r.description || "—"),
                r.adjustmentReason ? el("div", { class: "table-subtext" }, `Audit: ${r.adjustmentReason}`) : null,
                r.referenceNumber ? el("div", { class: "table-subtext" }, `Ref: ${r.referenceNumber}`) : null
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
                    onClick: () =>
                      openLedgerEntryModal(state, r.tradingAccountId, r.transactionType === "Manual Adjustment", r)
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
                        title: `Delete ledger entry ${r.ledgerCode}?`,
                        message: `Permanently delete "${r.transactionType}" (${r.ledgerCode}) for ${r.customerName} and recalculate the trading account balance?`,
                        confirmLabel: "Delete Entry",
                        onConfirm: () => {
                          runBackgroundTask({
                            title: `Deleting transaction ${r.ledgerCode}…`,
                            successMessage: `Transaction ${r.ledgerCode} deleted successfully.`,
                            errorMessage: `Failed to delete ${r.ledgerCode}`,
                            dedupeKey: `delete:ledger:${r.id}`,
                            lockKey: r.tradingAccountId ? `tradingAccount:${r.tradingAccountId}` : "",
                            retryable: true,
                            task: () => deleteTradingLedgerEntry(r)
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
