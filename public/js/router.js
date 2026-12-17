/**
 * Client-side route resolver with strict auth & profile-completion guards.
 * Backend Firestore security rules independently enforce all data access control.
 */

export const ROUTES = {
  LOGIN: "/login",
  SIGNUP: "/signup",
  SETUP_PROFILE: "/setup-profile",
  DASHBOARD: "/dashboard",
  CUSTOMERS: "/customers",
  IPOS: "/ipos",
  TRADING_ACCOUNTS: "/trading-accounts",
  FIXED_DEPOSITS: "/fixed-deposits",
  MUTUAL_FUNDS: "/mutual-funds",
  TRANSACTIONS: "/transactions",
  PASSWORDS: "/passwords",
  API_KEYS: "/api-keys",
  REPORTS: "/reports",
  SETTINGS: "/settings",
  ADMIN: "/admin"
};

const PUBLIC_PATHS = new Set([ROUTES.LOGIN, ROUTES.SIGNUP]);
const WORKSPACE_PATHS = new Set([
  ROUTES.DASHBOARD,
  ROUTES.CUSTOMERS,
  ROUTES.IPOS,
  ROUTES.TRADING_ACCOUNTS,
  ROUTES.FIXED_DEPOSITS,
  ROUTES.MUTUAL_FUNDS,
  ROUTES.TRANSACTIONS,
  ROUTES.PASSWORDS,
  ROUTES.API_KEYS,
  ROUTES.REPORTS,
  ROUTES.SETTINGS,
  ROUTES.ADMIN
]);

export function normalizePath(pathname) {
  const clean = String(pathname || "/").replace(/\/+$/, "") || "/";
  if (clean === "/") return ROUTES.LOGIN;
  if (clean.startsWith(`${ROUTES.CUSTOMERS}/`)) {
    const id = clean.slice(ROUTES.CUSTOMERS.length + 1);
    if (id && !id.includes("/")) {
      return clean;
    }
  }
  if (PUBLIC_PATHS.has(clean) || clean === ROUTES.SETUP_PROFILE || WORKSPACE_PATHS.has(clean)) {
    return clean;
  }
  return ROUTES.LOGIN;
}

export function parseWorkspacePath(pathname) {
  const clean = normalizePath(pathname);
  if (clean.startsWith(`${ROUTES.CUSTOMERS}/`)) {
    return {
      route: ROUTES.CUSTOMERS,
      customerId: decodeURIComponent(clean.slice(ROUTES.CUSTOMERS.length + 1))
    };
  }
  return { route: clean, customerId: null };
}

export function isWorkspaceRoute(pathname) {
  const { route } = parseWorkspacePath(pathname);
  return WORKSPACE_PATHS.has(route);
}

export function resolveGuardedRoute(requestedPath, { ready, user, profile }) {
  if (!ready) {
    return null;
  }

  const normalized = normalizePath(requestedPath);

  if (!user) {
    return normalized === ROUTES.SIGNUP ? ROUTES.SIGNUP : ROUTES.LOGIN;
  }

  const isProfileComplete = Boolean(profile && profile.profileCompleted === true);
  if (!isProfileComplete) {
    return ROUTES.SETUP_PROFILE;
  }

  if (
    normalized === ROUTES.LOGIN ||
    normalized === ROUTES.SIGNUP ||
    normalized === ROUTES.SETUP_PROFILE
  ) {
    return ROUTES.DASHBOARD;
  }

  if (isWorkspaceRoute(normalized)) {
    return normalized;
  }

  return ROUTES.DASHBOARD;
}

export function updateBrowserUrl(targetPath, { replace = false } = {}) {
  const search = window.location.search || "";
  const nextUrl = `${targetPath}${search}`;
  if (`${window.location.pathname}${search}` === nextUrl) return;
  const method = replace ? "replaceState" : "pushState";
  window.history[method]({ path: targetPath }, "", nextUrl);
}
