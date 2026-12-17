/**
 * Equitty Application Bootstrap
 * Coordinates multi-user session lifecycle, route guards, profile onboarding,
 * Encryption Vault status, and all 9 portfolio management workspace views.
 */

import {
  consumeVaultEmailActionFromUrl,
  isAdminUser,
  logoutUser,
  requestPasswordReset,
  signInWithEmail,
  signInWithGoogle,
  signUpWithEmail,
  watchSession
} from "/js/auth-service.js";
import { DEV_CONFIG, isLocalhostOrigin } from "/dev-config.js";
import { getAuthErrorMessage, getFirestoreErrorMessage } from "/js/auth-errors.js";
import { createIcon } from "/js/icons.js";
import {
  completeUserProfile,
  detectTimezone,
  generateUniqueAccountId,
  resolveAuthProviderId,
  subscribeUserProfile,
  syncUserDirectoryEntry,
  updateEditableProfile
} from "/js/profile-service.js";
import {
  ROUTES,
  isWorkspaceRoute,
  parseWorkspacePath,
  resolveGuardedRoute,
  updateBrowserUrl
} from "/js/router.js";
import {
  getVaultStatus,
  loadVaultConfig,
  lockVault,
  resetVaultSession,
  subscribeVaultStatus,
  warmVaultCacheForState
} from "/js/services/crypto-vault.js";
import {
  getPortfolioState,
  startPortfolioSubscriptions,
  stopPortfolioSubscriptions,
  subscribePortfolioStore
} from "/js/services/portfolio-store.js";
import {
  bindFormKeyboardNavigation,
  clearBanner,
  hydrateStaticIcons,
  initDialogs,
  initPasswordToggles,
  renderAvatar,
  setButtonLoading,
  showActiveRouteView,
  showBanner
} from "/js/ui.js";
import {
  bindFormValidation,
  calculateAgeFromDob,
  evaluatePasswordRules,
  isValidAccountId,
  isValidEmailStrict,
  isValidHttpsUrl,
  resetFormValidation,
  setFieldCustomValidator,
  setFieldError,
  validateDobBounds
} from "/js/validation.js";
import { ensureVaultUnlocked } from "/js/views/components.js";
import { clearRevealedSecrets, renderCustomersView } from "/js/views/customers-view.js";
import { renderFinancialDashboard } from "/js/views/dashboard-view.js";
import { renderFixedDepositsView, renderMutualFundsView } from "/js/views/investments-view.js";
import { renderIpoView } from "/js/views/ipo-view.js";
import { renderReportsView } from "/js/views/reports-view.js";
import { renderSettingsView } from "/js/views/settings-view.js";
import { renderTradingView } from "/js/views/trading-view.js";
import { renderTransactionsView } from "/js/views/transactions-view.js";
import { renderPasswordsView } from "/js/views/passwords-view.js";
import { renderApiKeysView } from "/js/views/api-keys-view.js";
import { renderAdminView } from "/js/views/admin-view.js";
import { initBackgroundTaskDock } from "/js/views/task-dock.js";
import { runBackgroundTask } from "/js/services/background-tasks.js";

const appState = {
  ready: false,
  user: null,
  profile: null,
  currentRoute: null,
  requestedPath: window.location.pathname,
  vaultEmailVerifyResult: null
};

let unsubscribeProfile = null;
let subscribedPortfolioUid = null;
let populatedSetupUid = null;
let googlePhotoCache = "";

// Auth & Setup DOM References
const loginBanner = document.getElementById("login-banner");
const loginForm = document.getElementById("login-form");
const loginEmailInput = document.getElementById("login-email");
const loginPasswordInput = document.getElementById("login-password");
const loginRememberInput = document.getElementById("login-remember");
const loginSubmitBtn = document.getElementById("login-submit-btn");
const loginGoogleBtn = document.getElementById("login-google-btn");
const forgotPasswordBtn = document.getElementById("forgot-password-btn");

const signupBanner = document.getElementById("signup-banner");
const signupForm = document.getElementById("signup-form");
const signupFullNameInput = document.getElementById("signup-fullname");
const signupEmailInput = document.getElementById("signup-email");
const signupPasswordInput = document.getElementById("signup-password");
const signupPasswordRules = document.getElementById("signup-password-rules");
const signupSubmitBtn = document.getElementById("signup-submit-btn");
const signupGoogleBtn = document.getElementById("signup-google-btn");

const setupBanner = document.getElementById("setup-banner");
const setupForm = document.getElementById("setup-form");
const setupAvatarPreview = document.getElementById("setup-avatar-preview");
const setupPhotoUrlInput = document.getElementById("setup-photo-url");
const useGooglePhotoBtn = document.getElementById("use-google-photo-btn");
const clearPhotoBtn = document.getElementById("clear-photo-btn");
const setupAccountIdInput = document.getElementById("setup-account-id");
const regenerateIdBtn = document.getElementById("regenerate-id-btn");
const setupEmailInput = document.getElementById("setup-email");
const setupEmailStatusText = document.getElementById("setup-email-status-text");
const setupEmailBadge = document.getElementById("setup-email-badge");
const setupFullNameInput = document.getElementById("setup-full-name");
const setupDisplayNameInput = document.getElementById("setup-display-name");
const setupDobInput = document.getElementById("setup-dob");
const setupAgeInput = document.getElementById("setup-age");
const setupTimezoneInput = document.getElementById("setup-timezone");
const setupSignOutBtn = document.getElementById("setup-signout-btn");
const setupSubmitBtn = document.getElementById("setup-submit-btn");

const forgotDialog = document.getElementById("forgot-password-dialog");
const forgotBanner = document.getElementById("forgot-banner");
const forgotForm = document.getElementById("forgot-password-form");
const forgotEmailInput = document.getElementById("forgot-email");
const forgotSubmitBtn = document.getElementById("forgot-submit-btn");

// Workspace Shell DOM References
const workspaceSidebar = document.getElementById("workspace-sidebar");
const mobileNavToggle = document.getElementById("mobile-nav-toggle");
const workspaceOutlet = document.getElementById("workspace-outlet");
const dashSignOutBtn = document.getElementById("dash-signout-btn");
const headerVaultBtn = document.getElementById("header-vault-btn");
const headerVaultIcon = document.getElementById("header-vault-icon");
const headerVaultLabel = document.getElementById("header-vault-label");

const editDialog = document.getElementById("edit-profile-dialog");
const editBanner = document.getElementById("edit-banner");
const editForm = document.getElementById("edit-profile-form");
const editDisplayNameInput = document.getElementById("edit-display-name");
const editPhotoUrlInput = document.getElementById("edit-photo-url");
const editTimezoneInput = document.getElementById("edit-timezone");
const editSubmitBtn = document.getElementById("edit-submit-btn");

// Validation & UI Initialization
hydrateStaticIcons();
initPasswordToggles();
initDialogs();
initBackgroundTaskDock();

setFieldCustomValidator(setupPhotoUrlInput, (val) =>
  isValidHttpsUrl(val) ? "" : "Enter a valid image URL starting with https://."
);
setFieldCustomValidator(editPhotoUrlInput, (val) =>
  isValidHttpsUrl(val) ? "" : "Enter a valid image URL starting with https://."
);
setFieldCustomValidator(setupDobInput, (val) => validateDobBounds(val));
setFieldCustomValidator(setupAccountIdInput, (val) =>
  isValidAccountId(val) ? "" : "Generate a valid system User ID."
);

setupDobInput.max = new Date().toISOString().split("T")[0];

const validateLoginForm = bindFormValidation(loginForm);
const validateSignupForm = bindFormValidation(signupForm);
const validateForgotForm = bindFormValidation(forgotForm);
const validateSetupForm = bindFormValidation(setupForm);
const validateEditForm = bindFormValidation(editForm);

bindFormKeyboardNavigation(loginForm);
bindFormKeyboardNavigation(signupForm);
bindFormKeyboardNavigation(forgotForm);
bindFormKeyboardNavigation(setupForm);
bindFormKeyboardNavigation(editForm);

function openEditProfileModal() {
  if (!appState.profile) return;
  clearBanner(editBanner);
  resetFormValidation(editForm);
  editDisplayNameInput.value = appState.profile.displayName || "";
  editPhotoUrlInput.value = appState.profile.photoURL || "";
  editTimezoneInput.value = appState.profile.timezone || detectTimezone();
  editDialog.showModal();
}

function renderWorkspaceHeader(user, profile) {
  const displayName = profile.displayName || user.displayName || "Member";
  renderAvatar(document.getElementById("header-avatar"), profile.photoURL || "", displayName);
  document.getElementById("header-display-name").textContent = displayName;
  document.getElementById("header-account-id").textContent = profile.accountId || "";
  const adminNav = document.getElementById("nav-admin-item");
  if (adminNav) {
    adminNav.hidden = !isAdminUser(user);
  }
  const adminBadge = document.getElementById("header-admin-badge");
  if (adminBadge) {
    adminBadge.hidden = !isAdminUser(user);
  }
}

function updateVaultHeaderPill(vaultState = getVaultStatus()) {
  if (!headerVaultBtn) return;
  headerVaultBtn.dataset.unlocked = String(vaultState.unlocked);
  if (vaultState.unlocked) {
    headerVaultIcon.replaceChildren(createIcon("lock-open", 14));
    headerVaultLabel.textContent = "Vault Unlocked";
  } else if (vaultState.configured) {
    headerVaultIcon.replaceChildren(createIcon("lock", 14));
    headerVaultLabel.textContent = "Vault Locked";
  } else {
    headerVaultIcon.replaceChildren(createIcon("lock", 14));
    headerVaultLabel.textContent = "Setup Vault";
  }
}

subscribeVaultStatus((vaultState) => {
  updateVaultHeaderPill(vaultState);
  if (vaultState.unlocked) {
    warmVaultCacheForState(getPortfolioState())
      .then((changed) => {
        if (changed && !document.querySelector("dialog[open]") && isWorkspaceRoute(appState.currentRoute)) {
          renderWorkspaceOutlet();
        }
      })
      .catch(() => {});
  }
});

headerVaultBtn.addEventListener("click", async () => {
  if (getVaultStatus().unlocked) {
    lockVault();
    renderWorkspaceOutlet();
  } else {
    const ok = await ensureVaultUnlocked();
    if (ok) renderWorkspaceOutlet();
  }
});

mobileNavToggle.addEventListener("click", () => {
  const open = workspaceSidebar.classList.toggle("is-open");
  mobileNavToggle.setAttribute("aria-expanded", String(open));
});

function closeMobileSidebar() {
  workspaceSidebar.classList.remove("is-open");
  mobileNavToggle.setAttribute("aria-expanded", "false");
}

function renderWorkspaceOutlet() {
  if (!appState.user || !appState.profile || appState.profile.profileCompleted !== true) return;
  if (!appState.currentRoute || !isWorkspaceRoute(appState.currentRoute)) return;

  const { route, customerId } = parseWorkspacePath(appState.currentRoute);
  const portfolioState = getPortfolioState();

  switch (route) {
    case ROUTES.DASHBOARD:
      renderFinancialDashboard(workspaceOutlet, portfolioState, appState.user, appState.profile, navigateTo);
      break;
    case ROUTES.CUSTOMERS:
      renderCustomersView(workspaceOutlet, portfolioState, navigateTo, customerId);
      break;
    case ROUTES.IPOS:
      renderIpoView(workspaceOutlet, portfolioState);
      break;
    case ROUTES.TRADING_ACCOUNTS:
      renderTradingView(workspaceOutlet, portfolioState);
      break;
    case ROUTES.FIXED_DEPOSITS:
      renderFixedDepositsView(workspaceOutlet, portfolioState);
      break;
    case ROUTES.MUTUAL_FUNDS:
      renderMutualFundsView(workspaceOutlet, portfolioState);
      break;
    case ROUTES.TRANSACTIONS:
      renderTransactionsView(workspaceOutlet, portfolioState);
      break;
    case ROUTES.PASSWORDS:
      renderPasswordsView(workspaceOutlet, portfolioState);
      break;
    case ROUTES.API_KEYS:
      renderApiKeysView(workspaceOutlet, portfolioState);
      break;
    case ROUTES.REPORTS:
      renderReportsView(workspaceOutlet, portfolioState);
      break;
    case ROUTES.SETTINGS:
      renderSettingsView(workspaceOutlet, portfolioState, appState.user, appState.profile, {
        onOpenEditProfile: openEditProfileModal,
        vaultEmailVerifyResult: appState.vaultEmailVerifyResult,
        onConsumeVaultEmailResult: () => {
          appState.vaultEmailVerifyResult = null;
        }
      });
      break;
    case ROUTES.ADMIN:
      if (!isAdminUser(appState.user)) {
        navigateTo(ROUTES.DASHBOARD, { replace: true });
        return;
      }
      renderAdminView(workspaceOutlet, portfolioState, appState.user);
      break;
    default:
      renderFinancialDashboard(workspaceOutlet, portfolioState, appState.user, appState.profile, navigateTo);
      break;
  }
}

function navigateTo(targetPath, { replace = false } = {}) {
  appState.requestedPath = targetPath;
  const resolved = resolveGuardedRoute(targetPath, appState);
  if (!resolved) return;

  const isRouteChanged = appState.currentRoute !== resolved;
  appState.currentRoute = resolved;
  updateBrowserUrl(resolved, { replace });

  if (isRouteChanged) {
    const { customerId } = parseWorkspacePath(resolved);
    if (!customerId) {
      clearRevealedSecrets();
    }
    showActiveRouteView(resolved);
    closeMobileSidebar();
    if (resolved === ROUTES.LOGIN) {
      clearBanner(signupBanner);
    } else if (resolved === ROUTES.SIGNUP) {
      clearBanner(loginBanner);
    } else if (isWorkspaceRoute(resolved)) {
      renderWorkspaceOutlet();
    }
  }
}

function syncRoute() {
  const resolved = resolveGuardedRoute(appState.requestedPath, appState);
  if (!resolved) return;
  const isRouteChanged = appState.currentRoute !== resolved;
  appState.currentRoute = resolved;
  updateBrowserUrl(resolved, { replace: true });
  if (isRouteChanged) {
    const { customerId } = parseWorkspacePath(resolved);
    if (!customerId) {
      clearRevealedSecrets();
    }
    showActiveRouteView(resolved);
  }
  if (isWorkspaceRoute(resolved)) {
    renderWorkspaceOutlet();
  }
}

window.addEventListener("popstate", () => {
  appState.requestedPath = window.location.pathname;
  syncRoute();
});

for (const navEl of document.querySelectorAll("[data-nav]")) {
  navEl.addEventListener("click", (event) => {
    event.preventDefault();
    const target = navEl.dataset.nav;
    const href = navEl.getAttribute("href");
    const routeMap = {
      login: ROUTES.LOGIN,
      signup: ROUTES.SIGNUP,
      dashboard: ROUTES.DASHBOARD,
      customers: ROUTES.CUSTOMERS,
      ipos: ROUTES.IPOS,
      "trading-accounts": ROUTES.TRADING_ACCOUNTS,
      "fixed-deposits": ROUTES.FIXED_DEPOSITS,
      "mutual-funds": ROUTES.MUTUAL_FUNDS,
      transactions: ROUTES.TRANSACTIONS,
      passwords: ROUTES.PASSWORDS,
      "api-keys": ROUTES.API_KEYS,
      reports: ROUTES.REPORTS,
      settings: ROUTES.SETTINGS,
      admin: ROUTES.ADMIN
    };
    navigateTo(routeMap[target] || href || ROUTES.LOGIN);
  });
}

// Re-render active workspace view when Firestore store updates (unless typing inside an open modal)
subscribePortfolioStore(() => {
  if (!document.querySelector("dialog[open]") && isWorkspaceRoute(appState.currentRoute)) {
    renderWorkspaceOutlet();
  }
});

// Live password requirement hints on signup
signupPasswordInput.addEventListener("input", () => {
  const status = evaluatePasswordRules(signupPasswordInput.value);
  for (const li of signupPasswordRules.querySelectorAll("li[data-rule]")) {
    li.classList.toggle("is-met", Boolean(status[li.dataset.rule]));
  }
});

// Setup form interactive behaviors
function refreshSetupAvatarPreview() {
  const name = setupDisplayNameInput.value.trim() || setupFullNameInput.value.trim() || "EQ";
  const url = setupPhotoUrlInput.value.trim();
  renderAvatar(setupAvatarPreview, url, name);
}

setupPhotoUrlInput.addEventListener("input", refreshSetupAvatarPreview);
setupDisplayNameInput.addEventListener("input", refreshSetupAvatarPreview);
setupFullNameInput.addEventListener("input", refreshSetupAvatarPreview);

useGooglePhotoBtn.addEventListener("click", () => {
  if (!googlePhotoCache) return;
  setupPhotoUrlInput.value = googlePhotoCache;
  setupPhotoUrlInput.dispatchEvent(new Event("input", { bubbles: true }));
});

clearPhotoBtn.addEventListener("click", () => {
  setupPhotoUrlInput.value = "";
  setupPhotoUrlInput.dispatchEvent(new Event("input", { bubbles: true }));
});

setupDobInput.addEventListener("change", () => {
  const dob = setupDobInput.value;
  if (!dob) return;
  const computedAge = calculateAgeFromDob(dob);
  if (computedAge !== null && computedAge >= 13 && computedAge <= 120) {
    setupAgeInput.value = String(computedAge);
    setupAgeInput.dispatchEvent(new Event("input", { bubbles: true }));
  }
});

regenerateIdBtn.addEventListener("click", async () => {
  setButtonLoading(regenerateIdBtn, true, "Generating…");
  try {
    setupAccountIdInput.value = await generateUniqueAccountId();
  } catch (err) {
    showBanner(setupBanner, "error", getFirestoreErrorMessage(err));
  } finally {
    setButtonLoading(regenerateIdBtn, false);
    hydrateStaticIcons(regenerateIdBtn);
  }
});

async function populateSetupForm(user) {
  if (populatedSetupUid === user.uid) return;
  populatedSetupUid = user.uid;

  resetFormValidation(setupForm);
  clearBanner(setupBanner);

  const googlePhoto = user.photoURL && isValidHttpsUrl(user.photoURL) ? user.photoURL : "";
  googlePhotoCache = googlePhoto;
  useGooglePhotoBtn.hidden = !googlePhoto;

  const fallbackName = user.displayName || "";
  setupEmailInput.value = user.email || "";
  setupFullNameInput.value = fallbackName;
  setupDisplayNameInput.value = fallbackName;
  setupPhotoUrlInput.value = googlePhoto;
  setupDobInput.value = "";
  setupAgeInput.value = "";
  setupTimezoneInput.value = detectTimezone();

  const isGoogle = resolveAuthProviderId(user) === "google.com";
  if (user.emailVerified) {
    setupEmailBadge.hidden = false;
    setupEmailStatusText.textContent = isGoogle
      ? "Obtained from Google and verified."
      : "Verified account email.";
  } else {
    setupEmailBadge.hidden = true;
    setupEmailStatusText.textContent = "Email verification link sent to this address.";
  }

  refreshSetupAvatarPreview();

  setupAccountIdInput.value = "Generating…";
  try {
    setupAccountIdInput.value = await generateUniqueAccountId();
  } catch {
    setupAccountIdInput.value = "";
    showBanner(setupBanner, "error", "Could not generate a User ID. Click New ID to retry.");
  }
}

function clearSensitiveDomState() {
  populatedSetupUid = null;
  subscribedPortfolioUid = null;
  googlePhotoCache = "";
  clearRevealedSecrets();
  stopPortfolioSubscriptions();
  resetVaultSession();
  workspaceOutlet.replaceChildren();
  loginForm.reset();
  signupForm.reset();
  setupForm.reset();
  resetFormValidation(loginForm);
  resetFormValidation(signupForm);
  resetFormValidation(setupForm);

  for (const li of signupPasswordRules.querySelectorAll("li[data-rule]")) {
    li.classList.remove("is-met");
  }
}

// Auth Event Handlers
async function handleGoogleAuth(button, bannerEl, rememberMe) {
  clearBanner(bannerEl);
  setButtonLoading(button, true, "Connecting to Google…");
  try {
    await signInWithGoogle(rememberMe);
  } catch (err) {
    showBanner(bannerEl, "error", getAuthErrorMessage(err));
  } finally {
    setButtonLoading(button, false);
  }
}

loginGoogleBtn.addEventListener("click", () => {
  handleGoogleAuth(loginGoogleBtn, loginBanner, loginRememberInput.checked);
});

signupGoogleBtn.addEventListener("click", () => {
  handleGoogleAuth(signupGoogleBtn, signupBanner, true);
});

loginForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  clearBanner(loginBanner);
  if (!validateLoginForm()) return;

  const email = loginEmailInput.value.trim();
  const password = loginPasswordInput.value;
  const rememberMe = loginRememberInput.checked;

  setButtonLoading(loginSubmitBtn, true, "Signing in…");
  try {
    await signInWithEmail(email, password, rememberMe);
  } catch (err) {
    showBanner(loginBanner, "error", getAuthErrorMessage(err));
  } finally {
    setButtonLoading(loginSubmitBtn, false);
  }
});

signupForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  clearBanner(signupBanner);
  if (!validateSignupForm()) return;

  const fullName = signupFullNameInput.value.trim();
  const email = signupEmailInput.value.trim();
  const password = signupPasswordInput.value;

  setButtonLoading(signupSubmitBtn, true, "Creating account…");
  try {
    await signUpWithEmail({ fullName, email, password, rememberMe: true });
  } catch (err) {
    showBanner(signupBanner, "error", getAuthErrorMessage(err));
  } finally {
    setButtonLoading(signupSubmitBtn, false);
  }
});

// Forgot Password Dialog
forgotPasswordBtn.addEventListener("click", () => {
  clearBanner(forgotBanner);
  resetFormValidation(forgotForm);
  const candidate = loginEmailInput.value.trim();
  forgotEmailInput.value = isValidEmailStrict(candidate) ? candidate : "";
  forgotDialog.showModal();
});

forgotForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  clearBanner(forgotBanner);
  if (!validateForgotForm()) return;

  const email = forgotEmailInput.value.trim();
  setButtonLoading(forgotSubmitBtn, true, "Sending…");
  try {
    await requestPasswordReset(email);
    showBanner(
      forgotBanner,
      "success",
      "If an account exists for that email address, a password reset link has been sent."
    );
  } catch (err) {
    if (err?.code === "auth/user-not-found") {
      showBanner(
        forgotBanner,
        "success",
        "If an account exists for that email address, a password reset link has been sent."
      );
    } else {
      showBanner(forgotBanner, "error", getAuthErrorMessage(err));
    }
  } finally {
    setButtonLoading(forgotSubmitBtn, false);
  }
});

// Profile Setup Submission
setupForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  clearBanner(setupBanner);
  if (!appState.user) return;
  if (!validateSetupForm()) return;

  if (!isValidAccountId(setupAccountIdInput.value)) {
    setFieldError(setupAccountIdInput, "Generate a valid unique User ID first.");
    showBanner(setupBanner, "error", "Click New ID to generate a valid unique User ID.");
    return;
  }
  setFieldError(setupAccountIdInput, "");

  const payload = {
    accountId: setupAccountIdInput.value.trim(),
    fullName: setupFullNameInput.value.trim(),
    displayName: setupDisplayNameInput.value.trim(),
    email: appState.user.email || setupEmailInput.value.trim(),
    age: Number(setupAgeInput.value),
    dateOfBirth: setupDobInput.value.trim() || null,
    photoURL: setupPhotoUrlInput.value.trim(),
    timezone: setupTimezoneInput.value.trim()
  };

  setButtonLoading(setupSubmitBtn, true, "Saving profile…");
  try {
    await completeUserProfile(appState.user, payload);
  } catch (err) {
    if (err?.code === "firestore/already-exists") {
      try {
        const freshId = await generateUniqueAccountId();
        setupAccountIdInput.value = freshId;
        payload.accountId = freshId;
        await completeUserProfile(appState.user, payload);
        return;
      } catch (retryErr) {
        showBanner(setupBanner, "error", getFirestoreErrorMessage(retryErr));
      }
    } else {
      showBanner(setupBanner, "error", getFirestoreErrorMessage(err, err.message));
    }
  } finally {
    setButtonLoading(setupSubmitBtn, false);
    hydrateStaticIcons(setupSubmitBtn);
  }
});

// Sign Out & Edit Profile
async function handleSignOut() {
  if (unsubscribeProfile) {
    unsubscribeProfile();
    unsubscribeProfile = null;
  }
  clearSensitiveDomState();
  await logoutUser();
}

setupSignOutBtn.addEventListener("click", handleSignOut);
dashSignOutBtn.addEventListener("click", handleSignOut);

editForm.addEventListener("submit", (event) => {
  event.preventDefault();
  clearBanner(editBanner);
  if (!appState.user || !validateEditForm()) return;

  const userSnapshot = appState.user;
  const updates = {
    displayName: editDisplayNameInput.value.trim(),
    photoURL: editPhotoUrlInput.value.trim(),
    timezone: editTimezoneInput.value.trim()
  };
  editDialog.close("submitted");
  runBackgroundTask({
    title: "Updating user profile…",
    successMessage: "Profile updated successfully.",
    errorMessage: "Failed to update profile",
    dedupeKey: `save:profile:${userSnapshot.uid}`,
    retryable: true,
    task: async () => {
      await updateEditableProfile(userSnapshot, updates);
      if (isWorkspaceRoute(appState.currentRoute)) {
        renderWorkspaceOutlet();
      }
    }
  });
});

// Guard localhost access using temporary dev-config.js toggle
if (isLocalhostOrigin() && !DEV_CONFIG.allowLocalhostDev) {
  const loadingText = document.querySelector(".loading-text");
  const spinner = document.querySelector("#loading-view .spinner");
  if (spinner) spinner.hidden = true;
  if (loadingText) {
    loadingText.textContent =
      "Localhost development mode is disabled. Enable allowLocalhostDev in dev-config.js or open the production deployment.";
  }
} else {
  watchSession(
    (user) => {
      if (unsubscribeProfile) {
        unsubscribeProfile();
        unsubscribeProfile = null;
      }

      if (!user) {
        appState.ready = true;
        appState.user = null;
        appState.profile = null;
        clearSensitiveDomState();
        syncRoute();
        return;
      }

      appState.user = user;
      unsubscribeProfile = subscribeUserProfile(
        user.uid,
        (profile) => {
          appState.ready = true;
          appState.profile = profile;

          if (!profile || profile.profileCompleted !== true) {
            populateSetupForm(user);
          } else {
            renderWorkspaceHeader(user, profile);
            if (subscribedPortfolioUid !== user.uid) {
              subscribedPortfolioUid = user.uid;
              syncUserDirectoryEntry(user, profile).catch(() => {});
              startPortfolioSubscriptions(user.uid, (err) => {
                console.error("Portfolio subscription error:", err);
              });
              loadVaultConfig(user.uid)
                .catch(() => null)
                .then(() => consumeVaultEmailActionFromUrl(user))
                .then((res) => {
                  if (res?.handled) {
                    appState.vaultEmailVerifyResult = res;
                    appState.requestedPath = ROUTES.SETTINGS;
                    syncRoute();
                  }
                })
                .catch(() => {});
            }
          }
          syncRoute();
        },
        (error) => {
          appState.ready = true;
          appState.profile = null;
          syncRoute();
          showBanner(setupBanner, "error", getFirestoreErrorMessage(error));
        }
      );
    },
    (tokenError) => {
      showBanner(loginBanner, "error", getAuthErrorMessage(tokenError));
    }
  );
}
