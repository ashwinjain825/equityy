/**
 * UI helpers, icon hydration, modal dialogs, avatars, and view transitions.
 */

import { createIcon } from "/js/icons.js";
import { isValidHttpsUrl } from "/js/validation.js";
import { ROUTES, isWorkspaceRoute, parseWorkspacePath } from "/js/router.js";

const ROUTE_TITLES = {
  [ROUTES.LOGIN]: "Equitty | Sign in",
  [ROUTES.SIGNUP]: "Equitty | Create account",
  [ROUTES.SETUP_PROFILE]: "Equitty | Complete your profile",
  [ROUTES.DASHBOARD]: "Equitty | Dashboard",
  [ROUTES.CUSTOMERS]: "Equitty | Customers",
  [ROUTES.IPOS]: "Equitty | IPO Management",
  [ROUTES.TRADING_ACCOUNTS]: "Equitty | Trading Accounts",
  [ROUTES.FIXED_DEPOSITS]: "Equitty | Fixed Deposits",
  [ROUTES.MUTUAL_FUNDS]: "Equitty | Mutual Funds",
  [ROUTES.TRANSACTIONS]: "Equitty | Transactions",
  [ROUTES.PASSWORDS]: "Equitty | Passwords",
  [ROUTES.API_KEYS]: "Equitty | API Keys",
  [ROUTES.REPORTS]: "Equitty | Reports",
  [ROUTES.SETTINGS]: "Equitty | Settings",
  [ROUTES.ADMIN]: "Equitty | Admin Users"
};

export function hydrateStaticIcons(root = document) {
  const slots = root.querySelectorAll("[data-icon]");
  for (const slot of slots) {
    const name = slot.dataset.icon;
    const size = slot.closest(".btn-icon-only, .password-toggle, .btn-sm") ? 16 : 18;
    slot.replaceChildren(createIcon(name, size));
  }
}

export function initPasswordToggles(root = document) {
  const buttons = root.querySelectorAll("[data-toggle-password]");
  for (const btn of buttons) {
    btn.addEventListener("click", () => {
      const input = document.getElementById(btn.dataset.togglePassword);
      if (!input) return;

      const isCurrentlyHidden = input.type === "password";
      input.type = isCurrentlyHidden ? "text" : "password";
      btn.setAttribute("aria-pressed", String(isCurrentlyHidden));
      btn.setAttribute("aria-label", isCurrentlyHidden ? "Hide password" : "Show password");
      const iconSlot = btn.querySelector("[data-icon]");
      if (iconSlot) {
        iconSlot.replaceChildren(createIcon(isCurrentlyHidden ? "eye-off" : "eye", 16));
      }
    });
  }
}

export function bindFormKeyboardNavigation(form) {
  if (!form || form.dataset.kbdBound === "1") return;
  form.dataset.kbdBound = "1";

  const isEditableField = (el) => {
    if (!el || el.disabled || el.readOnly) return false;
    if (el.tagName === "INPUT") {
      const t = (el.type || "text").toLowerCase();
      if (["hidden", "submit", "button", "reset", "file"].includes(t)) return false;
    } else if (el.tagName !== "SELECT" && el.tagName !== "TEXTAREA") {
      return false;
    }
    return el.offsetParent !== null && !el.closest("[hidden]");
  };

  form.addEventListener("keydown", (event) => {
    if (event.isComposing) return;

    if ((event.ctrlKey || event.metaKey) && event.key === "Enter") {
      event.preventDefault();
      if (typeof form.requestSubmit === "function") {
        form.requestSubmit();
      }
      return;
    }

    if (
      event.key === "Enter" &&
      !event.shiftKey &&
      !event.ctrlKey &&
      !event.altKey &&
      !event.metaKey
    ) {
      const target = event.target;
      if (!target || target.tagName !== "INPUT") return;
      const t = (target.type || "text").toLowerCase();
      if (["submit", "button", "reset", "file"].includes(t)) return;

      const editable = Array.from(form.querySelectorAll("input, select, textarea")).filter(isEditableField);
      const idx = editable.indexOf(target);
      if (idx !== -1 && idx < editable.length - 1) {
        event.preventDefault();
        editable[idx + 1].focus();
      } else if (idx === editable.length - 1) {
        event.preventDefault();
        if (typeof form.requestSubmit === "function") {
          form.requestSubmit();
        }
      }
    }
  });
}

export function initDialogs(root = document) {
  const closeButtons = root.querySelectorAll("[data-close-dialog]");
  for (const btn of closeButtons) {
    btn.addEventListener("click", () => {
      const dialog = document.getElementById(btn.dataset.closeDialog);
      if (dialog?.open) {
        dialog.close("cancel");
      }
    });
  }

  // Reset returnValue on close so stale values never persist
  for (const dialog of root.querySelectorAll("dialog.modal-dialog")) {
    dialog.addEventListener("close", () => {
      dialog.returnValue = "";
    });
  }

  // Light-dismiss fallback for browsers without <dialog closedby="any">
  if (!("closedBy" in HTMLDialogElement.prototype)) {
    const outside = (event, dialog) => {
      const rect = dialog.getBoundingClientRect();
      return (
        event.clientX < rect.left ||
        event.clientX > rect.right ||
        event.clientY < rect.top ||
        event.clientY > rect.bottom
      );
    };

    for (const dialog of root.querySelectorAll('dialog[closedby="any"]')) {
      let pressedOutside = false;
      dialog.addEventListener("pointerdown", (e) => {
        pressedOutside = dialog.getAttribute("closedby") === "any" && outside(e, dialog);
      });
      dialog.addEventListener("pointerup", (e) => {
        if (
          pressedOutside &&
          dialog.getAttribute("closedby") === "any" &&
          outside(e, dialog)
        ) {
          dialog.close("dismiss");
        }
      });
    }
  }
}

export function showBanner(el, tone, message) {
  if (!el) return;
  const iconName =
    tone === "success" ? "check-circle" : tone === "info" ? "shield-check" : "alert-circle";
  el.dataset.tone = tone;
  el.replaceChildren(createIcon(iconName, 17), createTextSpan(message));
  el.hidden = false;
}

export function clearBanner(el) {
  if (!el) return;
  el.hidden = true;
  el.removeAttribute("data-tone");
  el.replaceChildren();
}

function createTextSpan(text) {
  const span = document.createElement("span");
  span.textContent = text;
  return span;
}

const savedButtonNodes = new WeakMap();

export function setButtonLoading(button, isLoading, loadingText = "Please wait…") {
  if (!button) return;
  if (isLoading) {
    if (!savedButtonNodes.has(button)) {
      savedButtonNodes.set(
        button,
        Array.from(button.childNodes).map((n) => n.cloneNode(true))
      );
    }
    button.disabled = true;
    button.setAttribute("aria-busy", "true");
    const spinner = document.createElement("span");
    spinner.className = "btn-spinner";
    spinner.setAttribute("aria-hidden", "true");
    button.replaceChildren(spinner, createTextSpan(loadingText));
  } else {
    button.disabled = false;
    button.removeAttribute("aria-busy");
    const original = savedButtonNodes.get(button);
    if (original) {
      button.replaceChildren(...original.map((n) => n.cloneNode(true)));
    }
  }
}

export function getInitials(nameOrEmail) {
  const raw = String(nameOrEmail || "").trim();
  if (!raw) return "EQ";
  const parts = raw.split(/\s+/).filter(Boolean);
  if (parts.length >= 2) {
    return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase();
  }
  return raw.slice(0, 2).toUpperCase();
}

export function renderAvatar(container, photoURL, labelText) {
  if (!container) return;
  const initials = getInitials(labelText);
  const url = String(photoURL || "").trim();

  if (url && isValidHttpsUrl(url)) {
    const img = document.createElement("img");
    img.src = url;
    img.alt = labelText ? `${labelText} profile picture` : "Profile picture";
    img.referrerPolicy = "no-referrer";
    img.addEventListener("error", () => {
      container.replaceChildren(document.createTextNode(initials));
    });
    container.replaceChildren(img);
    return;
  }

  container.replaceChildren(document.createTextNode(initials));
}

export function showActiveRouteView(route) {
  const loadingView = document.getElementById("loading-view");
  const authShell = document.getElementById("auth-shell");
  const dashboardView = document.getElementById("dashboard-view");

  const loginView = document.getElementById("login-view");
  const signupView = document.getElementById("signup-view");
  const setupView = document.getElementById("setup-view");

  const railAuthCopy = document.getElementById("rail-auth-copy");
  const railSetupCopy = document.getElementById("rail-setup-copy");

  const { route: baseRoute } = parseWorkspacePath(route);
  loadingView.hidden = true;
  document.title = ROUTE_TITLES[baseRoute] || "Equitty";

  if (isWorkspaceRoute(route)) {
    authShell.hidden = true;
    loginView.hidden = true;
    signupView.hidden = true;
    setupView.hidden = true;
    dashboardView.hidden = false;

    for (const link of document.querySelectorAll(".sidebar-nav-link")) {
      const targetHref = link.getAttribute("href");
      if (targetHref === baseRoute) {
        link.setAttribute("aria-current", "page");
      } else {
        link.removeAttribute("aria-current");
      }
    }
    return;
  }

  dashboardView.hidden = true;
  authShell.hidden = false;

  loginView.hidden = route !== ROUTES.LOGIN;
  signupView.hidden = route !== ROUTES.SIGNUP;
  setupView.hidden = route !== ROUTES.SETUP_PROFILE;

  const isSetup = route === ROUTES.SETUP_PROFILE;
  railAuthCopy.hidden = isSetup;
  railSetupCopy.hidden = !isSetup;
}

export function formatDateTime(dateInput) {
  if (!dateInput) return "—";
  const date = new Date(dateInput);
  if (Number.isNaN(date.getTime())) return "—";
  return new Intl.DateTimeFormat("en-US", {
    dateStyle: "medium",
    timeStyle: "short"
  }).format(date);
}

export function formatCalendarDate(isoDate) {
  if (!isoDate) return "Not provided";
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(isoDate);
  if (!match) return isoDate;
  const date = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])));
  return new Intl.DateTimeFormat("en-US", {
    dateStyle: "medium",
    timeZone: "UTC"
  }).format(date);
}
