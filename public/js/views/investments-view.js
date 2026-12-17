/**
 * Fixed Deposits & Mutual Funds Modules (Phase 4).
 * Clearly separates estimated FD interest from realized income,
 * and manually entered MF valuations from live market data.
 */

import { createIcon } from "/js/icons.js";
import { runBackgroundTask } from "/js/services/background-tasks.js";
import {
  recordMutualFundRedemption,
  saveFixedDeposit,
  saveMutualFund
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
  formatNumber,
  formatShortDate,
  getBankOptionLabel,
  getToneForStatus,
  openModalDialog,
  statusBadge
} from "/js/views/components.js";

function openFdModal(state, existing = null) {
  openModalDialog({
    title: existing ? `Edit Fixed Deposit · ${existing.fdNumber}` : "Add Fixed Deposit",
    wide: true,
    buildBody: ({ closeDialog, showError, clearError, bindFormValidation }) => {
      const activeCustomers = state.customers.filter((c) => c.status !== "archived" || c.id === existing?.customerId);
      const custF = createField({
        id: "fd-cust",
        label: "Customer",
        type: "select",
        value: existing?.customerId || activeCustomers[0]?.id || "",
        required: true,
        options: activeCustomers.map((c) => ({ value: c.id, label: `${c.displayName} (${c.customerCode})` }))
      });
      const bankF = createField({ id: "fd-bank", label: "Bank Account", type: "select", value: existing?.bankAccountId || "", required: true, options: [] });
      const fdNoF = createField({ id: "fd-no", label: "FD Number", value: existing?.fdNumber || "", required: true, attrs: { maxlength: "60" } });
      const principalF = createField({ id: "fd-principal", label: "Principal Amount (INR)", type: "number", value: existing?.principalAmount ?? "", required: true, attrs: { min: "1", step: "0.01" } });
      const rateF = createField({ id: "fd-rate", label: "Interest Rate (% p.a.)", type: "number", value: existing?.interestRate ?? "", required: true, attrs: { min: "0.01", max: "50", step: "0.01" } });
      const intTypeF = createField({ id: "fd-int-type", label: "Interest Type", type: "select", value: existing?.interestType || "Cumulative", required: true, options: ["Cumulative", "Non-Cumulative", "Simple"] });
      const startF = createField({ id: "fd-start", label: "Start Date", type: "date", value: existing?.startDate || new Date().toISOString().split("T")[0], required: true });
      const matDateF = createField({ id: "fd-mat-date", label: "Maturity Date", type: "date", value: existing?.maturityDate || "", required: true });
      const matAmtF = createField({ id: "fd-mat-amt", label: "Maturity Amount (INR)", type: "number", value: existing?.maturityAmount ?? "", required: true, attrs: { min: "1", step: "0.01" } });
      const freqF = createField({ id: "fd-freq", label: "Interest Payout Frequency", type: "select", value: existing?.interestPayoutFrequency || "On Maturity", required: true, options: ["On Maturity", "Monthly", "Quarterly", "Half-Yearly", "Yearly"] });
      const statusF = createField({ id: "fd-status", label: "FD Status", type: "select", value: existing?.status || "Active", required: true, options: ["Active", "Matured", "Closed Prematurely"] });
      const notesF = createField({ id: "fd-notes", label: "Additional Notes", type: "textarea", value: existing?.notes || "", attrs: { maxlength: "500" } });

      const custSelect = custF.querySelector("select");
      const bankSelect = bankF.querySelector("select");

      function populateBanks(cid) {
        const list = state.bankAccounts.filter((b) => b.customerId === cid && (b.status !== "archived" || b.id === existing?.bankAccountId));
        const options = list.length
          ? list.map((b) => el("option", { value: b.id, selected: b.id === existing?.bankAccountId }, getBankOptionLabel(b)))
          : [el("option", { value: "" }, "No bank accounts for customer")];
        bankSelect.replaceChildren(...options);
      }
      populateBanks(custSelect.value);
      custSelect.addEventListener("change", () => populateBanks(custSelect.value));

      const submitBtn = el("button", { type: "submit", class: "btn btn-primary" }, existing ? "Save Fixed Deposit" : "Add Fixed Deposit");
      const form = el(
        "form",
        { class: "auth-form", novalidate: true },
        createFormSection(
          "Customer & Linked Bank",
          el("div", { class: "form-grid-2" }, custF, bankF)
        ),
        createFormSection(
          "Deposit & Interest Terms",
          el("div", { class: "form-grid-3" }, fdNoF, principalF, rateF),
          el("div", { class: "form-grid-3" }, intTypeF, freqF, statusF)
        ),
        createFormSection(
          "Maturity Schedule & Notes",
          el("div", { class: "form-grid-3" }, startF, matDateF, matAmtF),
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
      form.addEventListener("submit", (e) => {
        e.preventDefault();
        clearError();
        if (!validate()) return;
        const payload = {
          customerId: custSelect.value,
          bankAccountId: bankSelect.value,
          fdNumber: fdNoF.querySelector("input").value,
          principalAmount: Number(principalF.querySelector("input").value),
          interestRate: Number(rateF.querySelector("input").value),
          interestType: intTypeF.querySelector("select").value,
          interestPayoutFrequency: freqF.querySelector("select").value,
          status: statusF.querySelector("select").value,
          startDate: startF.querySelector("input").value,
          maturityDate: matDateF.querySelector("input").value,
          maturityAmount: Number(matAmtF.querySelector("input").value),
          notes: notesF.querySelector("textarea").value
        };
        const fdNo = payload.fdNumber.trim() || "FD";
        closeDialog("submitted");
        runBackgroundTask({
          title: existing ? `Updating FD ${fdNo}…` : `Saving FD ${fdNo}…`,
          successMessage: existing
            ? `Fixed Deposit ${fdNo} updated successfully.`
            : `Fixed Deposit ${fdNo} saved successfully.`,
          errorMessage: `Failed to save FD ${fdNo}`,
          dedupeKey: existing?.id ? `save:fd:${existing.id}` : "",
          retryable: true,
          task: () => saveFixedDeposit(payload, existing)
        });
      });

      return form;
    }
  });
}

export function renderFixedDepositsView(container, state) {
  const activeTab = container.dataset.fdTab || "active";
  const todayIso = new Date().toISOString().split("T")[0];
  const thirtyDaysLater = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString().split("T")[0];

  const activeFds = state.fixedDeposits.filter((f) => f.status === "Active");
  const upcomingFds = activeFds.filter((f) => f.maturityDate >= todayIso && f.maturityDate <= thirtyDaysLater);
  const maturedFds = state.fixedDeposits.filter((f) => f.status !== "Active");

  const totalPrincipal = activeFds.reduce((s, f) => s + Number(f.principalAmount || 0), 0);
  const totalExpectedInterest = activeFds.reduce((s, f) => s + Number(f.expectedInterest || 0), 0);
  const totalMaturity = activeFds.reduce((s, f) => s + Number(f.maturityAmount || 0), 0);

  const visibleRows =
    activeTab === "upcoming"
      ? upcomingFds
      : activeTab === "matured"
        ? maturedFds
        : activeTab === "all"
          ? state.fixedDeposits
          : activeFds;

  const tabs = [
    ["active", `Active (${activeFds.length})`],
    ["upcoming", `Upcoming Maturities <= 30d (${upcomingFds.length})`],
    ["matured", `Matured / Closed (${maturedFds.length})`],
    ["all", `All (${state.fixedDeposits.length})`]
  ];

  const tabBar = el(
    "div",
    { class: "module-tabs", role: "tablist", "aria-label": "Fixed deposit views" },
    tabs.map(([key, label]) =>
      el(
        "button",
        {
          type: "button",
          class: `module-tab ${activeTab === key ? "is-active" : ""}`,
          role: "tab",
          "aria-selected": String(activeTab === key),
          onClick: () => {
            container.dataset.fdTab = key;
            renderFixedDepositsView(container, state);
          }
        },
        label
      )
    )
  );

  container.replaceChildren(
    createPageHeader({
      eyebrow: "Fixed Income",
      title: "Fixed Deposits",
      subtitle: "Track customer FDs, maturity schedules, and expected interest (estimated interest is tracked separately from received income).",
      actions: [
        el(
          "button",
          {
            type: "button",
            class: "btn btn-primary",
            disabled: !state.customers.length || !state.bankAccounts.length,
            onClick: () => openFdModal(state)
          },
          createIcon("plus", 16),
          "Add Fixed Deposit"
        )
      ]
    }),
    el(
      "div",
      { class: "stats-grid-4" },
      createStatCard({ label: "Active FD Principal", value: formatInr(totalPrincipal), hint: `${activeFds.length} active FD(s)` }),
      createStatCard({ label: "Expected Interest (Est.)", value: formatInr(totalExpectedInterest), hint: "Estimated, not realized income" }),
      createStatCard({ label: "Projected Maturity Value", value: formatInr(totalMaturity), hint: "Principal + expected interest" }),
      createStatCard({ label: "Maturing in 30 Days", value: String(upcomingFds.length), tone: upcomingFds.length > 0 ? "warning" : "default", hint: "Upcoming maturity alerts" })
    ),
    tabBar,
    el(
      "div",
      { class: "dash-card" },
      createDataTable({
        id: "fixed-deposits-table",
        caption: "Customer fixed deposits",
        rows: visibleRows,
        initialSortKey: "maturityDate",
        columns: [
          { key: "fdNumber", label: "FD No.", render: (r) => el("code", {}, r.fdNumber) },
          { key: "customerName", label: "Customer" },
          { key: "bankAccountLabel", label: "Bank Account", render: (r) => createBankAccountDisplayNode(r.bankAccountId, r.bankAccountLabel, state.bankAccounts) },
          { key: "principalAmount", label: "Principal", type: "number", align: "right", render: (r) => formatInr(r.principalAmount) },
          { key: "interestRate", label: "Rate", type: "number", align: "right", render: (r) => `${r.interestRate}%` },
          { key: "expectedInterest", label: "Est. Interest", type: "number", align: "right", render: (r) => formatInr(r.expectedInterest) },
          { key: "maturityAmount", label: "Maturity Amt", type: "number", align: "right", render: (r) => formatInr(r.maturityAmount) },
          { key: "maturityDate", label: "Maturity Date", render: (r) => formatShortDate(r.maturityDate) },
          { key: "status", label: "Status", render: (r) => statusBadge(r.status, getToneForStatus(r.status)) },
          {
            key: "actions",
            label: "Actions",
            sortable: false,
            render: (r) => el("button", { type: "button", class: "btn btn-ghost btn-sm", onClick: () => openFdModal(state, r) }, "Edit")
          }
        ]
      })
    )
  );
}

// ---------- Mutual Funds ----------

function openMutualFundModal(state, existing = null) {
  openModalDialog({
    title: existing ? `Edit Mutual Fund · ${existing.folioNumber}` : "Add Mutual Fund Investment",
    subtitle: "Valuations are never fabricated—leave Current Valuation blank unless entering a verified manual valuation.",
    wide: true,
    buildBody: ({ closeDialog, showError, clearError, bindFormValidation }) => {
      const activeCustomers = state.customers.filter((c) => c.status !== "archived" || c.id === existing?.customerId);
      const custF = createField({
        id: "mf-cust",
        label: "Customer",
        type: "select",
        value: existing?.customerId || activeCustomers[0]?.id || "",
        required: true,
        options: activeCustomers.map((c) => ({ value: c.id, label: `${c.displayName} (${c.customerCode})` }))
      });
      const amcF = createField({ id: "mf-amc", label: "AMC Name", value: existing?.amcName || "", required: true, attrs: { maxlength: "100", placeholder: "HDFC / SBI / Parag Parikh" } });
      const schemeF = createField({ id: "mf-scheme", label: "Mutual Fund Scheme", value: existing?.schemeName || "", required: true, attrs: { maxlength: "140" } });
      const catF = createField({ id: "mf-cat", label: "Scheme Category", type: "select", value: existing?.schemeCategory || "Equity", required: true, options: ["Equity", "Debt", "Hybrid", "ELSS", "Index", "Liquid", "Other"] });
      const folioF = createField({ id: "mf-folio", label: "Folio Number", value: existing?.folioNumber || "", required: true, attrs: { maxlength: "50" } });
      const typeF = createField({ id: "mf-type", label: "Investment Type", type: "select", value: existing?.investmentType || "Lumpsum", required: true, options: ["Lumpsum", "SIP"] });
      const dateF = createField({ id: "mf-date", label: "Investment Date", type: "date", value: existing?.investmentDate || new Date().toISOString().split("T")[0], required: true });
      const amtF = createField({ id: "mf-amt", label: "Invested Amount (INR)", type: "number", value: existing?.investedAmount ?? "", required: true, attrs: { min: "1", step: "0.01" } });
      const unitsF = createField({ id: "mf-units", label: "Units Purchased", type: "number", value: existing?.unitsPurchased ?? "", required: true, attrs: { min: "0.001", step: "0.001" } });
      const navF = createField({ id: "mf-nav", label: "NAV at Purchase (INR)", type: "number", value: existing?.navAtPurchase ?? "", required: true, attrs: { min: "0.01", step: "0.0001" } });
      const currUnitsF = createField({ id: "mf-cur-units", label: "Current Units", type: "number", value: existing?.currentUnits ?? "", attrs: { min: "0", step: "0.001" } });
      const manValF = createField({
        id: "mf-val",
        label: "Manual Current Valuation (Optional)",
        type: "number",
        value: existing?.manualValuation ?? "",
        hint: "Manually entered valuation only (never estimated).",
        attrs: { min: "0", step: "0.01" }
      });
      const notesF = createField({ id: "mf-notes", label: "Additional Notes", type: "textarea", value: existing?.notes || "", attrs: { maxlength: "500" } });

      const amtInput = amtF.querySelector("input");
      const unitsInput = unitsF.querySelector("input");
      const navInput = navF.querySelector("input");
      const currUnitsInput = currUnitsF.querySelector("input");

      function syncUnits() {
        const a = Number(amtInput.value || 0);
        const n = Number(navInput.value || 0);
        if (a > 0 && n > 0 && !existing) {
          const u = (a / n).toFixed(3);
          unitsInput.value = u;
          currUnitsInput.value = u;
        }
      }
      amtInput.addEventListener("input", syncUnits);
      navInput.addEventListener("input", syncUnits);

      const submitBtn = el("button", { type: "submit", class: "btn btn-primary" }, existing ? "Save Mutual Fund" : "Add Mutual Fund");
      const form = el(
        "form",
        { class: "auth-form", novalidate: true },
        createFormSection(
          "Customer & Scheme Details",
          el("div", { class: "form-grid-2" }, custF, amcF),
          el("div", { class: "form-grid-2" }, schemeF, catF),
          el("div", { class: "form-grid-3" }, folioF, typeF, dateF)
        ),
        createFormSection(
          "Units & Valuation",
          el("div", { class: "form-grid-3" }, amtF, navF, unitsF),
          el("div", { class: "form-grid-2" }, currUnitsF, manValF),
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
      form.addEventListener("submit", (e) => {
        e.preventDefault();
        clearError();
        if (!validate()) return;
        const payload = {
          customerId: custF.querySelector("select").value,
          amcName: amcF.querySelector("input").value,
          schemeName: schemeF.querySelector("input").value,
          schemeCategory: catF.querySelector("select").value,
          folioNumber: folioF.querySelector("input").value,
          investmentType: typeF.querySelector("select").value,
          investmentDate: dateF.querySelector("input").value,
          investedAmount: Number(amtInput.value),
          navAtPurchase: Number(navInput.value),
          unitsPurchased: Number(unitsInput.value),
          currentUnits: currUnitsInput.value === "" ? Number(unitsInput.value) : Number(currUnitsInput.value),
          manualValuation: manValF.querySelector("input").value
        };
        const scheme = payload.schemeName.trim() || "mutual fund";
        closeDialog("submitted");
        runBackgroundTask({
          title: existing ? `Updating ${scheme}…` : `Saving ${scheme}…`,
          successMessage: existing
            ? `Mutual fund "${scheme}" updated successfully.`
            : `Mutual fund "${scheme}" saved successfully.`,
          errorMessage: `Failed to save "${scheme}"`,
          dedupeKey: existing?.id ? `save:mf:${existing.id}` : "",
          retryable: true,
          task: () => saveMutualFund(payload, existing)
        });
      });

      return form;
    }
  });
}

function openMfRedemptionModal(mf) {
  openModalDialog({
    title: `Record Redemption · ${mf.schemeName}`,
    subtitle: `Folio ${mf.folioNumber} · Available Units: ${formatNumber(mf.currentUnits, 3)}`,
    buildBody: ({ closeDialog, showError, clearError, bindFormValidation }) => {
      const unitsF = createField({ id: "red-units", label: "Units to Redeem", type: "number", value: String(mf.currentUnits), required: true, attrs: { min: "0.001", max: String(mf.currentUnits), step: "0.001" } });
      const amtF = createField({ id: "red-amt", label: "Redemption Amount (INR)", type: "number", value: "", required: true, attrs: { min: "0.01", step: "0.01" } });
      const navF = createField({ id: "red-nav", label: "Redemption NAV (INR)", type: "number", value: "", attrs: { min: "0.01", step: "0.0001" } });
      const dateF = createField({ id: "red-date", label: "Redemption Date", type: "date", value: new Date().toISOString().split("T")[0], required: true });
      const remF = createField({ id: "red-rem", label: "Remarks", value: "", attrs: { maxlength: "200" } });

      const submitBtn = el("button", { type: "submit", class: "btn btn-primary" }, "Confirm Redemption");
      const form = el(
        "form",
        { class: "auth-form", novalidate: true },
        createFormSection(
          "Redemption Units & Proceeds",
          el("div", { class: "form-grid-2" }, unitsF, amtF),
          el("div", { class: "form-grid-2" }, navF, dateF),
          remF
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
        const redemption = {
          units: Number(unitsF.querySelector("input").value),
          amount: Number(amtF.querySelector("input").value),
          nav: Number(navF.querySelector("input").value || 0),
          date: dateF.querySelector("input").value,
          remarks: remF.querySelector("input").value
        };
        closeDialog("submitted");
        runBackgroundTask({
          title: `Recording redemption for ${mf.schemeName}…`,
          successMessage: `Redemption for ${mf.schemeName} recorded successfully.`,
          errorMessage: `Failed to record redemption for ${mf.schemeName}`,
          dedupeKey: `redeem:mf:${mf.id}`,
          lockKey: `mf:${mf.id}`,
          retryable: true,
          task: () => recordMutualFundRedemption(mf.id, redemption)
        });
      });

      return form;
    }
  });
}

export function renderMutualFundsView(container, state) {
  const activeMfs = state.mutualFunds.filter((m) => m.status !== "Redeemed");
  const totalInvested = activeMfs.reduce((s, m) => s + Number(m.investedAmount || 0), 0);
  const totalRedeemed = state.mutualFunds.reduce((s, m) => s + Number(m.redemptionAmount || 0), 0);
  const manualValRows = activeMfs.filter((m) => typeof m.manualValuation === "number");
  const manualValSum = manualValRows.reduce((s, m) => s + Number(m.manualValuation || 0), 0);

  container.replaceChildren(
    createPageHeader({
      eyebrow: "Managed Funds",
      title: "Mutual Funds",
      subtitle: "Manage SIP and lumpsum mutual fund folios, partial/complete redemptions, and manually entered valuations.",
      actions: [
        el(
          "button",
          {
            type: "button",
            class: "btn btn-primary",
            disabled: !state.customers.length,
            onClick: () => openMutualFundModal(state)
          },
          createIcon("plus", 16),
          "Add Mutual Fund"
        )
      ]
    }),
    el(
      "div",
      { class: "stats-grid-4" },
      createStatCard({ label: "Active Invested", value: formatInr(totalInvested), hint: `${activeMfs.length} active holding(s)` }),
      createStatCard({ label: "Total Redeemed", value: formatInr(totalRedeemed), hint: "Cumulative redemption proceeds" }),
      createStatCard({
        label: "Manual Valuation Sum",
        value: manualValRows.length ? formatInr(manualValSum) : "Not entered",
        hint: `${manualValRows.length}/${activeMfs.length} manually valued (no fabricated NAV)`
      }),
      createStatCard({ label: "Total Folios", value: String(new Set(state.mutualFunds.map((m) => m.folioNumber)).size), hint: "Unique folio numbers" })
    ),
    el(
      "div",
      { class: "dash-card" },
      createDataTable({
        id: "mutual-funds-table",
        caption: "Customer mutual fund investments",
        rows: state.mutualFunds,
        initialSortKey: "investmentDate",
        initialSortDir: "descending",
        columns: [
          { key: "customerName", label: "Customer" },
          { key: "schemeName", label: "Scheme", render: (r) => el("div", {}, el("strong", {}, r.schemeName), el("div", { class: "table-subtext" }, `${r.amcName} · ${r.schemeCategory}`)) },
          { key: "folioNumber", label: "Folio", render: (r) => el("code", {}, r.folioNumber) },
          { key: "investmentType", label: "Type" },
          { key: "investedAmount", label: "Invested", type: "number", align: "right", render: (r) => formatInr(r.investedAmount) },
          { key: "currentUnits", label: "Current Units", type: "number", align: "right", render: (r) => formatNumber(r.currentUnits, 3) },
          {
            key: "manualValuation",
            label: "Valuation (Manual)",
            type: "number",
            align: "right",
            render: (r) =>
              typeof r.manualValuation === "number"
                ? el("div", {}, el("span", {}, formatInr(r.manualValuation)), el("div", { class: "table-subtext" }, "Manual entry"))
                : el("span", { class: "table-subtext" }, "Not set")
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
                r.currentUnits > 0
                  ? el("button", { type: "button", class: "btn btn-secondary btn-sm", onClick: () => openMfRedemptionModal(r) }, "Redeem")
                  : null,
                el("button", { type: "button", class: "btn btn-ghost btn-sm", onClick: () => openMutualFundModal(state, r) }, "Edit")
              )
          }
        ]
      })
    )
  );
}
