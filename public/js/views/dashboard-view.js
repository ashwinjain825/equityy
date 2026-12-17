/**
 * Consolidated Multi-User Financial Dashboard View (Phase 5).
 * Computes all 8 summary cards and operational widgets directly from user-owned records.
 */

import { isAdminUser } from "/js/auth-service.js";
import { ROUTES } from "/js/router.js";
import {
  computeApplicationPendingRefund,
  computePendingSellRefunds,
  computeTotalIpoInvestment
} from "/js/services/portfolio-store.js";
import {
  createDataTable,
  createPageHeader,
  createStatCard,
  el,
  formatInr,
  formatShortDate,
  getToneForStatus,
  statusBadge
} from "/js/views/components.js";

const ACTIVE_APP_STATUSES = new Set(["Applied", "Mandate Pending", "Mandate Approved"]);

export function renderFinancialDashboard(container, state, user, profile, navigate) {
  let filterCustomer = container.dataset.dashCustomer || "all";
  let filterFrom = container.dataset.dashFrom || "";
  let filterTo = container.dataset.dashTo || "";
  let filterBank = container.dataset.dashBank || "all";
  let filterBroker = container.dataset.dashBroker || "all";
  let filterType = container.dataset.dashType || "all";

  const inDateRange = (dateStr) => {
    if (!dateStr) return !filterFrom && !filterTo;
    if (filterFrom && dateStr < filterFrom) return false;
    if (filterTo && dateStr > filterTo) return false;
    return true;
  };

  const matchCustomer = (cid) => filterCustomer === "all" || cid === filterCustomer;

  const customers = state.customers.filter((c) => matchCustomer(c.id));
  const activeCustomersCount = customers.filter((c) => c.status !== "archived").length;

  const bankIdsForBankName = new Set(
    state.bankAccounts
      .filter((b) => filterBank === "all" || b.bankName === filterBank)
      .map((b) => b.id)
  );

  const tradingIdsForBroker = new Set(
    state.tradingAccounts
      .filter((t) => filterBroker === "all" || t.brokerName === filterBroker)
      .map((t) => t.id)
  );

  const ipoApps = state.ipoApplications.filter(
    (a) =>
      matchCustomer(a.customerId) &&
      inDateRange(a.applicationDate) &&
      (filterBank === "all" || bankIdsForBankName.has(a.bankAccountId)) &&
      (filterBroker === "all" || tradingIdsForBroker.has(a.tradingAccountId))
  );

  const activeIpoApps = ipoApps.filter((a) => ACTIVE_APP_STATUSES.has(a.applicationStatus));
  const totalIpoInvestment = computeTotalIpoInvestment(ipoApps);

  const tradingAccounts = state.tradingAccounts.filter(
    (t) =>
      matchCustomer(t.customerId) &&
      t.status !== "archived" &&
      (filterBroker === "all" || t.brokerName === filterBroker)
  );
  const totalTradingBalance = tradingAccounts.reduce((s, t) => s + Number(t.currentBalance || 0), 0);

  const activeFds = state.fixedDeposits.filter(
    (f) =>
      matchCustomer(f.customerId) &&
      f.status === "Active" &&
      inDateRange(f.startDate) &&
      (filterBank === "all" || f.bankName === filterBank)
  );
  const totalFdInvestment = activeFds.reduce((s, f) => s + Number(f.principalAmount || 0), 0);

  const activeMfs = state.mutualFunds.filter(
    (m) => matchCustomer(m.customerId) && m.status !== "Redeemed" && inDateRange(m.investmentDate)
  );
  const totalMfInvestment = activeMfs.reduce((s, m) => s + Number(m.investedAmount || 0), 0);

  const pendingSellTxs = computePendingSellRefunds(state.ipoTransactions);
  const pendingRefundApps = ipoApps.filter(
    (a) => computeApplicationPendingRefund(a, state.ipoRefunds) > 0
  );
  const pendingSellAmount = pendingSellTxs
    .filter((t) => matchCustomer(t.customerId) && inDateRange(t.transactionDate))
    .reduce((s, t) => s + Number(t.grossAmount || 0), 0);
  const pendingRefundAmount =
    pendingSellAmount +
    pendingRefundApps.reduce(
      (s, a) => s + computeApplicationPendingRefund(a, state.ipoRefunds),
      0
    );

  // Recent unified transactions
  const recentTx = [];
  if (filterType === "all" || filterType === "Trading") {
    for (const l of state.tradingLedger) {
      if (!matchCustomer(l.customerId) || !inDateRange(l.date)) continue;
      if (filterBroker !== "all" && !tradingIdsForBroker.has(l.tradingAccountId)) continue;
      recentTx.push({
        date: l.date,
        customerName: l.customerName,
        module: "Trading Ledger",
        type: l.transactionType,
        amount: l.creditAmount > 0 ? l.creditAmount : -l.debitAmount,
        description: l.description
      });
    }
  }
  if (filterType === "all" || filterType === "IPO") {
    for (const tx of state.ipoTransactions) {
      if (!matchCustomer(tx.customerId) || !inDateRange(tx.transactionDate)) continue;
      if (filterBroker !== "all" && !tradingIdsForBroker.has(tx.tradingAccountId)) continue;
      recentTx.push({
        date: tx.transactionDate,
        customerName: tx.customerName,
        module: "IPO Trade",
        type: tx.transactionType,
        amount: tx.transactionType === "Sell" ? tx.netAmount : -tx.netAmount,
        description: `${tx.ipoName} (${tx.quantity} @ ${formatInr(tx.pricePerShare)})`
      });
    }
  }
  if (filterType === "all" || filterType === "Mutual Funds") {
    for (const m of state.mutualFunds) {
      if (!matchCustomer(m.customerId) || !inDateRange(m.investmentDate)) continue;
      recentTx.push({
        date: m.investmentDate,
        customerName: m.customerName,
        module: "Mutual Fund",
        type: m.investmentType,
        amount: -Number(m.investedAmount || 0),
        description: `${m.schemeName} (${m.folioNumber})`
      });
    }
  }
  if (filterType === "all" || filterType === "FD") {
    for (const f of state.fixedDeposits) {
      if (!matchCustomer(f.customerId) || !inDateRange(f.startDate)) continue;
      if (filterBank !== "all" && f.bankName !== filterBank) continue;
      recentTx.push({
        date: f.startDate,
        customerName: f.customerName,
        module: "Fixed Deposit",
        type: f.interestType,
        amount: -Number(f.principalAmount || 0),
        description: `${f.bankName} · FD ${f.fdNumber}`
      });
    }
  }
  recentTx.sort((a, b) => String(b.date || "").localeCompare(String(a.date || "")));

  const todayIso = new Date().toISOString().split("T")[0];
  const fortyFiveDaysIso = new Date(Date.now() + 45 * 24 * 60 * 60 * 1000).toISOString().split("T")[0];

  const upcomingIpos = state.ipos
    .filter((i) => i.closeDate >= todayIso || (i.allotmentDate && i.allotmentDate >= todayIso) || (i.listingDate && i.listingDate >= todayIso))
    .slice(0, 6);

  const upcomingFdMaturities = activeFds
    .filter((f) => f.maturityDate >= todayIso && f.maturityDate <= fortyFiveDaysIso)
    .slice(0, 6);

  const uniqueBanks = Array.from(new Set(state.bankAccounts.map((b) => b.bankName).filter(Boolean))).sort();
  const uniqueBrokers = Array.from(new Set(state.tradingAccounts.map((t) => t.brokerName).filter(Boolean))).sort();

  const filterBar = el(
    "div",
    { class: "dash-card filter-card" },
    el(
      "div",
      { class: "filter-grid" },
      el(
        "div",
        { class: "field" },
        el("label", { for: "df-cust" }, "Customer"),
        el(
          "select",
          {
            id: "df-cust",
            onChange: (e) => {
              container.dataset.dashCustomer = e.target.value;
              renderFinancialDashboard(container, state, user, profile, navigate);
            }
          },
          el("option", { value: "all", selected: filterCustomer === "all" }, "All Customers"),
          state.customers.map((c) => el("option", { value: c.id, selected: filterCustomer === c.id }, c.displayName))
        )
      ),
      el(
        "div",
        { class: "field" },
        el("label", { for: "df-from" }, "From Date"),
        el("input", {
          type: "date",
          id: "df-from",
          value: filterFrom,
          onChange: (e) => {
            container.dataset.dashFrom = e.target.value;
            renderFinancialDashboard(container, state, user, profile, navigate);
          }
        })
      ),
      el(
        "div",
        { class: "field" },
        el("label", { for: "df-to" }, "To Date"),
        el("input", {
          type: "date",
          id: "df-to",
          value: filterTo,
          onChange: (e) => {
            container.dataset.dashTo = e.target.value;
            renderFinancialDashboard(container, state, user, profile, navigate);
          }
        })
      ),
      el(
        "div",
        { class: "field" },
        el("label", { for: "df-bank" }, "Bank"),
        el(
          "select",
          {
            id: "df-bank",
            onChange: (e) => {
              container.dataset.dashBank = e.target.value;
              renderFinancialDashboard(container, state, user, profile, navigate);
            }
          },
          el("option", { value: "all", selected: filterBank === "all" }, "All Banks"),
          uniqueBanks.map((b) => el("option", { value: b, selected: filterBank === b }, b))
        )
      ),
      el(
        "div",
        { class: "field" },
        el("label", { for: "df-broker" }, "Broker"),
        el(
          "select",
          {
            id: "df-broker",
            onChange: (e) => {
              container.dataset.dashBroker = e.target.value;
              renderFinancialDashboard(container, state, user, profile, navigate);
            }
          },
          el("option", { value: "all", selected: filterBroker === "all" }, "All Brokers"),
          uniqueBrokers.map((b) => el("option", { value: b, selected: filterBroker === b }, b))
        )
      ),
      el(
        "div",
        { class: "field" },
        el("label", { for: "df-type" }, "Activity Type"),
        el(
          "select",
          {
            id: "df-type",
            onChange: (e) => {
              container.dataset.dashType = e.target.value;
              renderFinancialDashboard(container, state, user, profile, navigate);
            }
          },
          ["all", "IPO", "Trading", "FD", "Mutual Funds"].map((t) =>
            el("option", { value: t, selected: filterType === t }, t === "all" ? "All Types" : t)
          )
        )
      )
    )
  );

  container.replaceChildren(
    createPageHeader({
      eyebrow: `Workspace · ${profile?.accountId || ""}`,
      title: `Welcome, ${profile?.displayName || user?.displayName || "Member"}`,
      subtitle: "Consolidated multi-customer portfolio overview calculated directly from your private records.",
      actions: [
        ...(isAdminUser(user)
          ? [el("button", { type: "button", class: "btn btn-secondary", onClick: () => navigate(ROUTES.ADMIN) }, "Admin Users")]
          : []),
        el("button", { type: "button", class: "btn btn-secondary", onClick: () => navigate(ROUTES.CUSTOMERS) }, "Manage Customers"),
        el("button", { type: "button", class: "btn btn-primary", onClick: () => navigate(ROUTES.IPOS) }, "IPO Workspace")
      ]
    }),
    filterBar,
    el(
      "div",
      { class: "stats-grid-4" },
      createStatCard({ label: "Total Customers", value: String(customers.length), hint: `${activeCustomersCount} active` }),
      createStatCard({ label: "Total Allotments", value: String(ipoApps.length), hint: "Filtered allotments" }),
      createStatCard({ label: "Pending Sell Refunds", value: String(pendingSellTxs.length), hint: "Awaiting refund entry" }),
      createStatCard({ label: "Total IPO Investment", value: formatInr(totalIpoInvestment), hint: "Allotted + active applied" }),
      createStatCard({ label: "Trading Account Balance", value: formatInr(totalTradingBalance), hint: `${tradingAccounts.length} active broker account(s)` }),
      createStatCard({ label: "Total FD Investment", value: formatInr(totalFdInvestment), hint: `${activeFds.length} active FD(s)` }),
      createStatCard({ label: "Total Mutual Fund Investment", value: formatInr(totalMfInvestment), hint: `${activeMfs.length} active holding(s)` }),
      createStatCard({ label: "Pending Refunds", value: formatInr(pendingRefundAmount), tone: pendingRefundAmount > 0 ? "warning" : "default", hint: `${pendingRefundApps.length} application(s)` })
    ),
    el(
      "div",
      { class: "dash-grid" },
      el(
        "section",
        { class: "dash-card" },
        el("div", { class: "card-head" }, el("h2", {}, "Recent Transactions"), el("button", { type: "button", class: "btn btn-ghost btn-sm", onClick: () => navigate(ROUTES.TRANSACTIONS) }, "View all")),
        createDataTable({
          id: "dash-recent-tx",
          caption: "Recent financial transactions",
          rows: recentTx.slice(0, 8),
          pageSize: 8,
          emptyTitle: "No transactions recorded",
          emptyDescription: "Transactions from trading ledgers, IPO trades, FDs, and Mutual Funds will appear here.",
          columns: [
            { key: "date", label: "Date", render: (r) => formatShortDate(r.date) },
            { key: "customerName", label: "Customer" },
            { key: "module", label: "Module" },
            { key: "type", label: "Type", render: (r) => statusBadge(r.type, getToneForStatus(r.type)) },
            {
              key: "amount",
              label: "Amount",
              type: "number",
              align: "right",
              render: (r) => el("span", { class: r.amount >= 0 ? "text-success-bold" : "" }, formatInr(Math.abs(r.amount)))
            }
          ]
        })
      ),
      el(
        "section",
        { class: "dash-card" },
        el("div", { class: "card-head" }, el("h2", {}, "Trading Account Balances"), el("button", { type: "button", class: "btn btn-ghost btn-sm", onClick: () => navigate(ROUTES.TRADING_ACCOUNTS) }, "Manage")),
        createDataTable({
          id: "dash-trading-bal",
          caption: "Trading account balances",
          rows: tradingAccounts.slice(0, 8),
          pageSize: 8,
          emptyTitle: "No trading accounts",
          emptyDescription: "Add a broker trading account under a customer to monitor balances.",
          columns: [
            { key: "customerName", label: "Customer" },
            { key: "brokerName", label: "Broker" },
            { key: "tradingCode", label: "Code", render: (r) => el("code", {}, r.tradingCode) },
            { key: "currentBalance", label: "Balance", type: "number", align: "right", render: (r) => el("strong", {}, formatInr(r.currentBalance)) }
          ]
        })
      )
    ),
    el(
      "div",
      { class: "dash-grid" },
      el(
        "section",
        { class: "dash-card" },
        el("div", { class: "card-head" }, el("h2", {}, "Upcoming IPO Events"), el("button", { type: "button", class: "btn btn-ghost btn-sm", onClick: () => navigate(ROUTES.IPOS) }, "IPO Master")),
        createDataTable({
          id: "dash-upcoming-ipos",
          caption: "Upcoming IPO dates",
          rows: upcomingIpos,
          pageSize: 6,
          emptyTitle: "No upcoming IPO events",
          emptyDescription: "Add IPO master records with upcoming close, allotment, or listing dates.",
          columns: [
            { key: "ipoName", label: "IPO" },
            { key: "closeDate", label: "Close", render: (r) => formatShortDate(r.closeDate) },
            { key: "allotmentDate", label: "Allotment", render: (r) => formatShortDate(r.allotmentDate) },
            { key: "listingDate", label: "Listing", render: (r) => formatShortDate(r.listingDate) }
          ]
        })
      ),
      el(
        "section",
        { class: "dash-card" },
        el("div", { class: "card-head" }, el("h2", {}, "Upcoming FD Maturities (45 Days)"), el("button", { type: "button", class: "btn btn-ghost btn-sm", onClick: () => navigate(ROUTES.FIXED_DEPOSITS) }, "All FDs")),
        createDataTable({
          id: "dash-upcoming-fds",
          caption: "Upcoming FD maturities",
          rows: upcomingFdMaturities,
          pageSize: 6,
          emptyTitle: "No FDs maturing soon",
          emptyDescription: "Active fixed deposits maturing in the next 45 days will appear here.",
          columns: [
            { key: "customerName", label: "Customer" },
            { key: "bankName", label: "Bank" },
            { key: "maturityDate", label: "Maturity Date", render: (r) => formatShortDate(r.maturityDate) },
            { key: "maturityAmount", label: "Maturity Amt", type: "number", align: "right", render: (r) => formatInr(r.maturityAmount) }
          ]
        })
      )
    ),
    el(
      "div",
      { class: "dash-grid" },
      el(
        "section",
        { class: "dash-card" },
        el("div", { class: "card-head" }, el("h2", {}, "Pending IPO Refunds"), el("button", { type: "button", class: "btn btn-ghost btn-sm", onClick: () => navigate(ROUTES.IPOS) }, "Refunds")),
        createDataTable({
          id: "dash-pending-refunds",
          caption: "Pending IPO refunds",
          rows: [
            ...pendingSellTxs
              .filter((t) => matchCustomer(t.customerId) && inDateRange(t.transactionDate))
              .map((t) => ({
                customerName: t.customerName,
                ipoName: t.ipoName,
                status: "Pending",
                amount: Number(t.grossAmount || 0)
              })),
            ...pendingRefundApps.map((a) => ({
              customerName: a.customerName,
              ipoName: a.ipoName,
              status: a.applicationStatus,
              amount: computeApplicationPendingRefund(a, state.ipoRefunds)
            }))
          ].slice(0, 6),
          pageSize: 6,
          emptyTitle: "No pending refunds",
          emptyDescription: "Pending Sell transactions awaiting refund will be flagged here.",
          columns: [
            { key: "customerName", label: "Customer" },
            { key: "ipoName", label: "IPO" },
            { key: "status", label: "Status", render: (r) => statusBadge(r.status, getToneForStatus(r.status)) },
            {
              key: "amount",
              label: "Expected Amt",
              type: "number",
              align: "right",
              render: (r) => formatInr(r.amount)
            }
          ]
        })
      ),
      el(
        "section",
        { class: "dash-card" },
        el("div", { class: "card-head" }, el("h2", {}, "Recent Customer Activity"), el("button", { type: "button", class: "btn btn-ghost btn-sm", onClick: () => navigate(ROUTES.SETTINGS) }, "Audit Log")),
        createDataTable({
          id: "dash-recent-activity",
          caption: "Recent customer and portfolio audit activity",
          rows: state.auditLogs.slice(0, 6),
          pageSize: 6,
          emptyTitle: "No recent activity",
          emptyDescription: "Account and customer audit trail events appear here.",
          columns: [
            { key: "createdAt", label: "Time", render: (r) => formatShortDate(r.createdAt) },
            { key: "action", label: "Action", render: (r) => el("code", {}, r.action) },
            { key: "summary", label: "Summary" }
          ]
        })
      )
    )
  );
}
