/**
 * Maps Firebase Auth and Firestore error codes to safe, user-facing messages.
 * Intentionally avoids exposing internal tokens, stack details, or account existence on login.
 */

const AUTH_ERROR_MAP = {
  "auth/invalid-credential": "Invalid email or password. Please check your credentials and try again.",
  "auth/wrong-password": "Invalid email or password. Please check your credentials and try again.",
  "auth/user-not-found": "Invalid email or password. Please check your credentials and try again.",
  "auth/invalid-email": "Enter a valid email address (for example, name@company.com).",
  "auth/user-disabled": "This account has been disabled. Contact support for assistance.",
  "auth/email-already-in-use": "An account with this email already exists. Try signing in or continuing with Google.",
  "auth/weak-password": "Choose a stronger password with at least 8 characters, including uppercase, lowercase, a number, and a symbol.",
  "auth/too-many-requests": "Too many unsuccessful attempts. Please wait a few minutes before trying again.",
  "auth/popup-closed-by-user": "Google sign-in was cancelled before completion.",
  "auth/cancelled-popup-request": "Another sign-in request was initiated. Please try again.",
  "auth/popup-blocked": "Your browser blocked the Google sign-in window. Allow pop-ups for this site and try again.",
  "auth/unauthorized-domain": "This domain is not authorized for Google Sign-In. Add it in Firebase Console -> Authentication -> Settings -> Authorized domains.",
  "auth/operation-not-allowed": "This sign-in method is not enabled in Firebase Authentication.",
  "auth/configuration-not-found": "Firebase Authentication is not configured yet for this project. Deploy auth config or enable providers in Firebase Console.",
  "auth/admin-restricted-operation": "Sign-up is currently restricted by project policy.",
  "auth/operation-not-supported-in-this-environment": "Run Equitty over HTTP/HTTPS (for example, http://localhost:5000) rather than opening the HTML file directly.",
  "auth/app-not-authorized": "This web app is not authorized to use Firebase Authentication for this project.",
  "auth/invalid-api-key": "Invalid Firebase API key configuration.",
  "auth/web-storage-unsupported": "Browser storage is disabled or unsupported. Enable cookies and site storage to stay signed in.",
  "auth/account-exists-with-different-credential": "An account already exists with this email using a different sign-in method. Sign in with your original method.",
  "auth/network-request-failed": "Network connection failed. Check your internet connection and try again.",
  "auth/user-token-expired": "Your session expired. Please sign in again.",
  "auth/id-token-expired": "Your session expired. Please sign in again.",
  "auth/session-expired-30d": "Your 30-day remembered session on this device has expired. Please sign in again.",
  "auth/requires-recent-login": "For security, please sign out and sign in again to complete this action.",
  "auth/timeout": "Authentication request timed out. Please try again.",
  "auth/internal-error": "Authentication service encountered an error. Please try again."
};

const FIRESTORE_ERROR_MAP = {
  "permission-denied": "Access denied by server security rules. Ensure you are signed in to your own account.",
  "unauthenticated": "Your session is no longer authenticated. Please sign in again.",
  "unavailable": "Database service is temporarily unavailable. Please try again shortly.",
  "already-exists": "That User ID is already reserved. Generating a fresh unique ID.",
  "aborted": "Concurrent update detected. Please try saving again.",
  "invalid-argument": "One or more fields failed server validation. Check your entries and try again."
};

export function getAuthErrorMessage(error, fallback = "Authentication failed. Please try again.") {
  if (error) {
    console.error("Equitty auth error:", error?.code || "unknown", error?.message || error);
  }
  const code = error?.code || "";
  if (code in AUTH_ERROR_MAP) {
    return AUTH_ERROR_MAP[code];
  }
  return fallback;
}

export function getFirestoreErrorMessage(error, fallback = "Unable to save changes. Please try again.") {
  if (error) {
    console.error("Equitty firestore error:", error?.code || "unknown", error?.message || error);
  }
  const code = (error?.code || "").replace("firestore/", "");
  if (code in FIRESTORE_ERROR_MAP) {
    return FIRESTORE_ERROR_MAP[code];
  }
  return fallback;
}
