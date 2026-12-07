/**
 * Firebase Authentication service.
 * Manages Google OAuth, Email/Password auth, 30-day device persistence ("Remember me"),
 * password reset, email verification, logout, and token/session expiry enforcement.
 */

import {
  GoogleAuthProvider,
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
