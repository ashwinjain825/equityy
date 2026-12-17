/**
 * Settings, Encryption Vault, User Profile, Brokerage Rules & Security Audit Log View.
 */

import { createIcon } from "/js/icons.js";
import { runBackgroundTask } from "/js/services/background-tasks.js";
import {
  checkVaultEmailVerificationStatus,
  clearVaultEmailChangeVerification,
  getRememberMode,
  getSessionExpirationDate,
  isAdminUser,
  isVaultEmailChangeVerified,
  refreshCurrentSession,
  resendVerificationEmail,
  sendVaultChangeVerificationEmail
} from "/js/auth-service.js";
import { recordAuditEvent } from "/js/services/audit-service.js";
import {
  changeVaultPassphrase,
  getVaultStatus,
  isVaultUnlocked,
  lockVault,
  unlockVault,
  warmVaultCacheForState
} from "/js/services/crypto-vault.js";
import { saveBrokeragePreferences } from "/js/services/portfolio-store.js";
import { bindFormKeyboardNavigation, formatCalendarDate, formatDateTime, renderAvatar } from "/js/ui.js";
import {
  createDataTable,
  createField,
  createFormSection,
  createPageHeader,
  el,
  ensureVaultUnlocked,
  formatShortDate,
  openModalDialog,
  statusBadge
} from "/js/views/components.js";

function createToggleablePasswordInput({ id, name, placeholder, required = true, minlength = 8 }) {
  const errId = `${id}-error`;
  const input = el("input", {
    type: "password",
    id,
    name: name || id,
    minlength: String(minlength),
    required,
    autocomplete: "new-password",
    placeholder,
    "data-error": errId
  });
  const toggleBtn = el(
    "button",
    {
      type: "button",
      class: "password-toggle",
      "aria-pressed": "false",
      "aria-label": "Show password",
      onClick: () => {
        const show = input.type === "password";
        input.type = show ? "text" : "password";
        toggleBtn.setAttribute("aria-pressed", String(show));
        toggleBtn.setAttribute("aria-label", show ? "Hide password" : "Show password");
        toggleBtn.replaceChildren(createIcon(show ? "eye-off" : "eye", 16));
      }
    },
    createIcon("eye", 16)
  );
  return { input, errId, wrap: el("div", { class: "password-wrap" }, input, toggleBtn) };
}

export function openEditVaultPasswordModal(user, state, onSuccess) {
  openModalDialog({
    title: "Edit Encryption Vault Password",
    subtitle: `For security, verify your account email (${user.email}) before updating your vault password.`,
    buildBody: ({ closeDialog, showError, clearError, bindFormValidation }) => {
      const root = el("div", { class: "auth-form" });
      let storageListener = null;

      function cleanup() {
        if (storageListener) {
          window.removeEventListener("storage", storageListener);
          storageListener = null;
        }
      }

      const dialog = root.closest("dialog");
      if (dialog) {
        dialog.addEventListener("close", cleanup, { once: true });
      }

      function renderStep() {
        clearError();
        root.replaceChildren();
        const verified = isVaultEmailChangeVerified(user.uid);

        if (!verified) {
          const statusMsg = el(
            "p",
            { class: "card-intro" },
            `Click below to send a verification email to ${user.email}. Once you click the verification link in your email, you can set a new vault password.`
          );
          const sendBtn = el(
            "button",
            {
              type: "button",
              class: "btn btn-primary",
              onClick: async () => {
                clearError();
                sendBtn.disabled = true;
                sendBtn.textContent = "Sending…";
                try {
                  await sendVaultChangeVerificationEmail();
                  statusMsg.textContent = `Verification email sent to ${user.email}. Open your inbox and click the link, then return here (or click Check Status).`;
                  sendBtn.textContent = "Resend Verification Email";
                } catch (err) {
                  showError(err?.message || "Failed to send verification email.");
                  sendBtn.textContent = "Send Verification Email";
                } finally {
                  sendBtn.disabled = false;
                }
              }
            },
            createIcon("mail", 15),
            "Send Verification Email"
          );

          const checkBtn = el(
            "button",
            {
              type: "button",
              class: "btn btn-secondary",
              onClick: async () => {
                clearError();
                checkBtn.disabled = true;
                try {
                  const ok = await checkVaultEmailVerificationStatus();
                  if (ok) {
                    renderStep();
                  } else {
                    showError("Email verification not detected yet. Click the link sent to your email and try again.");
                  }
                } catch (err) {
                  showError(err?.message || "Could not verify email status.");
                } finally {
                  checkBtn.disabled = false;
                }
              }
            },
            createIcon("refresh-cw", 15),
            "Check Status"
          );

          if (!storageListener) {
            storageListener = (ev) => {
              if (!root.isConnected) {
                cleanup();
                return;
              }
              if (ev.key === "equitty_vault_email_verified" && isVaultEmailChangeVerified(user.uid)) {
                renderStep();
              }
            };
            window.addEventListener("storage", storageListener);
          }

          root.append(
            el("div", { class: "alert-banner", "data-tone": "info" }, createIcon("mail", 17), el("span", {}, `Verification required for ${user.email}`)),
            statusMsg,
            el(
              "div",
              { class: "modal-actions" },
              el("button", { type: "button", class: "btn btn-secondary", onClick: () => { cleanup(); closeDialog("cancel"); } }, "Cancel"),
              checkBtn,
              sendBtn
            )
          );
          return;
        }

        cleanup();
        const unlocked = isVaultUnlocked();
        const currentPass = !unlocked
          ? createToggleablePasswordInput({
              id: "vault-edit-current",
              name: "currentPassphrase",
              placeholder: "Enter your current vault password",
              required: true
            })
          : null;
        const newPass = createToggleablePasswordInput({
          id: "vault-edit-new",
          name: "newPassphrase",
          placeholder: "At least 8 characters",
          required: true
        });
        const confirmPass = createToggleablePasswordInput({
          id: "vault-edit-confirm",
          name: "confirmPassphrase",
          placeholder: "Re-enter new vault password",
          required: true
        });

        const submitBtn = el("button", { type: "submit", class: "btn btn-primary" }, "Update Vault Password");
        const form = el(
          "form",
          { class: "auth-form", novalidate: true },
          el(
            "div",
            { class: "alert-banner", "data-tone": "success" },
            createIcon("check-circle", 17),
            el("span", {}, unlocked ? "Email verified. Existing encrypted data will be re-encrypted automatically." : "Email verified. Enter your current and new vault password.")
          ),
          createFormSection(
            "Vault Credentials",
            currentPass
              ? el(
                  "div",
                  { class: "field" },
                  el("label", { for: "vault-edit-current" }, "Current Vault Password ", el("span", { class: "req" }, "*")),
                  currentPass.wrap,
                  el("span", { id: currentPass.errId, class: "field-error", hidden: true })
                )
              : null,
            el(
              "div",
              { class: "form-grid-2" },
              el(
                "div",
                { class: "field" },
                el("label", { for: "vault-edit-new" }, "New Vault Password ", el("span", { class: "req" }, "*")),
                newPass.wrap,
                el("span", { id: newPass.errId, class: "field-error", hidden: true })
              ),
              el(
                "div",
                { class: "field" },
                el("label", { for: "vault-edit-confirm" }, "Confirm New Vault Password ", el("span", { class: "req" }, "*")),
                confirmPass.wrap,
                el("span", { id: confirmPass.errId, class: "field-error", hidden: true })
              )
            )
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
          if (newPass.input.value !== confirmPass.input.value) {
            showError("New vault passwords do not match.");
            return;
          }

          const currentPassphrase = currentPass ? currentPass.input.value : "";
          const newPassphrase = newPass.input.value;

          if (!isVaultUnlocked()) {
            submitBtn.disabled = true;
            submitBtn.textContent = "Verifying password…";
            try {
              await unlockVault(user.uid, currentPassphrase);
            } catch (err) {
              submitBtn.disabled = false;
              submitBtn.textContent = "Update Vault Password";
              showError(err?.message || "Incorrect current vault password.");
              return;
            }
          }

          closeDialog("submitted");
          runBackgroundTask({
            title: "Updating vault password & re-encrypting records…",
            successMessage: "Vault password updated and all encrypted records re-encrypted.",
            errorMessage: "Failed to update vault password",
            dedupeKey: "vault:rekey",
            lockKey: "vault:write",
            task: async () => {
              await changeVaultPassphrase(user.uid, {
                currentPassphrase,
                newPassphrase
              });
              clearVaultEmailChangeVerification();
              await warmVaultCacheForState(state).catch(() => {});
              await recordAuditEvent({
                action: "VAULT_PASSPHRASE_CHANGED",
                entityType: "vault",
                summary: "Updated Encryption Vault password after email verification and re-encrypted records."
              });
              if (onSuccess) onSuccess();
            }
          });
        });

        root.append(form);
      }

      renderStep();
      return root;
    }
  });
}

export function renderSettingsView(
  container,
  state,
  user,
  profile,
  { onOpenEditProfile, vaultEmailVerifyResult = null, onConsumeVaultEmailResult = null }
) {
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

  if (vaultEmailVerifyResult) {
    if (vaultEmailVerifyResult.verified) {
      showSettingsMsg("success", "Email verified. You can now set your new Encryption Vault password.");
    } else if (vaultEmailVerifyResult.errorMessage) {
      showSettingsMsg("error", vaultEmailVerifyResult.errorMessage);
    }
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
      onSubmit: (e) => {
        e.preventDefault();
        const payload = {
          defaultBrokerageType: brokTypeF.querySelector("select").value,
          defaultBrokerageValue: Number(brokValF.querySelector("input").value),
          defaultOtherChargesRate: Number(otherRateF.querySelector("input").value)
        };
        runBackgroundTask({
          title: "Saving brokerage rules…",
          successMessage: "Default brokerage calculation rules saved.",
          errorMessage: "Failed to save brokerage rules",
          dedupeKey: "save:preferences",
          retryable: true,
          task: () => saveBrokeragePreferences(payload)
        });
      }
    },
    el("div", { class: "form-grid-3" }, brokTypeF, brokValF, otherRateF),
    el("div", { class: "button-row" }, savePrefsBtn)
  );
  bindFormKeyboardNavigation(prefsForm);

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
                  onClick: () => {
                    runBackgroundTask({
                      title: "Sending verification email…",
                      successMessage: "Verification link sent to your email.",
                      errorMessage: "Failed to send verification email",
                      dedupeKey: "auth:verify-email",
                      task: () => resendVerificationEmail()
                    });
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
              ),
          vault.configured
            ? el(
                "button",
                {
                  type: "button",
                  class: "btn btn-secondary",
                  onClick: () =>
                    openEditVaultPasswordModal(user, state, () => {
                      if (container.isConnected) {
                        renderSettingsView(container, state, user, profile, { onOpenEditProfile });
                      }
                    })
                },
                createIcon("key-round", 15),
                "Edit Vault Password"
              )
            : null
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

  if (vaultEmailVerifyResult?.verified && vault.configured) {
    if (onConsumeVaultEmailResult) onConsumeVaultEmailResult();
    openEditVaultPasswordModal(user, state, () => {
      if (container.isConnected) {
        renderSettingsView(container, state, user, profile, { onOpenEditProfile });
      }
    });
  } else if (vaultEmailVerifyResult && onConsumeVaultEmailResult) {
    onConsumeVaultEmailResult();
  }
}
