/**
 * Application-level AES-256-GCM Encryption Vault using Web Crypto API.
 * Encrypts sensitive customer identifiers (Aadhaar, PAN, Bank Account numbers)
 * before storing them in Firestore. Keys are derived in-memory via PBKDF2-SHA256
 * and are never persisted to localStorage, cookies, or Firestore.
 */

import {
  collection,
  doc,
  getDoc,
  getDocs,
  serverTimestamp,
  setDoc,
  writeBatch
} from "https://www.gstatic.com/firebasejs/13.4.0/firebase-firestore.js";
import { db } from "/firebase-config.js";

const VERIFIER_TEXT = "EQUITTY_VAULT_VERIFIER_V1";
const KDF_ITERATIONS = 250000;

let activeVaultUid = null;
let activeCryptoKey = null;
let cachedVaultConfig = null;
const decryptedCache = new Map();
const listeners = new Set();

function notifyVaultChange() {
  const state = getVaultStatus();
  for (const fn of listeners) {
    try {
      fn(state);
    } catch {
      // Ignore subscriber errors
    }
  }
}

export function subscribeVaultStatus(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

function bytesToBase64(bytes) {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}

function base64ToBytes(b64) {
  const binary = atob(b64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

async function deriveKey(passphrase, saltBytes, iterations = KDF_ITERATIONS) {
  const enc = new TextEncoder();
  const baseKey = await crypto.subtle.importKey(
    "raw",
    enc.encode(passphrase),
    "PBKDF2",
    false,
    ["deriveKey"]
  );
  return crypto.subtle.deriveKey(
    {
      name: "PBKDF2",
      salt: saltBytes,
      iterations,
      hash: "SHA-256"
    },
    baseKey,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"]
  );
}

async function encryptWithKey(key, plaintext) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const enc = new TextEncoder();
  const cipherBuffer = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv },
    key,
    enc.encode(String(plaintext))
  );
  return {
    iv: bytesToBase64(iv),
    ct: bytesToBase64(new Uint8Array(cipherBuffer)),
    v: 1
  };
}

async function decryptWithKey(key, blob) {
  if (!blob?.iv || !blob?.ct) return "";
  const iv = base64ToBytes(blob.iv);
  const ct = base64ToBytes(blob.ct);
  const plainBuffer = await crypto.subtle.decrypt(
    { name: "AES-GCM", iv },
    key,
    ct
  );
  return new TextDecoder().decode(plainBuffer);
}

export function getVaultStatus() {
  return {
    configured: Boolean(cachedVaultConfig),
    unlocked: Boolean(activeCryptoKey && activeVaultUid),
    uid: activeVaultUid
  };
}

export function isVaultUnlocked() {
  return Boolean(activeCryptoKey);
}

export function lockVault() {
  activeCryptoKey = null;
  activeVaultUid = null;
  decryptedCache.clear();
  notifyVaultChange();
}

export function resetVaultSession() {
  activeCryptoKey = null;
  activeVaultUid = null;
  cachedVaultConfig = null;
  decryptedCache.clear();
  notifyVaultChange();
}

export async function loadVaultConfig(uid) {
  if (!uid) {
    resetVaultSession();
    return null;
  }
  if (activeVaultUid && activeVaultUid !== uid) {
    lockVault();
  }
  const snap = await getDoc(doc(db, "users", uid, "vaultConfig", "encryption"));
  cachedVaultConfig = snap.exists() ? snap.data() : null;
  notifyVaultChange();
  return cachedVaultConfig;
}

export async function initializeVault(uid, passphrase) {
  if (!uid) throw new Error("Authentication required.");
  const pass = String(passphrase || "");
  if (pass.length < 8) {
    throw new Error("Encryption passphrase must be at least 8 characters.");
  }

  const salt = crypto.getRandomValues(new Uint8Array(16));
  const key = await deriveKey(pass, salt, KDF_ITERATIONS);
  const verifier = await encryptWithKey(key, VERIFIER_TEXT);

  const payload = {
    ownerUid: uid,
    salt: bytesToBase64(salt),
    verifierIv: verifier.iv,
    verifierCt: verifier.ct,
    kdfIterations: KDF_ITERATIONS,
    algorithm: "AES-GCM-256",
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp()
  };

  await setDoc(doc(db, "users", uid, "vaultConfig", "encryption"), payload);
  cachedVaultConfig = payload;
  activeCryptoKey = key;
  activeVaultUid = uid;
  notifyVaultChange();
}

export async function unlockVault(uid, passphrase) {
  if (!uid) throw new Error("Authentication required.");
  const cfg = cachedVaultConfig || (await loadVaultConfig(uid));
  if (!cfg) {
    throw new Error("Encryption vault has not been initialized yet.");
  }
  const saltBytes = base64ToBytes(cfg.salt);
  const key = await deriveKey(String(passphrase || ""), saltBytes, cfg.kdfIterations || KDF_ITERATIONS);

  try {
    const plain = await decryptWithKey(key, {
      iv: cfg.verifierIv,
      ct: cfg.verifierCt
    });
    if (plain !== VERIFIER_TEXT) {
      throw new Error("Invalid passphrase.");
    }
  } catch {
    throw new Error("Incorrect encryption vault passphrase.");
  }

  activeCryptoKey = key;
  activeVaultUid = uid;
  notifyVaultChange();
  return true;
}

function getBlobCacheKey(blob) {
  if (!blob?.iv || !blob?.ct) return "";
  return `${blob.iv}:${blob.ct}`;
}

export function getCachedDecryptedValue(blob) {
  if (!activeCryptoKey) return null;
  const key = getBlobCacheKey(blob);
  if (!key || !decryptedCache.has(key)) return null;
  return decryptedCache.get(key);
}

export async function encryptSensitiveValue(plaintext) {
  const clean = String(plaintext || "").trim();
  if (!clean) return null;
  if (!activeCryptoKey) {
    throw new Error("Unlock your Encryption Vault before saving sensitive identifiers.");
  }
  return encryptWithKey(activeCryptoKey, clean);
}

export async function decryptSensitiveValue(blob) {
  if (!blob) return "";
  if (!activeCryptoKey) {
    throw new Error("Unlock your Encryption Vault to reveal sensitive identifiers.");
  }
  const cacheKey = getBlobCacheKey(blob);
  if (cacheKey && decryptedCache.has(cacheKey)) {
    return decryptedCache.get(cacheKey);
  }
  const plain = await decryptWithKey(activeCryptoKey, blob);
  if (cacheKey) {
    decryptedCache.set(cacheKey, plain);
  }
  return plain;
}

export async function warmVaultCacheForState(state) {
  if (!activeCryptoKey || !state) return;
  const blobs = [];
  for (const c of state.customers || []) {
    if (c.aadhaarEnc) blobs.push(c.aadhaarEnc);
    if (c.panEnc) blobs.push(c.panEnc);
  }
  for (const b of state.bankAccounts || []) {
    if (b.accountNumberEnc) blobs.push(b.accountNumberEnc);
  }
  for (const p of state.passwords || []) {
    if (p.passwordEnc) blobs.push(p.passwordEnc);
    if (p.tpinEnc) blobs.push(p.tpinEnc);
  }
  const pending = blobs.filter((blob) => {
    const key = getBlobCacheKey(blob);
    return key && !decryptedCache.has(key);
  });
  if (!pending.length) return false;
  await Promise.all(pending.map((blob) => decryptSensitiveValue(blob).catch(() => "")));
  return true;
}

export async function changeVaultPassphrase(uid, { currentPassphrase = "", newPassphrase = "" }) {
  if (!uid) throw new Error("Authentication required.");
  const nextPass = String(newPassphrase || "");
  if (nextPass.length < 8) {
    throw new Error("New vault password must be at least 8 characters.");
  }

  const cfg = cachedVaultConfig || (await loadVaultConfig(uid));
  if (!cfg) {
    throw new Error("Encryption vault has not been initialized yet.");
  }

  if (!activeCryptoKey || activeVaultUid !== uid) {
    if (!currentPassphrase) {
      throw new Error("Enter your current vault password or unlock the vault first.");
    }
    await unlockVault(uid, currentPassphrase);
  }

  const oldKey = activeCryptoKey;
  const [custSnap, bankSnap, passSnap] = await Promise.all([
    getDocs(collection(db, "users", uid, "customers")),
    getDocs(collection(db, "users", uid, "bankAccounts")),
    getDocs(collection(db, "users", uid, "passwords"))
  ]);

  const decryptedCustomers = [];
  for (const d of custSnap.docs) {
    const data = d.data();
    const aadhaarPlain = data.aadhaarEnc ? await decryptWithKey(oldKey, data.aadhaarEnc) : null;
    const panPlain = data.panEnc ? await decryptWithKey(oldKey, data.panEnc) : null;
    if (aadhaarPlain !== null || panPlain !== null) {
      decryptedCustomers.push({ ref: d.ref, aadhaarPlain, panPlain });
    }
  }

  const decryptedBanks = [];
  for (const d of bankSnap.docs) {
    const data = d.data();
    if (data.accountNumberEnc) {
      const acctPlain = await decryptWithKey(oldKey, data.accountNumberEnc);
      decryptedBanks.push({ ref: d.ref, acctPlain });
    }
  }

  const decryptedPasswords = [];
  for (const d of passSnap.docs) {
    const data = d.data();
    const passwordPlain = data.passwordEnc ? await decryptWithKey(oldKey, data.passwordEnc) : null;
    const tpinPlain = data.tpinEnc ? await decryptWithKey(oldKey, data.tpinEnc) : null;
    if (passwordPlain !== null || tpinPlain !== null) {
      decryptedPasswords.push({ ref: d.ref, passwordPlain, tpinPlain });
    }
  }

  const newSalt = crypto.getRandomValues(new Uint8Array(16));
  const newKey = await deriveKey(nextPass, newSalt, KDF_ITERATIONS);
  const newVerifier = await encryptWithKey(newKey, VERIFIER_TEXT);
  const newSaltB64 = bytesToBase64(newSalt);

  const updates = [
    {
      ref: doc(db, "users", uid, "vaultConfig", "encryption"),
      data: {
        salt: newSaltB64,
        verifierIv: newVerifier.iv,
        verifierCt: newVerifier.ct,
        kdfIterations: KDF_ITERATIONS,
        algorithm: "AES-GCM-256",
        updatedAt: serverTimestamp()
      }
    }
  ];

  for (const item of decryptedCustomers) {
    const patch = { updatedAt: serverTimestamp() };
    if (item.aadhaarPlain !== null) patch.aadhaarEnc = await encryptWithKey(newKey, item.aadhaarPlain);
    if (item.panPlain !== null) patch.panEnc = await encryptWithKey(newKey, item.panPlain);
    updates.push({ ref: item.ref, data: patch });
  }

  for (const item of decryptedBanks) {
    updates.push({
      ref: item.ref,
      data: {
        accountNumberEnc: await encryptWithKey(newKey, item.acctPlain),
        updatedAt: serverTimestamp()
      }
    });
  }

  for (const item of decryptedPasswords) {
    const patch = { updatedAt: serverTimestamp() };
    if (item.passwordPlain !== null) patch.passwordEnc = await encryptWithKey(newKey, item.passwordPlain);
    if (item.tpinPlain !== null) patch.tpinEnc = await encryptWithKey(newKey, item.tpinPlain);
    updates.push({ ref: item.ref, data: patch });
  }

  const CHUNK_SIZE = 400;
  for (let i = 0; i < updates.length; i += CHUNK_SIZE) {
    const batch = writeBatch(db);
    for (const op of updates.slice(i, i + CHUNK_SIZE)) {
      batch.update(op.ref, op.data);
    }
    await batch.commit();
  }

  cachedVaultConfig = {
    ...cfg,
    salt: newSaltB64,
    verifierIv: newVerifier.iv,
    verifierCt: newVerifier.ct,
    kdfIterations: KDF_ITERATIONS,
    algorithm: "AES-GCM-256"
  };
  activeCryptoKey = newKey;
  activeVaultUid = uid;
  decryptedCache.clear();
  notifyVaultChange();
}

// Display masking helpers (safe to render in tables and summaries without decryption)
export function maskAadhaar(raw) {
  const digits = String(raw || "").replace(/\D/g, "");
  if (digits.length < 4) return "";
  return `XXXX-XXXX-${digits.slice(-4)}`;
}

export function maskPan(raw) {
  const clean = String(raw || "").trim().toUpperCase().replace(/\s+/g, "");
  if (clean.length !== 10) return clean ? `${clean.slice(0, 2)}XXXXX${clean.slice(-1)}` : "";
  return `${clean.slice(0, 3)}XX${clean.slice(5, 9)}${clean.slice(9)}`;
}

export function maskBankAccount(raw) {
  const clean = String(raw || "").trim().replace(/\s+/g, "");
  if (!clean) return "";
  if (clean.length <= 4) return `XXXX${clean}`;
  return `${"X".repeat(Math.min(clean.length - 4, 8))}${clean.slice(-4)}`;
}
