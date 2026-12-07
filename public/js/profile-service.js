/**
 * Firestore user profile service.
 * Enforces multi-user ownership via auth.currentUser.uid and atomic unique User ID reservation.
 */

import {
  doc,
  getDoc,
  onSnapshot,
  runTransaction,
  serverTimestamp,
  setDoc,
  updateDoc
} from "https://www.gstatic.com/firebasejs/13.4.0/firebase-firestore.js";
import { updateProfile } from "https://www.gstatic.com/firebasejs/13.4.0/firebase-auth.js";
import { db } from "/firebase-config.js";
import { isAdminUser } from "/js/auth-service.js";
import { isValidAccountId, isValidHttpsUrl } from "/js/validation.js";

const ID_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

function createRandomAccountId() {
  const bytes = new Uint8Array(8);
  crypto.getRandomValues(bytes);
  let suffix = "";
  for (let i = 0; i < bytes.length; i += 1) {
    suffix += ID_ALPHABET[bytes[i] % ID_ALPHABET.length];
  }
  return `EQ-${suffix}`;
}

export function detectTimezone() {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  } catch {
    return "UTC";
  }
}

export function resolveAuthProviderId(user) {
  const providers = user?.providerData || [];
  if (providers.some((p) => p.providerId === "google.com")) {
    return "google.com";
  }
  return "password";
}

export async function generateUniqueAccountId(maxAttempts = 6) {
  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    const candidate = createRandomAccountId();
    try {
      const snap = await getDoc(doc(db, "accountIds", candidate));
      if (!snap.exists()) {
        return candidate;
      }
    } catch {
      return candidate;
    }
  }
  throw new Error("Could not generate a unique User ID. Please try again.");
}

export async function getUserProfile(uid) {
  if (!uid) return null;
  const snap = await getDoc(doc(db, "users", uid));
  if (!snap.exists()) return null;
  return { id: snap.id, ...snap.data() };
}

export function subscribeUserProfile(uid, onData, onError) {
  if (!uid) return () => {};
  const userRef = doc(db, "users", uid);
  return onSnapshot(
    userRef,
    (snap) => {
      onData(snap.exists() ? { id: snap.id, ...snap.data() } : null);
    },
    onError
  );
}

export async function completeUserProfile(user, input) {
  if (!user?.uid) {
    throw new Error("No authenticated user session found.");
  }

  const accountId = String(input.accountId || "").trim().toUpperCase();
  const fullName = String(input.fullName || "").trim();
  const displayName = String(input.displayName || "").trim();
  const email = String(user.email || input.email || "").trim().toLowerCase();
  const age = Number(input.age);
  const dateOfBirth = input.dateOfBirth ? String(input.dateOfBirth).trim() : null;
  const photoURL = String(input.photoURL || "").trim();
  const timezone = String(input.timezone || detectTimezone()).trim().slice(0, 64) || "UTC";
  const authProvider = resolveAuthProviderId(user);

  if (!isValidAccountId(accountId)) {
    throw new Error("Invalid User ID format. Generate a new User ID and try again.");
  }
  if (!fullName || fullName.length < 2 || fullName.length > 100) {
    throw new Error("Full name must be between 2 and 100 characters.");
  }
  if (!displayName || displayName.length < 2 || displayName.length > 50) {
    throw new Error("Display name must be between 2 and 50 characters.");
  }
  if (!Number.isInteger(age) || age < 13 || age > 120) {
    throw new Error("Age must be a whole number between 13 and 120.");
  }
  if (photoURL && !isValidHttpsUrl(photoURL)) {
    throw new Error("Profile picture must be a valid https:// URL.");
  }

  const userRef = doc(db, "users", user.uid);
  const accountIdRef = doc(db, "accountIds", accountId);

  await runTransaction(db, async (transaction) => {
    const existingProfile = await transaction.get(userRef);
    if (existingProfile.exists() && existingProfile.data()?.profileCompleted === true) {
      throw new Error("Profile setup has already been completed for this account.");
    }

    const existingAccountId = await transaction.get(accountIdRef);
    if (existingAccountId.exists()) {
      const err = new Error("This User ID is already taken.");
      err.code = "firestore/already-exists";
      throw err;
    }

    transaction.set(accountIdRef, {
      ownerUid: user.uid,
      createdAt: serverTimestamp()
    });

    transaction.set(userRef, {
      uid: user.uid,
      accountId,
      fullName,
      displayName,
      email,
      emailVerified: Boolean(user.emailVerified),
      age,
      dateOfBirth,
      photoURL,
      timezone,
      authProvider,
      role: "member",
      profileCompleted: true,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp()
    });
  });

  try {
    await updateProfile(user, {
      displayName,
      photoURL: photoURL || null
    });
  } catch {
    // Non-fatal: Firestore profile is authoritative
  }

  const savedProfile = await getUserProfile(user.uid);
  await syncUserDirectoryEntry(user, savedProfile).catch(() => {});
  return savedProfile;
}

export function maskEmailForDirectory(email) {
  const clean = String(email || "").trim().toLowerCase();
  const at = clean.indexOf("@");
  if (at <= 0) return "hidden";
  const local = clean.slice(0, at);
  const domain = clean.slice(at + 1);
  const prefix = local.slice(0, Math.min(2, local.length));
  return `${prefix}***@${domain}`;
}

export async function syncUserDirectoryEntry(user, profile) {
  if (!user?.uid || !profile?.accountId) return;
  const dirRef = doc(db, "userDirectory", user.uid);
  const existing = await getDoc(dirRef).catch(() => null);
  const role = isAdminUser(user) ? "admin" : "member";

  const payload = {
    uid: user.uid,
    accountId: profile.accountId,
    displayName: String(profile.displayName || user.displayName || "Member").slice(0, 50),
    maskedEmail: maskEmailForDirectory(profile.email || user.email),
    authProvider: profile.authProvider || resolveAuthProviderId(user),
    emailVerified: Boolean(user.emailVerified),
    profileCompleted: Boolean(profile.profileCompleted),
    role,
    timezone: String(profile.timezone || detectTimezone()).slice(0, 64),
    lastActiveAt: serverTimestamp()
  };

  if (existing && existing.exists()) {
    await updateDoc(dirRef, payload);
  } else {
    await setDoc(dirRef, {
      ...payload,
      createdAt: serverTimestamp()
    });
  }
}

export async function updateEditableProfile(user, updates) {
  if (!user?.uid) {
    throw new Error("No authenticated user session found.");
  }

  const displayName = String(updates.displayName || "").trim();
  const photoURL = String(updates.photoURL || "").trim();
  const timezone = String(updates.timezone || detectTimezone()).trim().slice(0, 64) || "UTC";

  if (!displayName || displayName.length < 2 || displayName.length > 50) {
    throw new Error("Display name must be between 2 and 50 characters.");
  }
  if (photoURL && !isValidHttpsUrl(photoURL)) {
    throw new Error("Profile picture must be a valid https:// URL.");
  }

  const userRef = doc(db, "users", user.uid);
  await updateDoc(userRef, {
    displayName,
    photoURL,
    timezone,
    emailVerified: Boolean(user.emailVerified),
    updatedAt: serverTimestamp()
  });

  try {
    await updateProfile(user, {
      displayName,
      photoURL: photoURL || null
    });
  } catch {
    // Non-fatal: Firestore profile is authoritative
  }

  const updated = await getUserProfile(user.uid);
  await syncUserDirectoryEntry(user, updated).catch(() => {});
}
