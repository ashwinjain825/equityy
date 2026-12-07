/**
 * Temporary Localhost Development Configuration
 *
 * Set `allowLocalhostDev` to `false` (and remove localhost redirect URIs from
 * `firebase.json` + Firebase Console Authorized Domains) before production lockdown.
 */

export const DEV_CONFIG = {
  allowLocalhostDev: true,
  useAuthAndFirestoreEmulators: false,
  authEmulatorUrl: "http://127.0.0.1:9099",
  firestoreEmulatorHost: "127.0.0.1",
  firestoreEmulatorPort: 8080
};

export function isLocalhostOrigin() {
  const host = window.location.hostname;
  return host === "localhost" || host === "127.0.0.1" || host === "[::1]";
}
