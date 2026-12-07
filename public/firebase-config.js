import { initializeApp } from "https://www.gstatic.com/firebasejs/13.4.0/firebase-app.js";
import { getAnalytics, isSupported } from "https://www.gstatic.com/firebasejs/13.4.0/firebase-analytics.js";
import { connectFirestoreEmulator, getFirestore } from "https://www.gstatic.com/firebasejs/13.4.0/firebase-firestore.js";
import { connectAuthEmulator, getAuth } from "https://www.gstatic.com/firebasejs/13.4.0/firebase-auth.js";
import { DEV_CONFIG, isLocalhostOrigin } from "/dev-config.js";

// Web app Firebase configuration for project "equityy"
const firebaseConfig = {
  apiKey: "AIzaSyDaWrwkZ3nbKcIXVcF0XYJgR6qwI8HcEgs",
  authDomain: "equityy.firebaseapp.com",
  projectId: "equityy",
  storageBucket: "equityy.firebasestorage.app",
  messagingSenderId: "891144037800",
  appId: "1:891144037800:web:44445426dda30da592299d",
  measurementId: "G-3M24VM7VFQ"
};

export const app = initializeApp(firebaseConfig);
export const db = getFirestore(app);
export const auth = getAuth(app);

// Temporary local emulator hook (active only on localhost when enabled in dev-config.js or ?emulators=1)
const useEmulators =
  DEV_CONFIG.allowLocalhostDev &&
  isLocalhostOrigin() &&
  (DEV_CONFIG.useAuthAndFirestoreEmulators ||
    new URLSearchParams(window.location.search).get("emulators") === "1");

if (useEmulators) {
  connectAuthEmulator(auth, DEV_CONFIG.authEmulatorUrl, { disableWarnings: true });
  connectFirestoreEmulator(db, DEV_CONFIG.firestoreEmulatorHost, DEV_CONFIG.firestoreEmulatorPort);
}

export const analyticsPromise = useEmulators
  ? Promise.resolve(null)
  : isSupported()
      .then((supported) => (supported ? getAnalytics(app) : null))
      .catch(() => null);
