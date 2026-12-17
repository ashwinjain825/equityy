/**
 * Reusable DOM, table, formatting, modal, and Encryption Vault UI components.
 * Uses safe DOM construction (no unsafe innerHTML) and semantic accessibility patterns.
 */

import { auth } from "/firebase-config.js";
import { createIcon } from "/js/icons.js";
import { recordAuditEvent } from "/js/services/audit-service.js";
import {
  getCachedDecryptedValue,
  getVaultStatus,
  initializeVault,
  isVaultUnlocked,
  loadVaultConfig,
  unlockVault,
  warmVaultCacheForState
} from "/js/services/crypto-vault.js";
import { getPortfolioState } from "/js/services/portfolio-store.js";
import { bindFormKeyboardNavigation } from "/js/ui.js";
import { bindFormValidation } from "/js/validation.js";

const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });

export function el(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs || {})) {
    if (value === null || value === undefined || value === false) continue;
    if (key === "class") {
      node.className = value;
    } else if (key === "dataset") {
      Object.assign(node.dataset, value);
    } else if (key.startsWith("on") && typeof value === "function") {
      node.addEventListener(key.slice(2).toLowerCase(), value);
    } else if (value === true) {
      node.setAttribute(key, "");
    } else {
      node.setAttribute(key, String(value));
    }
  }
  for (const child of children.flat()) {
    if (child === null || child === undefined || child === false) continue;
    node.append(child instanceof Node ? child : document.createTextNode(String(child)));
  }
  return node;
}

export function formatInr(value) {
  const num = Number(value);
  if (!Number.isFinite(num)) return "—";
  return new Intl.NumberFormat("en-IN", {
    style: "currency",
    currency: "INR",
    minimumFractionDigits: 2,
    maximumFractionDigits: 2
  }).format(num);
}

export function formatNumber(value, decimals = 2) {
  const num = Number(value);
  if (!Number.isFinite(num)) return "—";
  return new Intl.NumberFormat("en-IN", {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals
  }).format(num);
}

export function formatShortDate(iso) {
  if (!iso) return "—";
  if (typeof iso?.toDate === "function") {
    return new Intl.DateTimeFormat("en-IN", { dateStyle: "medium", timeStyle: "short" }).format(
      iso.toDate()
    );
  }
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(iso));
  if (!match) return String(iso);
  const d = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])));
  return new Intl.DateTimeFormat("en-IN", { dateStyle: "medium", timeZone: "UTC" }).format(d);
}

export function statusBadge(label, tone = "neutral") {
  const toneClass =
    tone === "success"
      ? "badge-success"
      : tone === "info"
        ? "badge-info"
        : tone === "warning"
          ? "badge-warning"
          : tone === "error"
            ? "badge-error"
            : "";
  return el("span", { class: `badge ${toneClass}` }, label);
}

export function getToneForStatus(status) {
  const s = String(status || "").toLowerCase();
  if (
    ["active", "allotted", "settled", "completed", "refunded", "mandate approved", "buy"].includes(s)
  ) {
    return "success";
  }
  if (
    ["applied", "mandate pending", "partially allotted", "partial", "partially redeemed", "sell"].includes(s)
  ) {
    return "info";
  }
  if (["pending", "refund pending", "matured"].includes(s)) {
    return "warning";
  }
  if (["archived", "not allotted", "cancelled", "failed", "closed prematurely", "redeemed"].includes(s)) {
    return "error";
  }
  return "neutral";
}

export function createPageHeader({ eyebrow, title, subtitle, actions = [] }) {
  return el(
    "div",
    { class: "page-header" },
    el(
      "div",
      {},
      eyebrow ? el("p", { class: "dash-eyebrow" }, eyebrow) : null,
      el("h1", { class: "dash-title" }, title),
      subtitle ? el("p", { class: "dash-subtitle" }, subtitle) : null
    ),
    actions.length ? el("div", { class: "page-header-actions" }, actions) : null
  );
}

export function createStatCard({ label, value, hint = "", tone = "default" }) {
  return el(
    "div",
    { class: `stat-card stat-card-${tone}` },
    el("p", { class: "stat-label" }, label),
    el("p", { class: "stat-value" }, value),
    hint ? el("p", { class: "stat-hint" }, hint) : null
  );
}

export function createEmptyState({ icon = "database", title, description, actionBtn = null }) {
  return el(
    "div",
    { class: "empty-state-box" },
    el("div", { class: "empty-state-icon" }, createIcon(icon, 22)),
    el("h3", { class: "empty-state-title" }, title),
    el("p", { class: "empty-state-desc" }, description),
    actionBtn
  );
}

/**
 * Renders a sortable, searchable, paginated semantic data table.
 */
export function createDataTable({
  id,
  caption,
  columns,
  rows,
  initialSortKey = null,
  initialSortDir = "ascending",
  pageSize = 15,
  emptyTitle = "No records found",
  emptyDescription = "Add a new record or adjust your search filters.",
  emptyAction = null
}) {
  const wrapper = el("div", { class: "data-table-container" });
  let sortKey = initialSortKey;
  let sortDir = initialSortDir;
  let page = 1;

  const statusRegion = el("div", { class: "visually-hidden", role: "status", "aria-live": "polite" });

  function getSortedRows() {
    if (!sortKey) return rows;
    const col = columns.find((c) => c.key === sortKey);
    if (!col) return rows;
    const factor = sortDir === "ascending" ? 1 : -1;
    return [...rows].sort((a, b) => {
      const av = col.sortValue ? col.sortValue(a) : a[col.key];
      const bv = col.sortValue ? col.sortValue(b) : b[col.key];
      if (col.type === "number") {
        return factor * ((Number(av) || 0) - (Number(bv) || 0));
      }
      return factor * collator.compare(String(av ?? ""), String(bv ?? ""));
    });
  }

  function render() {
    wrapper.replaceChildren();
    const sorted = getSortedRows();
    if (sorted.length === 0) {
      wrapper.append(
        createEmptyState({
          title: emptyTitle,
          description: emptyDescription,
          actionBtn: emptyAction
        })
      );
      return;
    }

    const totalPages = Math.max(1, Math.ceil(sorted.length / pageSize));
    if (page > totalPages) page = totalPages;
    const startIdx = (page - 1) * pageSize;
    const pageRows = sorted.slice(startIdx, startIdx + pageSize);

    const captionId = `${id}-caption`;
    const table = el(
      "table",
      { id, class: "data-table" },
      el("caption", { id: captionId, class: "visually-hidden" }, caption),
      el(
        "thead",
        {},
        el(
          "tr",
          {},
          columns.map((col) => {
            const thAttrs = {
              scope: "col",
              class: col.align === "right" ? "col-num" : ""
            };
            if (col.sortable !== false && col.key) {
              if (sortKey === col.key) {
                thAttrs["aria-sort"] = sortDir;
              }
              return el(
                "th",
                thAttrs,
                el(
                  "button",
                  {
                    type: "button",
                    class: "table-sort-btn",
                    "aria-description": "Sortable",
                    onClick: () => {
                      if (sortKey === col.key) {
                        sortDir = sortDir === "ascending" ? "descending" : "ascending";
                      } else {
                        sortKey = col.key;
                        sortDir = "ascending";
                      }
                      statusRegion.textContent = `Sorted by ${col.label}, ${sortDir}, ${sorted.length} rows`;
                      render();
                    }
                  },
                  el("span", {}, col.label),
                  createIcon("arrow-up-down", 13)
                )
              );
            }
            return el("th", thAttrs, col.label);
          })
        )
      ),
      el(
        "tbody",
        {},
        pageRows.map((row) =>
          el(
            "tr",
            {},
            columns.map((col) => {
              const content = col.render ? col.render(row) : (row[col.key] ?? "—");
              return el(
                "td",
                { class: col.align === "right" ? "col-num" : "" },
                content
              );
            })
          )
        )
      )
    );

    const region = el(
      "div",
      {
        class: "table-wrap",
        role: "region",
        "aria-labelledby": captionId,
        tabindex: "0"
      },
      table
    );

    wrapper.append(statusRegion, region);

    if (totalPages > 1) {
      const pagination = el(
        "div",
        { class: "table-pagination" },
        el(
          "span",
          { class: "pagination-summary" },
          `Showing ${startIdx + 1}–${Math.min(startIdx + pageSize, sorted.length)} of ${sorted.length}`
        ),
        el(
          "div",
          { class: "pagination-controls" },
          el(
            "button",
            {
              type: "button",
              class: "btn btn-secondary btn-sm",
              disabled: page <= 1,
              onClick: () => {
                page -= 1;
                render();
              }
            },
            createIcon("chevron-left", 15),
            "Previous"
          ),
          el("span", { class: "pagination-page" }, `Page ${page} of ${totalPages}`),
          el(
            "button",
            {
              type: "button",
              class: "btn btn-secondary btn-sm",
              disabled: page >= totalPages,
              onClick: () => {
                page += 1;
                render();
              }
            },
            "Next",
            createIcon("chevron-right", 15)
          )
        )
      );
      wrapper.append(pagination);
    }
  }

  render();
  return wrapper;
}

export function createFormSection(title, descriptionOrChild = null, ...children) {
  const hasDesc = typeof descriptionOrChild === "string" && descriptionOrChild.length > 0;
  const content = hasDesc ? children : [descriptionOrChild, ...children];
  return el(
    "fieldset",
    { class: "form-section" },
    el("legend", { class: "form-section-title" }, title),
    hasDesc ? el("p", { class: "form-section-desc" }, descriptionOrChild) : null,
    ...content
  );
}

function snapshotFormState(form) {
  const entries = [];
  for (const field of form.querySelectorAll("input, select, textarea")) {
    if (field.type === "hidden" || field.type === "button" || field.type === "submit") continue;
    const key = field.id || field.name || String(entries.length);
    const val = field.type === "checkbox" || field.type === "radio" ? String(field.checked) : String(field.value ?? "");
    entries.push(`${key}=${val}`);
  }
  return entries.join("\u0001");
}

/**
 * Dynamic native <dialog> modal builder for create/edit forms.
 * Supports 3 width tiers (sm, md, lg/wide), keyboard Enter-to-advance/submit,
 * initial field focus, and unsaved-changes Esc/close protection.
 */
export function openModalDialog({ title, subtitle = "", size = "", wide = false, confirmUnsaved = true, buildBody }) {
  const resolvedSize = size || (wide ? "lg" : "md");
  const sizeClass =
    resolvedSize === "lg"
      ? "modal-dialog-wide"
      : resolvedSize === "md"
        ? "modal-dialog-md"
        : "";

  const dialog = el("dialog", {
    class: `modal-dialog ${sizeClass}`.trim(),
    closedby: "any",
    "aria-labelledby": "dynamic-modal-title"
  });

  const banner = el("div", { class: "alert-banner", role: "status", "aria-live": "polite", hidden: true });
  let forceClose = false;
  let initialSnapshot = null;
  let trackedForm = null;
  let discardBar = null;
  let keepEditingBtn = null;

  const isFormDirty = () => {
    if (!confirmUnsaved || !trackedForm || initialSnapshot === null) return false;
    return snapshotFormState(trackedForm) !== initialSnapshot;
  };

  const showDiscardPrompt = () => {
    if (!discardBar) return;
    discardBar.hidden = false;
    keepEditingBtn?.focus();
  };

  const closeDialog = (val = "cancel") => {
    if (!dialog.open) return;
    const isCancelIntent = val === "cancel" || val === "dismiss";
    if (isCancelIntent && !forceClose && isFormDirty()) {
      showDiscardPrompt();
      return;
    }
    forceClose = true;
    dialog.close(val);
  };

  dialog.addEventListener("cancel", (e) => {
    if (!forceClose && isFormDirty()) {
      e.preventDefault();
      showDiscardPrompt();
    }
  });

  dialog.addEventListener("close", () => {
    dialog.returnValue = "";
    dialog.remove();
  });

  const header = el(
    "div",
    { class: "modal-header" },
    el(
      "div",
      {},
      el("h1", { id: "dynamic-modal-title", class: "modal-title" }, title),
      subtitle ? el("p", { class: "modal-subtitle" }, subtitle) : null
    ),
    el(
      "button",
      {
        type: "button",
        class: "btn-icon-only",
        "aria-label": "Close dialog",
        onClick: () => closeDialog("cancel")
      },
      createIcon("x", 16)
    )
  );

  const showError = (msg) => {
    banner.dataset.tone = "error";
    banner.replaceChildren(createIcon("alert-circle", 17), el("span", {}, msg));
    banner.hidden = false;
  };

  const clearError = () => {
    banner.hidden = true;
    banner.replaceChildren();
  };

  const body = buildBody({ closeDialog, showError, clearError, bindFormValidation });
  trackedForm = body?.tagName === "FORM" ? body : body?.querySelector?.("form") || null;

  if (trackedForm) {
    bindFormKeyboardNavigation(trackedForm);
    if (confirmUnsaved) {
      keepEditingBtn = el(
        "button",
        {
          type: "button",
          class: "btn btn-secondary btn-sm",
          onClick: () => {
            if (discardBar) discardBar.hidden = true;
          }
        },
        "Keep Editing"
      );
      const discardBtn = el(
        "button",
        {
          type: "button",
          class: "btn btn-danger-solid btn-sm",
          onClick: () => {
            forceClose = true;
            dialog.close("cancel");
          }
        },
        "Discard Changes"
      );
      discardBar = el(
        "div",
        { class: "modal-discard-bar", role: "alert", hidden: true },
        el("span", {}, "You have unsaved changes. Discard and close?"),
        el("div", { class: "modal-discard-actions" }, keepEditingBtn, discardBtn)
      );
      const actionsRow = trackedForm.querySelector(".modal-actions");
      if (actionsRow) {
        trackedForm.insertBefore(discardBar, actionsRow);
      } else {
        trackedForm.append(discardBar);
      }

      const syncDirtyAttr = () => {
        const dirty = isFormDirty();
        dialog.setAttribute("closedby", dirty ? "closerequest" : "any");
        if (!dirty && discardBar) discardBar.hidden = true;
      };
      trackedForm.addEventListener("input", syncDirtyAttr);
      trackedForm.addEventListener("change", syncDirtyAttr);
    }
  }

  dialog.append(header, banner, body);
  document.body.append(dialog);
  if (trackedForm && confirmUnsaved) {
    initialSnapshot = snapshotFormState(trackedForm);
  }
  dialog.showModal();

  if (!dialog.querySelector("[autofocus]")) {
    const firstField = (trackedForm || body)?.querySelector(
      'input:not([type="hidden"]):not([disabled]):not([readonly]), select:not([disabled]), textarea:not([disabled]):not([readonly])'
    );
    if (firstField) {
      firstField.focus();
    }
  }

  return dialog;
}

export function openConfirmDialog({ title, message, confirmLabel = "Confirm", tone = "danger", onConfirm }) {
  return new Promise((resolve) => {
    openModalDialog({
      title,
      size: "sm",
      confirmUnsaved: false,
      buildBody: ({ closeDialog, showError }) => {
        const confirmBtn = el(
          "button",
          {
            type: "button",
            class: `btn ${tone === "danger" ? "btn-danger-solid" : "btn-primary"}`,
            onClick: async () => {
              confirmBtn.disabled = true;
              try {
                if (typeof onConfirm === "function") {
                  await onConfirm();
                }
                closeDialog("confirm");
                resolve(true);
              } catch (err) {
                confirmBtn.disabled = false;
                showError(err?.message || "Action failed.");
              }
            }
          },
          confirmLabel
        );

        return el(
          "div",
          { class: "confirm-body" },
          el("p", { class: "confirm-message" }, message),
          el(
            "div",
            { class: "modal-actions" },
            el(
              "button",
              {
                type: "button",
                class: "btn btn-secondary",
                autofocus: true,
                onClick: () => {
                  closeDialog("cancel");
                  resolve(false);
                }
              },
              "Cancel"
            ),
            confirmBtn
          )
        );
      }
    });
  });
}

/**
 * Ensures the AES-256-GCM Encryption Vault is configured and unlocked before
 * encrypting or revealing sensitive customer/bank identifiers.
 */
export async function ensureVaultUnlocked() {
  const uid = auth.currentUser?.uid;
  if (!uid) throw new Error("Sign in required.");

  await loadVaultConfig(uid);
  const status = getVaultStatus();
  if (status.unlocked) {
    await warmVaultCacheForState(getPortfolioState()).catch(() => {});
    return true;
  }

  return new Promise((resolve) => {
    const isSetup = !status.configured;
    openModalDialog({
      title: isSetup ? "Initialize Encryption Vault" : "Unlock Encryption Vault",
      size: "sm",
      confirmUnsaved: false,
      subtitle: isSetup
        ? "Create a dedicated passphrase to encrypt Aadhaar, PAN, and Bank Account numbers with AES-256-GCM. This passphrase is never stored."
        : "Enter your Encryption Vault passphrase to access or save sensitive identifiers.",
      buildBody: ({ closeDialog, showError, clearError, bindFormValidation: bind }) => {
        const passId = "vault-passphrase-input";
        const passErrId = "vault-passphrase-error";
        const confirmId = "vault-passphrase-confirm";
        const confirmErrId = "vault-passphrase-confirm-error";

        const passInput = el("input", {
          type: "password",
          id: passId,
          name: "passphrase",
          minlength: "8",
          required: true,
          autofocus: true,
          autocomplete: "off",
          placeholder: "At least 8 characters",
          "data-error": passErrId
        });

        const confirmInput = isSetup
          ? el("input", {
              type: "password",
              id: confirmId,
              name: "confirmPassphrase",
              minlength: "8",
              required: true,
              autocomplete: "off",
              placeholder: "Re-enter passphrase",
              "data-error": confirmErrId
            })
          : null;

        const submitBtn = el(
          "button",
          { type: "submit", class: "btn btn-primary" },
          isSetup ? "Create & unlock vault" : "Unlock vault"
        );

        const form = el(
          "form",
          { class: "auth-form", novalidate: true },
          el(
            "div",
            { class: "field" },
            el("label", { for: passId }, "Vault passphrase ", el("span", { class: "req" }, "*")),
            passInput,
            el("span", { id: passErrId, class: "field-error", hidden: true })
          ),
          isSetup
            ? el(
                "div",
                { class: "field" },
                el("label", { for: confirmId }, "Confirm passphrase ", el("span", { class: "req" }, "*")),
                confirmInput,
                el("span", { id: confirmErrId, class: "field-error", hidden: true })
              )
            : null,
          el(
            "div",
            { class: "modal-actions" },
            el(
              "button",
              {
                type: "button",
                class: "btn btn-secondary",
                onClick: () => {
                  closeDialog("cancel");
                  resolve(false);
                }
              },
              "Cancel"
            ),
            submitBtn
          )
        );

        const validate = bind(form);
        form.addEventListener("submit", async (e) => {
          e.preventDefault();
          clearError();
          if (!validate()) return;
          if (isSetup && passInput.value !== confirmInput.value) {
            showError("Passphrases do not match.");
            return;
          }
          submitBtn.disabled = true;
          try {
            if (isSetup) {
              await initializeVault(uid, passInput.value);
              await recordAuditEvent({
                action: "VAULT_INITIALIZED",
                entityType: "vault",
                summary: "Initialized per-user AES-256-GCM Encryption Vault."
              });
            } else {
              await unlockVault(uid, passInput.value);
            }
            closeDialog("unlocked");
            await warmVaultCacheForState(getPortfolioState()).catch(() => {});
            resolve(true);
          } catch (err) {
            submitBtn.disabled = false;
            showError(err?.message || "Failed to unlock vault.");
          }
        });

        return form;
      }
    });
  });
}

export function createField({
  id,
  label,
  type = "text",
  value = "",
  required = false,
  hint = "",
  attrs = {},
  options = []
}) {
  const errId = `${id}-error`;
  let control;

  if (type === "select") {
    control = el(
      "select",
      { id, name: attrs.name || id, required, "data-error": errId, ...attrs },
      options.map((opt) => {
        const optVal = typeof opt === "object" ? opt.value : opt;
        const optLbl = typeof opt === "object" ? opt.label : opt;
        return el("option", { value: optVal, selected: String(optVal) === String(value) }, optLbl);
      })
    );
  } else if (type === "textarea") {
    control = el(
      "textarea",
      { id, name: attrs.name || id, required, rows: "3", "data-error": errId, ...attrs },
      value ?? ""
    );
  } else {
    control = el("input", {
      type,
      id,
      name: attrs.name || id,
      value: value ?? "",
      required,
      "data-error": errId,
      ...attrs
    });
  }

  return el(
    "div",
    { class: "field" },
    el(
      "label",
      { for: id },
      label,
      required ? el("span", { class: "req", "aria-hidden": "true" }, " *") : null
    ),
    hint ? el("span", { class: "field-hint" }, hint) : null,
    control,
    el("span", { id: errId, class: "field-error", hidden: true })
  );
}

/**
 * Renders an encrypted field as full plaintext when the Encryption Vault is unlocked,
 * or shows the locked fallback when the vault is locked.
 */
export function createVaultTextNode(blob, lockedFallback = "—", tag = "code") {
  if (!blob) return el(tag, {}, lockedFallback || "—");
  if (!isVaultUnlocked()) {
    return el(tag, {}, lockedFallback || "Locked");
  }
  const cached = getCachedDecryptedValue(blob);
  if (cached !== null) {
    return el(tag, {}, cached || "—");
  }
  const node = el(tag, {}, "Decrypting…");
  import("/js/services/crypto-vault.js")
    .then(({ decryptSensitiveValue }) => decryptSensitiveValue(blob))
    .then((plain) => {
      node.textContent = plain || "—";
    })
    .catch(() => {
      node.textContent = lockedFallback || "—";
    });
  return node;
}

/**
 * Resolves a bank account label with full unmasked account number when the vault is unlocked.
 */
export function createBankAccountDisplayNode(bankAccountId, fallbackLabel, bankAccounts = []) {
  const bank = bankAccounts.find((b) => b.id === bankAccountId);
  if (!bank) return fallbackLabel || "—";
  if (!isVaultUnlocked() || !bank.accountNumberEnc) {
    return `${bank.bankName} (${bank.accountNumberMasked})`;
  }
  const cached = getCachedDecryptedValue(bank.accountNumberEnc);
  if (cached !== null) {
    return `${bank.bankName} (${cached})`;
  }
  return el(
    "span",
    {},
    `${bank.bankName} (`,
    createVaultTextNode(bank.accountNumberEnc, bank.accountNumberMasked, "span"),
    ")"
  );
}

export function getBankOptionLabel(bank) {
  if (!bank) return "";
  if (isVaultUnlocked() && bank.accountNumberEnc) {
    const cached = getCachedDecryptedValue(bank.accountNumberEnc);
    if (cached !== null) {
      return `${bank.bankName} (${cached})`;
    }
  }
  return `${bank.bankName} (${bank.accountNumberMasked})`;
}
