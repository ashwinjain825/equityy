/**
 * Admin Users Directory View (restricted to verified admin email).
 * Displays non-private administrative account metadata from userDirectory
 * without exposing other users' private PII or customer/financial records.
 */

import { isAdminUser } from "/js/auth-service.js";
import { createIcon } from "/js/icons.js";
import {
  createDataTable,
  createPageHeader,
  createStatCard,
  el,
  formatShortDate,
  statusBadge
} from "/js/views/components.js";

export function renderAdminView(container, state, user) {
  if (!isAdminUser(user)) {
    container.replaceChildren(
      createPageHeader({
        eyebrow: "Access Restricted",
        title: "Unauthorized",
        subtitle: "Administrator access is restricted to the designated verified admin account."
      })
    );
    return;
  }

  let searchTerm = container.dataset.adminSearch || "";
  const directory = state.adminDirectory || [];

  const verifiedCount = directory.filter((u) => u.emailVerified).length;
  const completedCount = directory.filter((u) => u.profileCompleted).length;
  const googleCount = directory.filter((u) => u.authProvider === "google.com").length;

  const q = searchTerm.trim().toLowerCase();
  const filtered = directory.filter((u) => {
    if (!q) return true;
    return (
      String(u.displayName || "").toLowerCase().includes(q) ||
      String(u.accountId || "").toLowerCase().includes(q) ||
      String(u.maskedEmail || "").toLowerCase().includes(q) ||
      String(u.authProvider || "").toLowerCase().includes(q)
    );
  });

  container.replaceChildren(
    createPageHeader({
      eyebrow: "Platform Administration",
      title: "Admin User Directory",
      subtitle: "Basic account metadata for registered Equitty users. Private profiles, customer databases, and financial records remain strictly isolated per user."
    }),
    el(
      "div",
      { class: "alert-banner", "data-tone": "info" },
      createIcon("shield-check", 17),
      el(
        "span",
        {},
        "Privacy boundary enforced: Admin access reads only non-private userDirectory summaries (masked email, ID, provider, verification, and activity timestamps)."
      )
    ),
    el(
      "div",
      { class: "stats-grid-4" },
      createStatCard({ label: "Directory Users", value: String(directory.length), hint: "Synced application users" }),
      createStatCard({ label: "Email Verified", value: String(verifiedCount), tone: "success", hint: "Verified identities" }),
      createStatCard({ label: "Profiles Completed", value: String(completedCount), hint: "Onboarded accounts" }),
      createStatCard({ label: "Google Sign-Ins", value: String(googleCount), hint: `${directory.length - googleCount} email/password` })
    ),
    el(
      "div",
      { class: "dash-card" },
      el(
        "div",
        { class: "toolbar-row" },
        el(
          "search",
          { class: "search-box" },
          createIcon("search", 16),
          el("input", {
            type: "search",
            placeholder: "Search by display name, EQ ID, or masked email…",
            value: searchTerm,
            onInput: (e) => {
              container.dataset.adminSearch = e.target.value;
              renderAdminView(container, state, user);
            }
          })
        )
      ),
      createDataTable({
        id: "admin-users-table",
        caption: "Registered Equitty application users directory",
        rows: filtered,
        initialSortKey: "createdAt",
        initialSortDir: "descending",
        emptyTitle: "No directory entries yet",
        emptyDescription: "Users appear here automatically when they sign in or complete profile setup.",
        columns: [
          { key: "accountId", label: "User ID", render: (r) => el("code", {}, r.accountId) },
          { key: "displayName", label: "Display Name" },
          { key: "maskedEmail", label: "Masked Email", render: (r) => el("code", {}, r.maskedEmail) },
          {
            key: "authProvider",
            label: "Provider",
            render: (r) => (r.authProvider === "google.com" ? "Google" : "Email")
          },
          {
            key: "emailVerified",
            label: "Verified",
            render: (r) => statusBadge(r.emailVerified ? "Verified" : "Unverified", r.emailVerified ? "success" : "warning")
          },
          {
            key: "profileCompleted",
            label: "Profile",
            render: (r) => statusBadge(r.profileCompleted ? "Active" : "Pending", r.profileCompleted ? "success" : "info")
          },
          {
            key: "role",
            label: "Role",
            render: (r) => statusBadge(r.role === "admin" ? "Admin" : "Member", r.role === "admin" ? "info" : "neutral")
          },
          { key: "timezone", label: "Timezone" },
          { key: "createdAt", label: "Registered", render: (r) => formatShortDate(r.createdAt) },
          { key: "lastActiveAt", label: "Last Active", render: (r) => formatShortDate(r.lastActiveAt) }
        ]
      })
    )
  );
}
