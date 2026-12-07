/**
 * Equitty Application Bootstrap
 * Coordinates multi-user session lifecycle, route guards, profile onboarding, and dashboard views.
 */

import {
  getRememberMode,
  getSessionExpirationDate,
  logoutUser,
  refreshCurrentSession,
  requestPasswordReset,
  resendVerificationEmail,
  signInWithEmail,
  signInWithGoogle,
  signUpWithEmail,
  watchSession
} from "/js/auth-service.js";
import { DEV_CONFIG, isLocalhostOrigin } from "/dev-config.js";
import { getAuthErrorMessage, getFirestoreErrorMessage } from "/js/auth-errors.js";
import {
  completeUserProfile,
  detectTimezone,
  generateUniqueAccountId,
  resolveAuthProviderId,
  subscribeUserProfile,
  updateEditableProfile
} from "/js/profile-service.js";
import { ROUTES, resolveGuardedRoute, updateBrowserUrl } from "/js/router.js";
import {
  clearBanner,
  formatCalendarDate,
  formatDateTime,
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

const appState = {
  ready: false,
  user: null,
  profile: null,
  currentRoute: null,
  requestedPath: window.location.pathname
};

let unsubscribeProfile = null;
let populatedSetupUid = null;
let googlePhotoCache = "";

// DOM References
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

const dashBanner = document.getElementById("dash-banner");
const verifyEmailBanner = document.getElementById("verify-email-banner");
const resendVerifyBtn = document.getElementById("resend-verify-btn");
const checkVerifyBtn = document.getElementById("check-verify-btn");
const dashSignOutBtn = document.getElementById("dash-signout-btn");
const openEditProfileBtn = document.getElementById("open-edit-profile-btn");
const copyAccountIdBtn = document.getElementById("copy-account-id-btn");
const refreshSessionBtn = document.getElementById("refresh-session-btn");
const sessionCheckFeedback = document.getElementById("session-check-feedback");

const editDialog = document.getElementById("edit-profile-dialog");
const editBanner = document.getElementById("edit-banner");
const editForm = document.getElementById("edit-profile-form");
const editDisplayNameInput = document.getElementById("edit-display-name");
const editPhotoUrlInput = document.getElementById("edit-photo-url");
const editTimezoneInput = document.getElementById("edit-timezone");
const editSubmitBtn = document.getElementById("edit-submit-btn");

// Validation Setup
hydrateStaticIcons();
initPasswordToggles();
initDialogs();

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

// Set max date on DOB to today
setupDobInput.max = new Date().toISOString().split("T")[0];

const validateLoginForm = bindFormValidation(loginForm);
const validateSignupForm = bindFormValidation(signupForm);
const validateForgotForm = bindFormValidation(forgotForm);
const validateSetupForm = bindFormValidation(setupForm);
const validateEditForm = bindFormValidation(editForm);

function navigateTo(targetPath, { replace = false } = {}) {
  appState.requestedPath = targetPath;
  const resolved = resolveGuardedRoute(targetPath, appState);
  if (!resolved) return;

  const isRouteChanged = appState.currentRoute !== resolved;
  appState.currentRoute = resolved;
  updateBrowserUrl(resolved, { replace });

  if (isRouteChanged) {
    showActiveRouteView(resolved);
    if (resolved === ROUTES.LOGIN) {
      clearBanner(signupBanner);
    } else if (resolved === ROUTES.SIGNUP) {
      clearBanner(loginBanner);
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
    showActiveRouteView(resolved);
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
    const routeMap = {
      login: ROUTES.LOGIN,
      signup: ROUTES.SIGNUP,
      dashboard: ROUTES.DASHBOARD
    };
    const nextPath = routeMap[target] || ROUTES.LOGIN;
    navigateTo(nextPath);
  });
}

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

function renderDashboard(user, profile) {
  const displayName = profile.displayName || user.displayName || "Member";
  const fullName = profile.fullName || displayName;
  const photoURL = profile.photoURL || "";
  const accountId = profile.accountId || "—";

  renderAvatar(document.getElementById("header-avatar"), photoURL, displayName);
  renderAvatar(document.getElementById("dash-avatar"), photoURL, displayName);

  document.getElementById("header-display-name").textContent = displayName;
  document.getElementById("header-account-id").textContent = accountId;

  document.getElementById("dash-user-name").textContent = displayName;
  document.getElementById("dash-profile-display-name").textContent = displayName;
  document.getElementById("dash-profile-full-name").textContent = fullName;
  document.getElementById("dash-account-id").textContent = accountId;
  document.getElementById("dash-email").textContent = profile.email || user.email || "—";
  document.getElementById("dash-age").textContent =
    typeof profile.age === "number" ? `${profile.age} years` : "—";
  document.getElementById("dash-dob").textContent = formatCalendarDate(profile.dateOfBirth);
  document.getElementById("dash-timezone").textContent = profile.timezone || "UTC";

  const verifiedPill = document.getElementById("dash-email-verified-pill");
  const isVerified = Boolean(user.emailVerified);
  verifiedPill.className = `badge ${isVerified ? "badge-success" : "badge-warning"}`;
  verifiedPill.textContent = isVerified ? "Verified" : "Unverified";
  verifyEmailBanner.hidden = isVerified;

  const providerLabel =
    profile.authProvider === "google.com" ? "Google OAuth 2.0" : "Email & Password";
  document.getElementById("dash-provider").textContent = providerLabel;
  document.getElementById("dash-uid-scope").textContent = `users/${user.uid}`;
  document.getElementById("dash-last-signin").textContent = formatDateTime(
    user.metadata?.lastSignInTime
  );
  document.getElementById("dash-created-at").textContent = formatDateTime(
    user.metadata?.creationTime
  );

  const sessionPersistenceEl = document.getElementById("dash-session-persistence");
  if (getRememberMode() === "session") {
    sessionPersistenceEl.textContent = "Current browser session only";
  } else {
    sessionPersistenceEl.textContent = "Remembered for 30 days";
    getSessionExpirationDate(user)
      .then((expiryDate) => {
        if (expiryDate && appState.user?.uid === user.uid) {
          sessionPersistenceEl.textContent = `Remembered until ${formatDateTime(expiryDate)}`;
        }
      })
      .catch(() => {});
  }
}

function clearSensitiveDomState() {
  populatedSetupUid = null;
  googlePhotoCache = "";
  loginForm.reset();
  signupForm.reset();
  setupForm.reset();
  resetFormValidation(loginForm);
  resetFormValidation(signupForm);
  resetFormValidation(setupForm);
  clearBanner(dashBanner);
  sessionCheckFeedback.textContent = "";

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

// Dashboard Controls
async function handleSignOut() {
  if (unsubscribeProfile) {
    unsubscribeProfile();
    unsubscribeProfile = null;
  }
  await logoutUser();
}

setupSignOutBtn.addEventListener("click", handleSignOut);
dashSignOutBtn.addEventListener("click", handleSignOut);

copyAccountIdBtn.addEventListener("click", async () => {
  const idText = appState.profile?.accountId;
  if (!idText) return;
  try {
    await navigator.clipboard.writeText(idText);
    showBanner(dashBanner, "success", `Copied User ID ${idText} to clipboard.`);
  } catch {
    showBanner(dashBanner, "info", `Your User ID is ${idText}.`);
  }
});

openEditProfileBtn.addEventListener("click", () => {
  if (!appState.profile) return;
  clearBanner(editBanner);
  resetFormValidation(editForm);
  editDisplayNameInput.value = appState.profile.displayName || "";
  editPhotoUrlInput.value = appState.profile.photoURL || "";
  editTimezoneInput.value = appState.profile.timezone || detectTimezone();
  editDialog.showModal();
});

editForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  clearBanner(editBanner);
  if (!appState.user || !validateEditForm()) return;

  setButtonLoading(editSubmitBtn, true, "Saving…");
  try {
    await updateEditableProfile(appState.user, {
      displayName: editDisplayNameInput.value.trim(),
      photoURL: editPhotoUrlInput.value.trim(),
      timezone: editTimezoneInput.value.trim()
    });
    editDialog.close("saved");
    showBanner(dashBanner, "success", "Profile updated securely.");
  } catch (err) {
    showBanner(editBanner, "error", getFirestoreErrorMessage(err, err.message));
  } finally {
    setButtonLoading(editSubmitBtn, false);
  }
});

resendVerifyBtn.addEventListener("click", async () => {
  setButtonLoading(resendVerifyBtn, true, "Sending…");
  try {
    await resendVerificationEmail();
    showBanner(dashBanner, "success", "Verification email sent. Check your inbox.");
  } catch (err) {
    showBanner(dashBanner, "error", getAuthErrorMessage(err));
  } finally {
    setButtonLoading(resendVerifyBtn, false);
  }
});

checkVerifyBtn.addEventListener("click", async () => {
  setButtonLoading(checkVerifyBtn, true, "Checking…");
  try {
    const refreshed = await refreshCurrentSession();
    if (refreshed?.emailVerified && appState.profile) {
      await updateEditableProfile(refreshed, {
        displayName: appState.profile.displayName,
        photoURL: appState.profile.photoURL,
        timezone: appState.profile.timezone
      });
      renderDashboard(refreshed, appState.profile);
      showBanner(dashBanner, "success", "Email verification confirmed.");
    } else {
      showBanner(dashBanner, "info", "Email is still unverified. Click the link in your inbox, then refresh.");
    }
  } catch (err) {
    showBanner(dashBanner, "error", getAuthErrorMessage(err));
  } finally {
    setButtonLoading(checkVerifyBtn, false);
  }
});

refreshSessionBtn.addEventListener("click", async () => {
  setButtonLoading(refreshSessionBtn, true, "Validating…");
  sessionCheckFeedback.textContent = "";
  try {
    const user = await refreshCurrentSession();
    const tokenResult = await user?.getIdTokenResult();
    if (tokenResult) {
      sessionCheckFeedback.textContent = `Active · Expires ${formatDateTime(tokenResult.expirationTime)}`;
    }
  } catch (err) {
    showBanner(dashBanner, "error", getAuthErrorMessage(err));
  } finally {
    setButtonLoading(refreshSessionBtn, false);
    hydrateStaticIcons(refreshSessionBtn);
  }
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
  // Master Session Watcher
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
            renderDashboard(user, profile);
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
