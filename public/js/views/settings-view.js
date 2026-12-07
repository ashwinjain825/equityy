/**
 * Settings, Encryption Vault, User Profile, Brokerage Rules & Security Audit Log View.
 */

import { createIcon } from "/js/icons.js";
import { getRememberMode, getSessionExpirationDate, isAdminUser, refreshCurrentSession, resendVerificationEmail } from "/js/auth-service.js";
import { getVaultStatus, lockVault } from "/js/services/crypto-vault.js";
import { saveBrokeragePreferences } from "/js/services/portfolio-store.js";
import { formatCalendarDate, formatDateTime, renderAvatar } from "/js/ui.js";
import {
  createDataTable,
  createField,
  createPageHeader,
  el,
  ensureVaultUnlocked,
  formatShortDate,
  statusBadge
} from "/js/views/components.js";

export function renderSettingsView(container, state, user, profile, { onOpenEditProfile }) {
  const vault = getVaultStatus();
  const feedback = el("div", { class: "alert-banner", role: "status", "aria-live": "polite", hidden: true });

  function showSettingsMsg(tone, msg) {
    feedback.dataset.tone = tone;
    feedback.replaceChildren(
      createIcon(tone === "error" ? "alert-circle" : "check-circle", 17),
      el("span", {}, msg)
    );
    feedback.hidden = false;
  }

  const avatarEl = el("div", { class: "avatar-lg", "aria-hidden": "true" });
  renderAvatar(avatarEl, profile.photoURL, profile.displayName || user.displayName);

  const sessionPersistenceVal = el("dd", {}, getRememberMode() === "session" ? "Current browser session only" : "Remembered for 30 days");
  if (getRememberMode() !== "session") {
    getSessionExpirationDate(user)
      .then((d) => {
        if (d) sessionPersistenceVal.textContent = `Remembered until ${formatDateTime(d)}`;
      })
      .catch(() => {});
  }

  // Brokerage rule form
  const brokTypeF = createField({
    id: "pref-brok-type",
    label: "Default Brokerage Mode",
    type: "select",
    value: state.preferences?.defaultBrokerageType || "flat",
    options: [
      { value: "flat", label: "Flat Fee per Order (INR)" },
      { value: "percentage", label: "Percentage of Gross Value (%)" }
    ]
  });
  const brokValF = createField({
    id: "pref-brok-val",
    label: "Default Brokerage Value",
    type: "number",
    value: String(state.preferences?.defaultBrokerageValue ?? 20),
    attrs: { min: "0", step: "0.01" }
  });
  const otherRateF = createField({
    id: "pref-other-rate",
    label: "Default Other Charges (%)",
    type: "number",
    value: String(state.preferences?.defaultOtherChargesRate ?? 0),
    attrs: { min: "0", max: "10", step: "0.001" }
  });

  const savePrefsBtn = el("button", { type: "submit", class: "btn btn-primary btn-sm" }, "Save Brokerage Rules");
  const prefsForm = el(
    "form",
    {
      class: "auth-form",
      onSubmit: async (e) => {
        e.preventDefault();
        savePrefsBtn.disabled = true;
        try {
          await saveBrokeragePreferences({
            defaultBrokerageType: brokTypeF.querySelector("select").value,
            defaultBrokerageValue: Number(brokValF.querySelector("input").value),
            defaultOtherChargesRate: Number(otherRateF.querySelector("input").value)
          });
          showSettingsMsg("success", "Default brokerage calculation rules saved.");
        } catch (err) {
          showSettingsMsg("error", err?.message || "Failed to save preferences.");
        } finally {
          savePrefsBtn.disabled = false;
        }
      }
    },
    el("div", { class: "form-grid-3" }, brokTypeF, brokValF, otherRateF),
    el("div", { class: "button-row" }, savePrefsBtn)
  );

  const sessionCheckFeedback = el("span", { class: "inline-feedback", role: "status", "aria-live": "polite" });

  container.replaceChildren(
    createPageHeader({
      eyebrow: "Account & Security",
      title: "Settings",
      subtitle: "Manage your Equitty account profile, AES-256-GCM Encryption Vault, brokerage calculation rules, and audit logs.",
      actions: [
        el("button", { type: "button", class: "btn btn-secondary", onClick: onOpenEditProfile }, createIcon("pencil", 15), "Edit Profile")
      ]
    }),
    feedback,
    ...(!user.emailVerified
      ? [
          el(
            "div",
            { class: "verify-banner" },
            el(
              "div",
              { class: "verify-banner-copy" },
              createIcon("mail", 18),
              el("div", {}, el("strong", {}, "Verify your email address"), el("p", {}, "Confirm your email address to keep recovery active."))
            ),
            el(
              "div",
              { class: "verify-banner-actions" },
              el(
                "button",
                {
                  type: "button",
                  class: "btn btn-secondary btn-sm",
                  onClick: async () => {
                    await resendVerificationEmail();
                    showSettingsMsg("success", "Verification link sent.");
                  }
                },
                "Resend link"
              ),
              el(
                "button",
                {
                  type: "button",
                  class: "btn btn-ghost btn-sm",
                  onClick: async () => {
                    await refreshCurrentSession();
                    showSettingsMsg("info", user.emailVerified ? "Email verified." : "Still unverified.");
                  }
                },
                "Refresh status"
              )
            )
          )
        ]
      : []),
    el(
      "div",
      { class: "dash-grid" },
      el(
        "section",
        { class: "dash-card" },
        el("div", { class: "card-head" }, el("h2", {}, "Application User Profile"), statusBadge("Completed", "success")),
        el(
          "div",
          { class: "profile-summary-head" },
          avatarEl,
          el("div", {}, el("p", { class: "profile-display-name" }, profile.displayName), el("p", { class: "profile-full-name" }, profile.fullName))
        ),
        el(
          "dl",
          { class: "detail-list" },
          el("div", { class: "detail-row" }, el("dt", {}, "User ID"), el("dd", {}, el("code", {}, profile.accountId))),
          el(
            "div",
            { class: "detail-row" },
            el("dt", {}, "Role"),
            el("dd", {}, statusBadge(isAdminUser(user) ? "Admin" : "Member", isAdminUser(user) ? "info" : "neutral"))
          ),
          el("div", { class: "detail-row" }, el("dt", {}, "Email"), el("dd", {}, profile.email, " ", statusBadge(user.emailVerified ? "Verified" : "Unverified", user.emailVerified ? "success" : "warning"))),
          el("div", { class: "detail-row" }, el("dt", {}, "Age"), el("dd", {}, `${profile.age} years`)),
          el("div", { class: "detail-row" }, el("dt", {}, "Date of birth"), el("dd", {}, formatCalendarDate(profile.dateOfBirth))),
          el("div", { class: "detail-row" }, el("dt", {}, "Timezone"), el("dd", {}, profile.timezone || "UTC"))
        )
      ),
      el(
        "section",
        { class: "dash-card" },
        el("div", { class: "card-head" }, el("h2", {}, "Session & Multi-Tenant Isolation"), statusBadge("Enforced", "info")),
        el(
          "dl",
          { class: "detail-list" },
          el("div", { class: "detail-row" }, el("dt", {}, "Sign-in provider"), el("dd", {}, profile.authProvider === "google.com" ? "Google OAuth 2.0" : "Email & Password")),
          el("div", { class: "detail-row" }, el("dt", {}, "Database isolation path"), el("dd", {}, el("code", {}, `users/${user.uid}`))),
          el("div", { class: "detail-row" }, el("dt", {}, "Last sign-in"), el("dd", {}, formatDateTime(user.metadata?.lastSignInTime))),
          el("div", { class: "detail-row" }, el("dt", {}, "Device session"), sessionPersistenceVal)
        ),
        el(
          "div",
          { class: "card-footer-actions" },
          el(
            "button",
            {
              type: "button",
              class: "btn btn-secondary btn-sm",
              onClick: async () => {
                const refreshed = await refreshCurrentSession();
                const res = await refreshed?.getIdTokenResult();
                if (res) {
                  sessionCheckFeedback.textContent = `Token valid · Expires ${formatDateTime(res.expirationTime)}`;
                }
              }
            },
            createIcon("refresh-cw", 14),
            "Validate session token"
          ),
          sessionCheckFeedback
        )
      )
    ),
    el(
      "div",
      { class: "dash-grid" },
      el(
        "section",
        { class: "dash-card" },
        el(
          "div",
          { class: "card-head" },
          el("h2", {}, "AES-256-GCM Encryption Vault"),
          statusBadge(vault.unlocked ? "Unlocked" : vault.configured ? "Locked" : "Not Initialized", vault.unlocked ? "success" : "warning")
        ),
        el("p", { class: "card-intro" }, "Protects Aadhaar, PAN, and Bank Account numbers with PBKDF2-SHA256 (250,000 iterations) and AES-256-GCM. Keys remain strictly in memory and are cleared on lock or sign-out."),
        el(
          "div",
          { class: "button-row" },
          vault.unlocked
            ? el(
                "button",
                {
                  type: "button",
                  class: "btn btn-secondary",
                  onClick: () => {
                    lockVault();
                    renderSettingsView(container, state, user, profile, { onOpenEditProfile });
                  }
                },
                createIcon("lock", 15),
                "Lock Vault Now"
              )
            : el(
                "button",
                {
                  type: "button",
                  class: "btn btn-primary",
                  onClick: async () => {
                    const ok = await ensureVaultUnlocked();
                    if (ok) renderSettingsView(container, state, user, profile, { onOpenEditProfile });
                  }
                },
                createIcon("lock-open", 15),
                vault.configured ? "Unlock Vault" : "Initialize Vault"
              )
        )
      ),
      el(
        "section",
        { class: "dash-card" },
        el("div", { class: "card-head" }, el("h2", {}, "IPO Brokerage Calculation Rules")),
        el("p", { class: "card-intro" }, "Used to prefill brokerage and charge estimates on IPO Buy/Sell transactions (always manually editable per order)."),
        prefsForm
      )
    ),
    el(
      "section",
      { class: "dash-card" },
      el("div", { class: "card-head" }, el("h2", {}, `Security & Financial Audit Log (${state.auditLogs.length})`)),
      createDataTable({
        id: "settings-audit-table",
        caption: "Append-only security and financial audit log",
        rows: state.auditLogs,
        pageSize: 12,
        columns: [
          { key: "createdAt", label: "Timestamp", render: (r) => formatShortDate(r.createdAt) },
          { key: "action", label: "Action", render: (r) => el("code", {}, r.action) },
          { key: "entityType", label: "Entity" },
          { key: "summary", label: "Summary" }
        ]
      })
    )
  );
}
