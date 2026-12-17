/**
 * Firebase Authentication service.
 * Manages Google OAuth, Email/Password auth, 30-day device persistence ("Remember me"),
 * password reset, email verification, logout, and token/session expiry enforcement.
 */

import {
  GoogleAuthProvider,
  applyActionCode,
  browserLocalPersistence,
  browserSessionPersistence,
  createUserWithEmailAndPassword,
  onAuthStateChanged,
  onIdTokenChanged,
  sendEmailVerification,
  sendPasswordResetEmail,
  setPersistence,
  signInWithEmailAndPassword,
  signInWithPopup,
  signOut,
  updateProfile
} from "https://www.gstatic.com/firebasejs/13.4.0/firebase-auth.js";
import { auth } from "/firebase-config.js";

export const ADMIN_EMAIL = "ashwinjain825@gmail.com";
export const REMEMBER_DURATION_DAYS = 30;
export const REMEMBER_DURATION_MS = REMEMBER_DURATION_DAYS * 24 * 60 * 60 * 1000;
const REMEMBER_PREF_KEY = "equitty_remember_mode";

export function isAdminUser(user) {
  if (!user?.email) return false;
  return Boolean(user.emailVerified) && String(user.email).trim().toLowerCase() === ADMIN_EMAIL;
}

function saveRememberMode(rememberMe) {
  try {
    window.localStorage.setItem(REMEMBER_PREF_KEY, rememberMe ? "local" : "session");
  } catch {
    // Ignore storage restriction
  }
}

export function getRememberMode() {
  try {
    return window.localStorage.getItem(REMEMBER_PREF_KEY) || "local";
  } catch {
    return "local";
  }
}

function clearRememberMode() {
  try {
    window.localStorage.removeItem(REMEMBER_PREF_KEY);
  } catch {
    // Ignore storage restriction
  }
}

async function applyPersistence(rememberMe) {
  const mode = rememberMe ? browserLocalPersistence : browserSessionPersistence;
  await setPersistence(auth, mode);
  saveRememberMode(rememberMe);
}

function isRememberWindowExpired(tokenResult) {
  if (!tokenResult?.authTime) return false;
  const authTimeMs = new Date(tokenResult.authTime).getTime();
  if (!Number.isFinite(authTimeMs)) return false;
  return Date.now() - authTimeMs > REMEMBER_DURATION_MS;
}

export async function getSessionExpirationDate(user) {
  if (!user) return null;
  const tokenResult = await user.getIdTokenResult();
  const authTimeMs = new Date(tokenResult.authTime).getTime();
  if (!Number.isFinite(authTimeMs)) return null;
  return new Date(authTimeMs + REMEMBER_DURATION_MS);
}

export async function signInWithGoogle(rememberMe = true) {
  await applyPersistence(rememberMe);
  const provider = new GoogleAuthProvider();
  provider.setCustomParameters({ prompt: "select_account" });
  const credential = await signInWithPopup(auth, provider);
  return credential.user;
}

export async function signInWithEmail(email, password, rememberMe = true) {
  await applyPersistence(rememberMe);
  const credential = await signInWithEmailAndPassword(auth, email, password);
  return credential.user;
}

export async function signUpWithEmail({ fullName, email, password, rememberMe = true }) {
  await applyPersistence(rememberMe);
  const credential = await createUserWithEmailAndPassword(auth, email, password);
  const user = credential.user;

  if (fullName) {
    try {
      await updateProfile(user, { displayName: fullName });
    } catch {
      // Non-fatal: full name is captured again in profile setup
    }
  }

  try {
    await sendEmailVerification(user);
  } catch {
    // Non-fatal: user can resend verification from dashboard
  }

  return user;
}

export async function requestPasswordReset(email) {
  await sendPasswordResetEmail(auth, email);
}

export async function resendVerificationEmail() {
  if (!auth.currentUser) {
    throw new Error("No active session.");
  }
  await sendEmailVerification(auth.currentUser);
}

export async function refreshCurrentSession() {
  if (!auth.currentUser) return null;
  await auth.currentUser.reload();
  await auth.currentUser.getIdToken(true);
  return auth.currentUser;
}

const VAULT_EMAIL_CHALLENGE_KEY = "equitty_vault_email_challenge";
const VAULT_EMAIL_VERIFIED_KEY = "equitty_vault_email_verified";
const VAULT_EMAIL_VERIFY_TTL_MS = 15 * 60 * 1000;

function readStorageJson(key) {
  try {
    const raw = window.localStorage.getItem(key);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

function writeStorageJson(key, value) {
  try {
    window.localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Ignore storage restriction
  }
}

function removeStorageKey(key) {
  try {
    window.localStorage.removeItem(key);
  } catch {
    // Ignore storage restriction
  }
}

function createChallengeNonce() {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

export function isVaultEmailChangeVerified(uid) {
  if (!uid) return false;
  const record = readStorageJson(VAULT_EMAIL_VERIFIED_KEY);
  if (!record || record.uid !== uid) return false;
  if (Date.now() - Number(record.verifiedAt || 0) > VAULT_EMAIL_VERIFY_TTL_MS) {
    removeStorageKey(VAULT_EMAIL_VERIFIED_KEY);
    return false;
  }
  return true;
}

export function getPendingVaultEmailChallenge(uid) {
  if (!uid) return null;
  const challenge = readStorageJson(VAULT_EMAIL_CHALLENGE_KEY);
  if (!challenge || challenge.uid !== uid) return null;
  if (Date.now() - Number(challenge.sentAt || 0) > VAULT_EMAIL_VERIFY_TTL_MS * 2) {
    removeStorageKey(VAULT_EMAIL_CHALLENGE_KEY);
    return null;
  }
  return challenge;
}

export function clearVaultEmailChangeVerification() {
  removeStorageKey(VAULT_EMAIL_CHALLENGE_KEY);
  removeStorageKey(VAULT_EMAIL_VERIFIED_KEY);
}

export function markVaultEmailVerified(uid) {
  if (!uid) return;
  writeStorageJson(VAULT_EMAIL_VERIFIED_KEY, { uid, verifiedAt: Date.now() });
  removeStorageKey(VAULT_EMAIL_CHALLENGE_KEY);
}

export async function sendVaultChangeVerificationEmail() {
  const user = auth.currentUser;
  if (!user || !user.email) {
    throw new Error("A signed-in account with an email address is required.");
  }

  const challengeId = createChallengeNonce();
  const continueUrl = `${window.location.origin}/settings?vaultVerify=${encodeURIComponent(challengeId)}`;

  writeStorageJson(VAULT_EMAIL_CHALLENGE_KEY, {
    uid: user.uid,
    email: user.email,
    challengeId,
    wasInitiallyVerified: Boolean(user.emailVerified),
    sentAt: Date.now()
  });
  removeStorageKey(VAULT_EMAIL_VERIFIED_KEY);

  await sendEmailVerification(user, {
    url: continueUrl,
    handleCodeInApp: true
  });

  return { email: user.email, challengeId };
}

export async function checkVaultEmailVerificationStatus() {
  const user = auth.currentUser;
  if (!user) return false;
  if (isVaultEmailChangeVerified(user.uid)) return true;

  const challenge = getPendingVaultEmailChallenge(user.uid);
  const refreshed = await refreshCurrentSession();
  if (challenge && !challenge.wasInitiallyVerified && refreshed?.emailVerified) {
    markVaultEmailVerified(user.uid);
    return true;
  }
  return isVaultEmailChangeVerified(user.uid);
}

export async function consumeVaultEmailActionFromUrl(user) {
  if (!user?.uid) return { handled: false, verified: false };
  const params = new URLSearchParams(window.location.search || "");
  const mode = params.get("mode");
  const oobCode = params.get("oobCode");
  const vaultVerify = params.get("vaultVerify");

  if (!oobCode && !vaultVerify) {
    return { handled: false, verified: false };
  }

  let verified = false;
  let errorMessage = "";

  try {
    if (mode === "verifyEmail" && oobCode) {
      await applyActionCode(auth, oobCode);
      await refreshCurrentSession();
      markVaultEmailVerified(user.uid);
      verified = true;
    } else if (vaultVerify) {
      const challenge = getPendingVaultEmailChallenge(user.uid);
      await refreshCurrentSession();
      if (challenge && challenge.challengeId === vaultVerify && auth.currentUser?.emailVerified) {
        markVaultEmailVerified(user.uid);
        verified = true;
      }
    }
  } catch (err) {
    errorMessage = err?.message || "Verification link is invalid or expired. Please send a new verification email.";
  }

  // Strip one-time auth query parameters from the URL
  if (window.history?.replaceState) {
    window.history.replaceState({ path: "/settings" }, "", "/settings");
  }

  return { handled: true, verified, errorMessage };
}

export async function logoutUser() {
  clearRememberMode();
  await signOut(auth);
}

export function watchSession(onUserChange, onTokenIssue) {
  const handleExpired30d = async () => {
    clearRememberMode();
    await signOut(auth).catch(() => {});
    if (onTokenIssue) {
      const err = new Error("30-day device session expired.");
      err.code = "auth/session-expired-30d";
      onTokenIssue(err);
    }
    onUserChange(null);
  };

  const unsubAuth = onAuthStateChanged(auth, async (user) => {
    if (!user) {
      onUserChange(null);
      return;
    }

    try {
      const tokenResult = await user.getIdTokenResult();
      if (isRememberWindowExpired(tokenResult)) {
        await handleExpired30d();
        return;
      }
      onUserChange(user);
    } catch (error) {
      if (onTokenIssue) {
        onTokenIssue(error);
      }
      clearRememberMode();
      await signOut(auth).catch(() => {});
      onUserChange(null);
    }
  });

  const unsubToken = onIdTokenChanged(auth, async (user) => {
    if (!user) return;
    try {
      const result = await user.getIdTokenResult();
      if (isRememberWindowExpired(result)) {
        await handleExpired30d();
        return;
      }
      const expirationMs = new Date(result.expirationTime).getTime();
      if (Number.isFinite(expirationMs) && expirationMs <= Date.now()) {
        await user.getIdToken(true);
      }
    } catch (error) {
      if (onTokenIssue) {
        onTokenIssue(error);
      }
      clearRememberMode();
      await signOut(auth).catch(() => {});
    }
  });

  return () => {
    unsubAuth();
    unsubToken();
  };
}
