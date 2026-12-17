/**
 * API Keys Management View.
 * Allows each user to generate up to 10 `eqt_live_...` API keys, view masked prefixes,
 * creation/last-used timestamps and status, rename keys, copy the one-time secret once,
 * and permanently revoke keys. Only SHA-256 hashes are persisted in Firestore.
 */

import { createIcon } from "/js/icons.js";
import {
  MAX_ACTIVE_API_KEYS,
  createUserApiKey,
  maskApiKeyPrefix,
  renameUserApiKey,
  revokeUserApiKey
} from "/js/services/api-keys-service.js";
import { runBackgroundTask } from "/js/services/background-tasks.js";
import { formatDateTime } from "/js/ui.js";
import {
  createDataTable,
  createEmptyState,
  createField,
  createFormSection,
  createPageHeader,
  createStatCard,
  el,
  formatShortDate,
  openConfirmDialog,
  openModalDialog,
  statusBadge
} from "/js/views/components.js";

function openOneTimeSecretModal(created) {
  openModalDialog({
    title: "API Key Created",
    subtitle: `Save the secret for "${created.name}" now. It cannot be displayed again after you close this dialog.`,
    size: "md",
    confirmUnsaved: false,
    buildBody: ({ closeDialog }) => {
      let copied = false;
      const secretBox = el("input", {
        type: "text",
        class: "input-mono",
        readonly: true,
        value: created.secret,
        "aria-label": "Generated API key secret"
      });
      secretBox.addEventListener("focus", () => secretBox.select());

      const copyBtnLabel = el("span", {}, "Copy Secret Key");
      const copyBtn = el(
        "button",
        {
          type: "button",
          class: "btn btn-primary",
          onClick: async () => {
            try {
              await navigator.clipboard.writeText(created.secret);
              copied = true;
              copyBtnLabel.textContent = "Copied to Clipboard";
              setTimeout(() => {
                if (copyBtnLabel.isConnected) copyBtnLabel.textContent = "Copy Secret Key";
              }, 2400);
            } catch {
              secretBox.select();
              document.execCommand("copy");
              copied = true;
              copyBtnLabel.textContent = "Copied";
            }
          }
        },
        createIcon("copy", 15),
        copyBtnLabel
      );

      const snippet = el(
        "pre",
        { class: "code-snippet-box" },
        el(
          "code",
          {},
          `curl -X GET "${window.location.origin}/api/v1/summary" \\\n  -H "Authorization: Bearer ${created.secret}"`
        )
      );

      return el(
        "div",
        { class: "auth-form" },
        el(
          "div",
          { class: "alert-banner", "data-tone": "warning" },
          createIcon("alert-circle", 17),
          el(
            "span",
            {},
            "Equitty stores only the SHA-256 hash of this key. If you lose it, revoke this key and generate a new one."
          )
        ),
        createFormSection(
          "One-Time Secret Key",
          el("div", { class: "secret-reveal-row" }, secretBox, copyBtn),
          el(
            "p",
            { class: "field-hint" },
            `Key identifier: ${created.keyPrefix}••• · Send strictly via the Authorization: Bearer header (never in URLs).`
          )
        ),
        createFormSection("Quick Usage Example", snippet),
        el(
          "div",
          { class: "modal-actions" },
          el(
            "button",
            {
              type: "button",
              class: "btn btn-secondary",
              onClick: () => closeDialog(copied ? "copied" : "done")
            },
            "Done, I Saved This Key"
          )
        )
      );
    }
  });
}

function openCreateApiKeyModal(activeCount) {
  if (activeCount >= MAX_ACTIVE_API_KEYS) return;

  openModalDialog({
    title: "Generate New API Key",
    subtitle: `You are currently using ${activeCount} of ${MAX_ACTIVE_API_KEYS} active API keys.`,
    size: "sm",
    buildBody: ({ closeDialog, showError, clearError, bindFormValidation }) => {
      const nameF = createField({
        id: "apikey-name",
        label: "Key Name",
        required: true,
        hint: "Choose a descriptive label such as 'Portfolio Excel Sync' or 'Home Dashboard Script'.",
        attrs: {
          minlength: "2",
          maxlength: "60",
          placeholder: "e.g. Personal Analytics Script",
          autocomplete: "off"
        }
      });

      const submitBtn = el("button", { type: "submit", class: "btn btn-primary" }, "Generate API Key");
      const form = el(
        "form",
        { class: "auth-form", novalidate: true },
        createFormSection(
          "Key Details",
          nameF,
          el(
            "p",
            { class: "field-hint" },
            "Prefix format: eqt_live_... · Read-only GET scope · Rate limit: 120 requests/min"
          )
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
      form.addEventListener("submit", async (e) => {
        e.preventDefault();
        clearError();
        if (!validate()) return;

        const nameVal = nameF.querySelector("input").value;
        submitBtn.disabled = true;
        submitBtn.textContent = "Generating Key…";

        try {
          const created = await createUserApiKey(nameVal);
          closeDialog("submitted");
          openOneTimeSecretModal(created);
        } catch (err) {
          submitBtn.disabled = false;
          submitBtn.textContent = "Generate API Key";
          showError(err?.message || "Failed to generate API key.");
        }
      });

      return form;
    }
  });
}

function openRenameApiKeyModal(apiKey) {
  openModalDialog({
    title: `Rename API Key · ${apiKey.keyPrefix}•••`,
    size: "sm",
    buildBody: ({ closeDialog, clearError, bindFormValidation }) => {
      const nameF = createField({
        id: "apikey-rename-input",
        label: "New Key Name",
        value: apiKey.name || "",
        required: true,
        attrs: { minlength: "2", maxlength: "60", autocomplete: "off" }
      });

      const submitBtn = el("button", { type: "submit", class: "btn btn-primary" }, "Save Name");
      const form = el(
        "form",
        { class: "auth-form", novalidate: true },
        createFormSection("Key Identification", nameF),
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

        const nextName = nameF.querySelector("input").value.trim();
        closeDialog("submitted");
        runBackgroundTask({
          title: `Renaming API key "${apiKey.name}"…`,
          successMessage: `API key renamed to "${nextName}".`,
          errorMessage: "Failed to rename API key",
          dedupeKey: `rename:apikey:${apiKey.id}`,
          lockKey: `apikey:${apiKey.id}`,
          retryable: true,
          task: () => renameUserApiKey(apiKey.id, nextName)
        });
      });

      return form;
    }
  });
}

export function renderApiKeysView(container, state) {
  const keys = state.apiKeys || [];
  const activeKeys = keys.filter((k) => k.status === "active");
  const revokedKeys = keys.filter((k) => k.status === "revoked");
  const activeCount = activeKeys.length;
  const totalRequests = keys.reduce((sum, k) => sum + Number(k.requestCount || 0), 0);
  const limitReached = activeCount >= MAX_ACTIVE_API_KEYS;

  container.replaceChildren(
    createPageHeader({
      eyebrow: "Developer Access",
      title: "API Keys",
      subtitle:
        "Manage personal read-only Bearer API keys (`eqt_live_...`) for accessing your isolated Equitty portfolio data from scripts and external tools.",
      actions: [
        el(
          "a",
          {
            href: "/api-doc",
            target: "_blank",
            rel: "noopener",
            class: "btn btn-secondary"
          },
          createIcon("book-open", 15),
          "API Documentation"
        ),
        el(
          "button",
          {
            type: "button",
            class: "btn btn-primary",
            disabled: limitReached,
            title: limitReached ? "Maximum of 10 active API keys reached" : "Generate a new API key",
            onClick: () => openCreateApiKeyModal(activeCount)
          },
          createIcon("plus", 16),
          limitReached ? `Limit Reached (${activeCount} / ${MAX_ACTIVE_API_KEYS})` : "Generate API Key"
        )
      ]
    }),
    el(
      "div",
      { class: "alert-banner", "data-tone": "info" },
      createIcon("shield-check", 17),
      el(
        "span",
        {},
        "Security & Spark-Plan Architecture: Keys are SHA-256 hashed in your browser before Firestore storage—plaintext secrets are never saved. Firebase's Spark free plan provides static Hosting, Firestore, and Auth REST APIs; custom `eqt_live_` `/api/v1/*` routing runs via the included gateway (`api/`) if deployed to Blaze Cloud Functions or a self-hosted runtime. See `/api-doc` for both integration paths."
      )
    ),
    el(
      "div",
      { class: "stats-grid-4" },
      createStatCard({
        label: "Active API Keys",
        value: `${activeCount} / ${MAX_ACTIVE_API_KEYS}`,
        tone: limitReached ? "warning" : "success",
        hint: limitReached ? "Revoke a key to generate another" : `${MAX_ACTIVE_API_KEYS - activeCount} slot(s) remaining`
      }),
      createStatCard({
        label: "Revoked Keys",
        value: String(revokedKeys.length),
        hint: "Permanently invalidated"
      }),
      createStatCard({
        label: "API Requests Logged",
        value: String(totalRequests),
        hint: "Tracked across all issued keys"
      }),
      createStatCard({
        label: "Secret Storage",
        value: "SHA-256",
        hint: "One-time reveal, never plaintext"
      })
    ),
    keys.length === 0
      ? createEmptyState({
          title: "No API keys generated yet",
          description:
            "Generate your first `eqt_live_` API key to authenticate scripts and external integrations, or open `/api-doc` to inspect all `/api/v1/*` endpoints.",
          actionLabel: "Generate API Key",
          onAction: () => openCreateApiKeyModal(activeCount)
        })
      : el(
          "div",
          { class: "dash-card" },
          createDataTable({
            id: "api-keys-table",
            caption: "Issued personal API keys (maximum 10 active)",
            rows: keys,
            pageSize: 12,
            columns: [
              {
                key: "name",
                label: "Key Name",
                render: (r) => el("strong", {}, r.name || "Untitled Key")
              },
              {
                key: "keyPrefix",
                label: "Key Prefix",
                render: (r) => el("code", { class: "text-mono" }, maskApiKeyPrefix(r.keyPrefix))
              },
              {
                key: "status",
                label: "Status",
                render: (r) =>
                  statusBadge(r.status === "active" ? "Active" : "Revoked", r.status === "active" ? "success" : "danger")
              },
              {
                key: "createdAt",
                label: "Created",
                render: (r) => formatShortDate(r.createdAt)
              },
              {
                key: "lastUsedAt",
                label: "Last Used",
                render: (r) => (r.lastUsedAt ? formatDateTime(r.lastUsedAt) : "Never used")
              },
              {
                key: "requestCount",
                label: "Requests",
                type: "number",
                align: "right",
                render: (r) => String(r.requestCount || 0)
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
                        onClick: () => openRenameApiKeyModal(r)
                      },
                      "Rename"
                    ),
                    r.status === "active"
                      ? el(
                          "button",
                          {
                            type: "button",
                            class: "btn btn-ghost btn-sm text-danger",
                            onClick: () => {
                              openConfirmDialog({
                                title: "Revoke API Key?",
                                message: `Immediately invalidate "${r.name}" (${r.keyPrefix}•••)? Any script or integration using this key will fail authentication and cannot reactivate it.`,
                                confirmLabel: "Revoke Key",
                                tone: "danger",
                                onConfirm: () => {
                                  runBackgroundTask({
                                    title: `Revoking API key "${r.name}"…`,
                                    successMessage: `API key "${r.name}" permanently revoked.`,
                                    errorMessage: `Failed to revoke "${r.name}"`,
                                    dedupeKey: `revoke:apikey:${r.id}`,
                                    lockKey: `apikey:${r.id}`,
                                    task: () => revokeUserApiKey(r.id)
                                  });
                                }
                              });
                            }
                          },
                          "Revoke"
                        )
                      : el("span", { class: "muted-cell" }, `Revoked ${formatShortDate(r.revokedAt)}`)
                  )
              }
            ]
          })
        )
  );
}
