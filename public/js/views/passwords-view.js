/**
 * Customer Platform Passwords Vault View.
 * Stores and displays customer credentials across platforms (brokers, banks, depositories, portals)
 * encrypted client-side with AES-256-GCM. When the Encryption Vault is unlocked, all credentials
 * are displayed in full plaintext (never masked with *****).
 */

import { createIcon } from "/js/icons.js";
import { runBackgroundTask } from "/js/services/background-tasks.js";
import {
  decryptSensitiveValue,
  getCachedDecryptedValue,
  isVaultUnlocked,
  lockVault
} from "/js/services/crypto-vault.js";
import { deletePasswordEntry, savePasswordEntry } from "/js/services/portfolio-store.js";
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
  openConfirmDialog,
  openModalDialog,
  statusBadge
} from "/js/views/components.js";

const PLATFORM_CATEGORIES = [
  "Broker / Trading",
  "Banking",
  "Demat / Depository",
  "Mutual Fund",
  "Government / Tax",
  "Email",
  "Other"
];

function createCopyButton(getText, label) {
  const btn = el(
    "button",
    {
      type: "button",
      class: "btn btn-ghost btn-sm",
      title: `Copy ${label}`,
      "aria-label": `Copy ${label}`,
      onClick: async () => {
        try {
          const val = await getText();
          if (!val) return;
          await navigator.clipboard.writeText(val);
          btn.replaceChildren(createIcon("check", 14), "Copied");
          setTimeout(() => {
            btn.replaceChildren(createIcon("copy", 14), "Copy");
          }, 1500);
        } catch {
          // Clipboard permission may be denied
        }
      }
    },
    createIcon("copy", 14),
    "Copy"
  );
  return btn;
}

export async function openPasswordModal(state, defaultCustomerId = "", existing = null) {
  const unlocked = await ensureVaultUnlocked();
  if (!unlocked) return;

  let initialPassword = "";
  let initialTpin = "";
  if (existing?.passwordEnc) {
    initialPassword = await decryptSensitiveValue(existing.passwordEnc).catch(() => "");
  }
  if (existing?.tpinEnc) {
    initialTpin = await decryptSensitiveValue(existing.tpinEnc).catch(() => "");
  }

  openModalDialog({
    title: existing ? `Edit Password · ${existing.platformName}` : "Add Platform Password",
    subtitle: "Credentials are encrypted client-side with AES-256-GCM before saving to your private workspace.",
    wide: true,
    buildBody: ({ closeDialog, showError, clearError, bindFormValidation }) => {
      const activeCustomers = state.customers.filter(
        (c) => c.status !== "archived" || c.id === (existing?.customerId || defaultCustomerId)
      );
      const initialCustId =
        existing?.customerId ||
        (defaultCustomerId && defaultCustomerId !== "all" ? defaultCustomerId : activeCustomers[0]?.id || "");

      const custF = createField({
        id: "pw-customer",
        label: "Customer",
        type: "select",
        value: initialCustId,
        required: true,
        options: activeCustomers.map((c) => ({
          value: c.id,
          label: `${c.displayName} (${c.customerCode})`
        }))
      });
      const platformF = createField({
        id: "pw-platform",
        label: "Platform / Website Name",
        value: existing?.platformName || "",
        required: true,
        attrs: { maxlength: "100", placeholder: "Zerodha Kite / HDFC NetBanking / CDSL Easiest", autofocus: true }
      });
      const categoryF = createField({
        id: "pw-category",
        label: "Category",
        type: "select",
        value: existing?.platformCategory || "Broker / Trading",
        required: true,
        options: PLATFORM_CATEGORIES
      });
      const urlF = createField({
        id: "pw-url",
        label: "Login URL (Optional)",
        type: "url",
        value: existing?.loginUrl || "",
        attrs: { maxlength: "500", placeholder: "https://kite.zerodha.com", spellcheck: "false" }
      });
      const usernameF = createField({
        id: "pw-username",
        label: "Username / User ID / Email",
        value: existing?.username || "",
        required: true,
        attrs: { maxlength: "150", autocomplete: "off", autocorrect: "off", autocapitalize: "none", spellcheck: "false" }
      });
      const passwordF = createField({
        id: "pw-secret",
        label: "Password",
        type: "text",
        value: initialPassword,
        required: true,
        attrs: {
          maxlength: "200",
          class: "input-mono",
          autocomplete: "off",
          autocorrect: "off",
          autocapitalize: "none",
          spellcheck: "false"
        }
      });
      const tpinF = createField({
        id: "pw-tpin",
        label: "TPIN / MPIN / Secondary PIN (Optional)",
        type: "text",
        value: initialTpin,
        attrs: {
          maxlength: "100",
          class: "input-mono",
          autocomplete: "off",
          autocorrect: "off",
          autocapitalize: "none",
          spellcheck: "false",
          placeholder: "Optional TPIN, MPIN, or profile password"
        }
      });
      const notesF = createField({
        id: "pw-notes",
        label: "Security Questions / Notes (Optional)",
        type: "textarea",
        value: existing?.notes || "",
        attrs: { maxlength: "500" }
      });

      const submitBtn = el(
        "button",
        { type: "submit", class: "btn btn-primary" },
        existing ? "Save Password" : "Add Password"
      );

      const form = el(
        "form",
        { class: "auth-form", novalidate: true },
        createFormSection(
          "Customer & Platform",
          el("div", { class: "form-grid-2" }, custF, categoryF),
          el("div", { class: "form-grid-2" }, platformF, urlF)
        ),
        createFormSection(
          "Encrypted Credentials",
          el("div", { class: "form-grid-2" }, usernameF, passwordF),
          tpinF,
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
        const payload = {
          customerId: custF.querySelector("select").value,
          platformName: platformF.querySelector("input").value,
          platformCategory: categoryF.querySelector("select").value,
          loginUrl: urlF.querySelector("input").value,
          username: usernameF.querySelector("input").value,
          password: passwordF.querySelector("input").value,
          tpin: tpinF.querySelector("input").value,
          notes: notesF.querySelector("textarea").value
        };
        const label = payload.platformName.trim() || "password";
        closeDialog("submitted");
        runBackgroundTask({
          title: existing ? `Updating ${label} password…` : `Saving ${label} password…`,
          successMessage: existing
            ? `${label} password updated successfully.`
            : `${label} password saved successfully.`,
          errorMessage: `Failed to save ${label} password`,
          dedupeKey: existing?.id ? `save:password:${existing.id}` : "",
          lockKey: "vault:write",
          retryable: true,
          task: () => savePasswordEntry(payload, existing)
        });
      });

      return form;
    }
  });
}

export function buildPasswordsTable(rows, state, { showCustomerColumn = true, onAfterChange = null } = {}) {
  const unlocked = isVaultUnlocked();

  const columns = [
    ...(showCustomerColumn ? [{ key: "customerName", label: "Customer" }] : []),
    {
      key: "platformName",
      label: "Platform",
      render: (r) =>
        el(
          "div",
          {},
          r.loginUrl
            ? el(
                "a",
                {
                  href: r.loginUrl,
                  target: "_blank",
                  rel: "noopener noreferrer",
                  class: "table-external-link"
                },
                el("strong", {}, r.platformName)
              )
            : el("strong", {}, r.platformName),
          el("div", { class: "table-subtext" }, r.platformCategory || "Other")
        )
    },
    {
      key: "username",
      label: "Username / Login ID",
      render: (r) =>
        el(
          "div",
          { class: "detail-mono-group" },
          el("code", {}, r.username || "—"),
          createCopyButton(() => Promise.resolve(r.username || ""), "username")
        )
    },
    {
      key: "password",
      label: "Password",
      sortable: false,
      render: (r) => {
        if (!unlocked) {
          return statusBadge("Vault Locked", "warning");
        }
        return el(
          "div",
          { class: "detail-mono-group" },
          createVaultTextNode(r.passwordEnc, "Vault Locked", "code"),
          createCopyButton(
            async () =>
              getCachedDecryptedValue(r.passwordEnc) ?? (await decryptSensitiveValue(r.passwordEnc)),
            "password"
          )
        );
      }
    },
    {
      key: "tpin",
      label: "TPIN / MPIN",
      sortable: false,
      render: (r) => {
        if (!r.tpinEnc) return "—";
        if (!unlocked) {
          return statusBadge("Vault Locked", "warning");
        }
        return el(
          "div",
          { class: "detail-mono-group" },
          createVaultTextNode(r.tpinEnc, "Vault Locked", "code"),
          createCopyButton(
            async () =>
              getCachedDecryptedValue(r.tpinEnc) ?? (await decryptSensitiveValue(r.tpinEnc)),
            "TPIN"
          )
        );
      }
    },
    {
      key: "notes",
      label: "Notes",
      render: (r) => (r.notes ? el("span", { class: "table-subtext" }, r.notes) : "—")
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
              onClick: () => openPasswordModal(state, r.customerId, r)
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
                  title: `Delete ${r.platformName} password?`,
                  message: `Permanently delete the stored ${r.platformName} credentials for ${r.customerName}? This cannot be undone.`,
                  confirmLabel: "Delete Password",
                  onConfirm: () => {
                    runBackgroundTask({
                      title: `Deleting ${r.platformName} password…`,
                      successMessage: `${r.platformName} credentials deleted.`,
                      errorMessage: `Failed to delete ${r.platformName} password`,
                      dedupeKey: `delete:password:${r.id}`,
                      lockKey: `password:${r.id}`,
                      retryable: true,
                      task: async () => {
                        await deletePasswordEntry(r);
                        if (onAfterChange) onAfterChange();
                      }
                    });
                  }
                })
            },
            "Delete"
          )
        )
    }
  ];

  return createDataTable({
    id: showCustomerColumn ? "passwords-table" : "cust-passwords-table",
    caption: "Stored customer platform passwords",
    rows,
    initialSortKey: "platformName",
    emptyTitle: "No passwords saved yet",
    emptyDescription: "Add platform credentials (brokers, banks, depositories, tax portals) for this customer.",
    columns
  });
}

export function renderPasswordsView(container, state) {
  let selectedCustomerId = container.dataset.pwCustomer || state.customers[0]?.id || "all";
  if (
    selectedCustomerId !== "all" &&
    state.customers.length > 0 &&
    !state.customers.some((c) => c.id === selectedCustomerId)
  ) {
    selectedCustomerId = state.customers[0].id;
  }
  let categoryFilter = container.dataset.pwCategory || "all";
  let search = container.dataset.pwSearch || "";

  const unlocked = isVaultUnlocked();

  const filtered = state.passwords.filter((p) => {
    if (selectedCustomerId !== "all" && p.customerId !== selectedCustomerId) return false;
    if (categoryFilter !== "all" && p.platformCategory !== categoryFilter) return false;
    const q = search.trim().toLowerCase();
    if (!q) return true;
    return (
      String(p.customerName || "").toLowerCase().includes(q) ||
      String(p.platformName || "").toLowerCase().includes(q) ||
      String(p.platformCategory || "").toLowerCase().includes(q) ||
      String(p.username || "").toLowerCase().includes(q) ||
      String(p.notes || "").toLowerCase().includes(q)
    );
  });

  const selectedCustomer =
    selectedCustomerId !== "all" ? state.customers.find((c) => c.id === selectedCustomerId) : null;

  const customerPasswordsCount = selectedCustomer
    ? state.passwords.filter((p) => p.customerId === selectedCustomer.id).length
    : state.passwords.length;

  const uniquePlatforms = new Set(filtered.map((p) => String(p.platformName || "").trim().toLowerCase())).size;

  const customerSelect = el(
    "select",
    {
      id: "pw-customer-select",
      "aria-label": "Select customer",
      onChange: (e) => {
        container.dataset.pwCustomer = e.target.value;
        renderPasswordsView(container, state);
      }
    },
    el("option", { value: "all", selected: selectedCustomerId === "all" }, "All Customers"),
    state.customers.map((c) =>
      el(
        "option",
        { value: c.id, selected: selectedCustomerId === c.id },
        `${c.displayName} (${c.customerCode})`
      )
    )
  );

  const categorySelect = el(
    "select",
    {
      id: "pw-category-select",
      "aria-label": "Filter by platform category",
      onChange: (e) => {
        container.dataset.pwCategory = e.target.value;
        renderPasswordsView(container, state);
      }
    },
    el("option", { value: "all", selected: categoryFilter === "all" }, "All Categories"),
    PLATFORM_CATEGORIES.map((cat) =>
      el("option", { value: cat, selected: categoryFilter === cat }, cat)
    )
  );

  const searchInput = el("input", {
    type: "search",
    id: "pw-search-input",
    placeholder: "Search platform, username, or notes…",
    value: search,
    onInput: (e) => {
      container.dataset.pwSearch = e.target.value;
      renderPasswordsView(container, state);
    }
  });

  container.replaceChildren(
    createPageHeader({
      eyebrow: "Credential Vault",
      title: "Passwords",
      subtitle: "Select a customer to view and manage all of their saved platform logins and PINs.",
      actions: [
        unlocked
          ? el(
              "button",
              {
                type: "button",
                class: "btn btn-secondary",
                onClick: () => {
                  lockVault();
                  renderPasswordsView(container, state);
                }
              },
              createIcon("lock", 15),
              "Lock Vault"
            )
          : el(
              "button",
              {
                type: "button",
                class: "btn btn-secondary",
                onClick: async () => {
                  const ok = await ensureVaultUnlocked();
                  if (ok) renderPasswordsView(container, state);
                }
              },
              createIcon("lock-open", 15),
              "Unlock Vault"
            ),
        el(
          "button",
          {
            type: "button",
            class: "btn btn-primary",
            disabled: !state.customers.length,
            onClick: () => openPasswordModal(state, selectedCustomerId)
          },
          createIcon("plus", 16),
          "Add Password"
        )
      ]
    }),
    ...(!unlocked
      ? [
          el(
            "div",
            { class: "verify-banner" },
            el(
              "div",
              { class: "verify-banner-copy" },
              createIcon("lock", 18),
              el(
                "div",
                {},
                el("strong", {}, "Encryption Vault is locked"),
                el("p", {}, "Unlock your Encryption Vault to view decrypted passwords and TPINs in plain text.")
              )
            ),
            el(
              "div",
              { class: "verify-banner-actions" },
              el(
                "button",
                {
                  type: "button",
                  class: "btn btn-primary btn-sm",
                  onClick: async () => {
                    const ok = await ensureVaultUnlocked();
                    if (ok) renderPasswordsView(container, state);
                  }
                },
                createIcon("lock-open", 14),
                "Unlock Vault"
              )
            )
          )
        ]
      : []),
    el(
      "div",
      { class: "stats-grid-4" },
      createStatCard({
        label: selectedCustomer ? "Customer Scope" : "Workspace Scope",
        value: selectedCustomer ? selectedCustomer.displayName : "All Customers",
        hint: selectedCustomer ? selectedCustomer.customerCode : `${state.customers.length} customer(s)`
      }),
      createStatCard({
        label: "Saved Passwords",
        value: String(customerPasswordsCount),
        hint: selectedCustomer ? "For selected customer" : "Across all customers"
      }),
      createStatCard({
        label: "Platforms Shown",
        value: String(uniquePlatforms),
        hint: `${filtered.length} matching record(s)`
      }),
      createStatCard({
        label: "Vault Status",
        value: unlocked ? "Unlocked" : "Locked",
        tone: unlocked ? "success" : "warning",
        hint: unlocked ? "Full plaintext visible" : "Unlock to decrypt"
      })
    ),
    !state.customers.length
      ? createEmptyState({
          icon: "users",
          title: "No customers available",
          description: "Add a customer first in the Customers tab before storing platform passwords."
        })
      : el(
          "div",
          { class: "dash-card" },
          el(
            "div",
            { class: "toolbar-row" },
            el("search", { class: "search-box" }, createIcon("search", 16), searchInput),
            el("div", { class: "toolbar-filters" }, customerSelect, categorySelect)
          ),
          buildPasswordsTable(filtered, state, {
            showCustomerColumn: selectedCustomerId === "all"
          })
        )
  );
}
