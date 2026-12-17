/**
 * Client-Side API Key Lifecycle Service.
 * Generates cryptographically secure `eqt_live_...` tokens, computes SHA-256 hashes
 * in browser memory, enforces the 10 active-key per-user quota atomically in Firestore,
 * and ensures plaintext API secrets are never persisted or logged.
 */

import {
  collection,
  doc,
  getDocs,
  query,
  runTransaction,
  serverTimestamp,
  updateDoc,
  where
} from "https://www.gstatic.com/firebasejs/13.4.0/firebase-firestore.js";
import { auth, db } from "/firebase-config.js";
import { recordAuditEvent } from "/js/services/audit-service.js";

export const MAX_ACTIVE_API_KEYS = 10;
export const API_KEY_PREFIX = "eqt_live_";

function requireOwnerUid() {
  const uid = auth.currentUser?.uid;
  if (!uid) {
    throw new Error("Authentication required. Please sign in again.");
  }
  return uid;
}

function toBase64Url(bytes) {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export async function hashApiSecret(secret) {
  if (!globalThis.crypto?.subtle) {
    throw new Error("Web Crypto API is unavailable in this browser context.");
  }
  const encoded = new TextEncoder().encode(String(secret || ""));
  const digest = await crypto.subtle.digest("SHA-256", encoded);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}

export async function generateApiKeyMaterial() {
  if (!globalThis.crypto?.getRandomValues) {
    throw new Error("Cryptographic RNG is unavailable in this browser context.");
  }
  const randomBytes = new Uint8Array(24);
  crypto.getRandomValues(randomBytes);
  const secret = `${API_KEY_PREFIX}${toBase64Url(randomBytes)}`;
  const keyPrefix = secret.slice(0, API_KEY_PREFIX.length + 8);
  const keyHash = await hashApiSecret(secret);
  return { secret, keyPrefix, keyHash };
}

export function maskApiKeyPrefix(keyPrefix) {
  const prefix = String(keyPrefix || API_KEY_PREFIX);
  return `${prefix}••••••••••••••••`;
}

export async function createUserApiKey(rawName) {
  const uid = requireOwnerUid();
  const name = String(rawName || "").trim();
  if (!name || name.length > 60) {
    throw new Error("API key name must be between 1 and 60 characters.");
  }

  const keysCol = collection(db, "users", uid, "apiKeys");
  const activeSnapshot = await getDocs(query(keysCol, where("status", "==", "active")));
  const fallbackActiveCount = activeSnapshot.size;

  const { secret, keyPrefix, keyHash } = await generateApiKeyMaterial();
  const quotaRef = doc(db, "users", uid, "apiKeyMeta", "quota");
  const newKeyRef = doc(keysCol);

  await runTransaction(db, async (tx) => {
    const quotaSnap = await tx.get(quotaRef);
    const currentActive = quotaSnap.exists()
      ? Number(quotaSnap.data().activeCount ?? fallbackActiveCount)
      : fallbackActiveCount;
    const currentTotal = quotaSnap.exists()
      ? Number(quotaSnap.data().totalIssued ?? currentActive)
      : currentActive;

    if (currentActive >= MAX_ACTIVE_API_KEYS) {
      throw new Error(`Maximum limit of ${MAX_ACTIVE_API_KEYS} active API keys reached. Revoke an existing key first.`);
    }

    tx.set(quotaRef, {
      ownerUid: uid,
      activeCount: currentActive + 1,
      totalIssued: currentTotal + 1,
      updatedAt: serverTimestamp()
    });

    tx.set(newKeyRef, {
      ownerUid: uid,
      name,
      keyPrefix,
      keyHash,
      status: "active",
      requestCount: 0,
      lastUsedAt: null,
      revokedAt: null,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp()
    });
  });

  await recordAuditEvent("API_KEY_CREATED", "apiKey", newKeyRef.id, `Created API key "${name}" (${keyPrefix}...)`);
  return {
    id: newKeyRef.id,
    name,
    keyPrefix,
    secret
  };
}

export async function renameUserApiKey(keyId, rawName) {
  const uid = requireOwnerUid();
  if (!keyId) throw new Error("API key ID is required.");
  const name = String(rawName || "").trim();
  if (!name || name.length > 60) {
    throw new Error("API key name must be between 1 and 60 characters.");
  }

  await updateDoc(doc(db, "users", uid, "apiKeys", keyId), {
    name,
    updatedAt: serverTimestamp()
  });

  await recordAuditEvent("API_KEY_RENAMED", "apiKey", keyId, `Renamed API key to "${name}"`);
}

export async function revokeUserApiKey(keyId) {
  const uid = requireOwnerUid();
  if (!keyId) throw new Error("API key ID is required.");

  const keysCol = collection(db, "users", uid, "apiKeys");
  const activeSnapshot = await getDocs(query(keysCol, where("status", "==", "active")));
  const fallbackActiveCount = activeSnapshot.size;

  const keyRef = doc(db, "users", uid, "apiKeys", keyId);
  const quotaRef = doc(db, "users", uid, "apiKeyMeta", "quota");

  let keySummary = keyId;

  await runTransaction(db, async (tx) => {
    const keySnap = await tx.get(keyRef);
    const quotaSnap = await tx.get(quotaRef);
    if (!keySnap.exists()) {
      throw new Error("API key record was not found.");
    }
    const keyData = keySnap.data();
    keySummary = `${keyData.name} (${keyData.keyPrefix}...)`;

    if (keyData.status === "revoked") {
      throw new Error("This API key has already been revoked.");
    }

    const currentActive = quotaSnap.exists()
      ? Number(quotaSnap.data().activeCount ?? fallbackActiveCount)
      : fallbackActiveCount;
    const currentTotal = quotaSnap.exists()
      ? Number(quotaSnap.data().totalIssued ?? currentActive)
      : currentActive;

    tx.update(keyRef, {
      status: "revoked",
      revokedAt: serverTimestamp(),
      updatedAt: serverTimestamp()
    });

    tx.set(quotaRef, {
      ownerUid: uid,
      activeCount: Math.max(0, currentActive - 1),
      totalIssued: currentTotal,
      updatedAt: serverTimestamp()
    });
  });

  await recordAuditEvent("API_KEY_REVOKED", "apiKey", keyId, `Revoked API key ${keySummary}`);
}
