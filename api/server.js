/**
 * Equitty REST API v1 Adapter (Zero-Dependency Web Crypto / Node Service Account Client + Local HTTP Adapter).
 * Connects `api/v1-router.js` to Cloud Firestore via Service Account JWT OAuth OR Firebase Emulator.
 */

import crypto from "node:crypto";
import http from "node:http";
import { createApiRouter, SlidingWindowRateLimiter } from "./v1-router.js";

function base64Url(input) {
  return Buffer.from(input)
    .toString("base64")
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
}

function decodeFirestoreValue(val) {
  if (!val || typeof val !== "object") return null;
  if ("stringValue" in val) return val.stringValue;
  if ("integerValue" in val) return Number(val.integerValue);
  if ("doubleValue" in val) return Number(val.doubleValue);
  if ("booleanValue" in val) return Boolean(val.booleanValue);
  if ("timestampValue" in val) return val.timestampValue;
  if ("nullValue" in val) return null;
  if ("arrayValue" in val) return (val.arrayValue.values || []).map(decodeFirestoreValue);
  if ("mapValue" in val) return decodeFirestoreFields(val.mapValue.fields || {});
  return null;
}

function decodeFirestoreFields(fields = {}) {
  const out = {};
  for (const [k, v] of Object.entries(fields)) {
    out[k] = decodeFirestoreValue(v);
  }
  return out;
}

async function getServiceAccountAccessToken(serviceAccount) {
  const now = Math.floor(Date.now() / 1000);
  const header = base64Url(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const claim = base64Url(
    JSON.stringify({
      iss: serviceAccount.client_email,
      scope: "https://www.googleapis.com/auth/datastore",
      aud: "https://oauth2.googleapis.com/token",
      exp: now + 3600,
      iat: now
    })
  );

  const signer = crypto.createSign("RSA-SHA256");
  signer.update(`${header}.${claim}`);
  const signature = base64Url(signer.sign(serviceAccount.private_key));
  const assertion = `${header}.${claim}.${signature}`;

  const tokenResp = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
      assertion
    })
  });
  const tokenJson = await tokenResp.json();
  if (!tokenResp.ok || !tokenJson.access_token) {
    throw new Error(tokenJson.error_description || "Failed to obtain Google OAuth access token.");
  }
  return { accessToken: tokenJson.access_token, expiresAt: Date.now() + 3300_000 };
}

export function createFirestoreRestStore({ projectId = "equityy", serviceAccount = null, emulatorHost = "" } = {}) {
  let cachedAuth = null;

  async function getHeaders() {
    if (emulatorHost) {
      return { Authorization: "Bearer owner", "Content-Type": "application/json" };
    }
    if (!serviceAccount) {
      throw new Error("FIREBASE_SERVICE_ACCOUNT JSON or FIRESTORE_EMULATOR_HOST is required to run the API gateway.");
    }
    if (!cachedAuth || Date.now() >= cachedAuth.expiresAt) {
      cachedAuth = await getServiceAccountAccessToken(serviceAccount);
    }
    return { Authorization: `Bearer ${cachedAuth.accessToken}`, "Content-Type": "application/json" };
  }

  const baseDocsUrl = emulatorHost
    ? `http://${emulatorHost}/v1/projects/${projectId}/databases/(default)/documents`
    : `https://firestore.googleapis.com/v1/projects/${projectId}/databases/(default)/documents`;

  async function runQuery(structuredQuery) {
    const headers = await getHeaders();
    const res = await fetch(`${baseDocsUrl}:runQuery`, {
      method: "POST",
      headers,
      body: JSON.stringify({ structuredQuery })
    });
    if (!res.ok) return [];
    const rows = await res.json();
    return rows
      .filter((r) => r.document)
      .map((r) => {
        const parts = r.document.name.split("/");
        return {
          id: parts[parts.length - 1],
          _path: r.document.name,
          ...decodeFirestoreFields(r.document.fields)
        };
      });
  }

  async function listCollection(uid, col) {
    const headers = await getHeaders();
    const res = await fetch(`${baseDocsUrl}/users/${uid}/${col}?pageSize=300`, { headers });
    if (!res.ok) return [];
    const json = await res.json();
    return (json.documents || []).map((doc) => ({
      id: doc.name.split("/").pop(),
      ...decodeFirestoreFields(doc.fields)
    }));
  }

  async function getDoc(path) {
    const headers = await getHeaders();
    const res = await fetch(`${baseDocsUrl}/${path}`, { headers });
    if (!res.ok) return null;
    const doc = await res.json();
    return { id: doc.name.split("/").pop(), ...decodeFirestoreFields(doc.fields) };
  }

  return {
    async findApiKeyByHash(keyHash) {
      const matches = await runQuery({
        from: [{ collectionId: "apiKeys", allDescendants: true }],
        where: {
          fieldFilter: {
            field: { fieldPath: "keyHash" },
            op: "EQUAL",
            value: { stringValue: keyHash }
          }
        },
        limit: 1
      });
      if (!matches.length) return null;
      const item = matches[0];
      if (!item.ownerUid && item._path) {
        const segs = item._path.split("/");
        const uIdx = segs.indexOf("users");
        if (uIdx !== -1 && segs[uIdx + 1]) item.ownerUid = segs[uIdx + 1];
      }
      return item;
    },

    async recordKeyUsage(uid, keyId) {
      const headers = await getHeaders();
      const existing = await getDoc(`users/${uid}/apiKeys/${keyId}`);
      const nextCount = Number(existing?.requestCount || 0) + 1;
      await fetch(`${baseDocsUrl}/users/${uid}/apiKeys/${keyId}?updateMask.fieldPaths=requestCount&updateMask.fieldPaths=lastUsedAt`, {
        method: "PATCH",
        headers,
        body: JSON.stringify({
          fields: {
            requestCount: { integerValue: String(nextCount) },
            lastUsedAt: { timestampValue: new Date().toISOString() }
          }
        })
      }).catch(() => {});
    },

    async loadUserPortfolio(uid) {
      const [
        profile,
        preferences,
        customers,
        bankAccounts,
        tradingAccounts,
        ipos,
        ipoApplications,
        ipoTransactions,
        ipoRefunds,
        tradingLedger,
        fixedDeposits,
        mutualFunds
      ] = await Promise.all([
        getDoc(`users/${uid}`),
        getDoc(`users/${uid}/settings/preferences`),
        listCollection(uid, "customers"),
        listCollection(uid, "bankAccounts"),
        listCollection(uid, "tradingAccounts"),
        listCollection(uid, "ipos"),
        listCollection(uid, "ipoApplications"),
        listCollection(uid, "ipoTransactions"),
        listCollection(uid, "ipoRefunds"),
        listCollection(uid, "tradingLedger"),
        listCollection(uid, "fixedDeposits"),
        listCollection(uid, "mutualFunds")
      ]);

      return {
        profile: profile || {},
        preferences: preferences || {},
        customers,
        bankAccounts,
        tradingAccounts,
        ipos,
        ipoApplications,
        ipoTransactions,
        ipoRefunds,
        tradingLedger,
        fixedDeposits,
        mutualFunds
      };
    }
  };
}

export function startLocalApiServer({ port = Number(process.env.PORT || 8787), store } = {}) {
  const activeStore =
    store ||
    createFirestoreRestStore({
      projectId: process.env.FIREBASE_PROJECT_ID || "equityy",
      emulatorHost: process.env.FIRESTORE_EMULATOR_HOST || "",
      serviceAccount: process.env.FIREBASE_SERVICE_ACCOUNT
        ? JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT)
        : null
    });

  const router = createApiRouter({
    store: activeStore,
    rateLimiter: new SlidingWindowRateLimiter()
  });

  const server = http.createServer(async (req, res) => {
    const resObj = await router({
      method: req.method,
      url: req.url,
      headers: req.headers
    });
    res.writeHead(resObj.status, resObj.headers);
    if (req.method === "HEAD" || resObj.status === 204) {
      res.end();
    } else {
      res.end(JSON.stringify(resObj.body));
    }
  });

  return server.listen(port);
}
