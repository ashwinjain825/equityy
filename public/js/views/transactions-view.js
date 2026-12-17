/**
 * Consolidated Cross-Module Transactions View.
 */

import { runBackgroundTask } from "/js/services/background-tasks.js";
import {
  deleteIpoRefund,
  deleteIpoTransaction,
  deleteTradingLedgerEntry
} from "/js/services/portfolio-store.js";
import { openIpoRefundModal, openIpoTransactionModal } from "/js/views/ipo-view.js";
import { openLedgerEntryModal } from "/js/views/trading-view.js";
import {
  createBankAccountDisplayNode,
  createDataTable,
  createPageHeader,
  el,
  formatInr,
  formatShortDate,
  getToneForStatus,
  openConfirmDialog,
  statusBadge
} from "/js/views/components.js";

export function renderTransactionsView(container, state) {
  let custFilter = container.dataset.txCust || "all";
  let sourceFilter = container.dataset.txSource || "all";
  let search = container.dataset.txSearch || "";

  const combined = [];

  for (const l of state.tradingLedger) {
    combined.push({
      date: l.date,
      customerId: l.customerId,
      customerName: l.customerName,
      source: "Trading Ledger",
      type: l.transactionType,
      account: l.tradingAccountLabel,
      accountNode: l.tradingAccountLabel,
      debit: Number(l.debitAmount || 0),
      credit: Number(l.creditAmount || 0),
      ref: l.referenceNumber || l.ledgerCode,
      notes: l.description || l.adjustmentReason || "",
      raw: l
    });
  }

  for (const tx of state.ipoTransactions) {
    combined.push({
      date: tx.transactionDate,
      customerId: tx.customerId,
      customerName: tx.customerName,
      source: "IPO Trade",
      type: tx.transactionType,
      account: `${tx.ipoName} · ${tx.tradingAccountLabel}`,
      accountNode: `${tx.ipoName} · ${tx.tradingAccountLabel}`,
      debit: tx.transactionType === "Buy" ? Number(tx.netAmount || 0) : 0,
      credit: tx.transactionType === "Sell" ? Number(tx.netAmount || 0) : 0,
      ref: tx.txCode,
      notes: `${tx.quantity} shares @ ${formatInr(tx.pricePerShare)} (${tx.transactionType === "Sell" && tx.settlementStatus === "Pending" ? "Charges: NA · Pending" : `Charges: ${formatInr(Number(tx.brokerage || 0) + Number(tx.otherCharges || 0))}`})`,
      raw: tx
    });
  }

  for (const r of state.ipoRefunds) {
    combined.push({
      date: r.refundDate,
      customerId: r.customerId,
      customerName: r.customerName,
      source: "IPO Refund",
      type: r.refundStatus,
      account: r.bankAccountLabel ? `${r.ipoName} · ${r.bankAccountLabel}` : r.ipoName,
      accountNode: r.bankAccountId
        ? el(
            "span",
            {},
            `${r.ipoName} · `,
            createBankAccountDisplayNode(r.bankAccountId, r.bankAccountLabel, state.bankAccounts)
          )
        : r.bankAccountLabel
          ? `${r.ipoName} · ${r.bankAccountLabel}`
          : r.ipoName,
      debit: 0,
      credit: Number(r.refundAmount || 0),
      ref: r.referenceNumber || r.txCode || r.applicationNumber || "—",
      notes: r.notes || "",
      raw: r
    });
  }

  const q = search.trim().toLowerCase();
  const filtered = combined.filter((row) => {
    if (custFilter !== "all" && row.customerId !== custFilter) return false;
    if (sourceFilter !== "all" && row.source !== sourceFilter) return false;
    if (!q) return true;
    return (
      String(row.customerName || "").toLowerCase().includes(q) ||
      String(row.account || "").toLowerCase().includes(q) ||
      String(row.ref || "").toLowerCase().includes(q) ||
      String(row.notes || "").toLowerCase().includes(q)
    );
  });

  container.replaceChildren(
    createPageHeader({
      eyebrow: "Consolidated Activity",
      title: "Transactions",
      subtitle: "Unified log across Trading Account Ledgers, IPO Buy/Sell trades, and IPO Bank Refunds."
    }),
    el(
      "div",
      { class: "dash-card" },
      el(
        "div",
        { class: "toolbar-row" },
        el(
          "search",
          { class: "search-box" },
          el("input", {
            type: "search",
            placeholder: "Search customer, account, reference, or remarks…",
            value: search,
            onInput: (e) => {
              container.dataset.txSearch = e.target.value;
              renderTransactionsView(container, state);
            }
          })
        ),
        el(
          "div",
          { class: "toolbar-filters" },
          el(
            "select",
            {
              "aria-label": "Filter by customer",
              onChange: (e) => {
                container.dataset.txCust = e.target.value;
                renderTransactionsView(container, state);
              }
            },
            el("option", { value: "all", selected: custFilter === "all" }, "All Customers"),
            state.customers.map((c) => el("option", { value: c.id, selected: custFilter === c.id }, c.displayName))
          ),
          el(
            "select",
            {
              "aria-label": "Filter by module",
              onChange: (e) => {
                container.dataset.txSource = e.target.value;
                renderTransactionsView(container, state);
              }
            },
            ["all", "Trading Ledger", "IPO Trade", "IPO Refund"].map((s) =>
              el("option", { value: s, selected: sourceFilter === s }, s === "all" ? "All Sources" : s)
            )
          )
        )
      ),
      createDataTable({
        id: "consolidated-tx-table",
        caption: "Consolidated financial transactions",
        rows: filtered,
        initialSortKey: "date",
        initialSortDir: "descending",
        columns: [
          { key: "date", label: "Date", render: (r) => formatShortDate(r.date) },
          { key: "customerName", label: "Customer" },
          { key: "source", label: "Source" },
          { key: "type", label: "Type", render: (r) => statusBadge(r.type, getToneForStatus(r.type)) },
          { key: "account", label: "Account / IPO", render: (r) => r.accountNode || r.account },
          { key: "debit", label: "Debit", type: "number", align: "right", render: (r) => (r.debit > 0 ? el("span", { class: "text-danger-bold" }, formatInr(r.debit)) : "—") },
          { key: "credit", label: "Credit", type: "number", align: "right", render: (r) => (r.credit > 0 ? el("span", { class: "text-success-bold" }, formatInr(r.credit)) : "—") },
          { key: "ref", label: "Reference", render: (r) => el("code", {}, r.ref || "—") },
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
                    onClick: () => {
                      if (r.source === "Trading Ledger") {
                        openLedgerEntryModal(
                          state,
                          r.raw.tradingAccountId,
                          r.raw.transactionType === "Manual Adjustment",
                          r.raw
                        );
                      } else if (r.source === "IPO Trade") {
                        openIpoTransactionModal(state, r.raw);
                      } else if (r.source === "IPO Refund") {
                        openIpoRefundModal(state, r.raw);
                      }
                    }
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
                        title: `Delete ${r.source} transaction?`,
                        message: `Permanently delete ${r.type} (${r.ref || r.source}) for ${r.customerName}?${r.source === "Trading Ledger" || (r.source === "IPO Trade" && r.raw.postToLedger) ? " Affected trading account balance will be recalculated automatically." : ""}`,
                        confirmLabel: "Delete Transaction",
                        onConfirm: () => {
                          const label = r.ref || r.source;
                          runBackgroundTask({
                            title: `Deleting transaction (${label})…`,
                            successMessage: `Transaction (${label}) deleted successfully.`,
                            errorMessage: `Failed to delete transaction (${label})`,
                            dedupeKey: `delete:${r.source}:${r.raw.id}`,
                            lockKey: r.raw.tradingAccountId ? `tradingAccount:${r.raw.tradingAccountId}` : "",
                            retryable: true,
                            task: async () => {
                              if (r.source === "Trading Ledger") {
                                await deleteTradingLedgerEntry(r.raw);
                              } else if (r.source === "IPO Trade") {
                                await deleteIpoTransaction(r.raw);
                              } else if (r.source === "IPO Refund") {
                                await deleteIpoRefund(r.raw);
                              }
                            }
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
