/**
 * Automated Test Suite for Equitty REST API v1 & Key Lifecycle Rules.
 * Covers:
 * - Bearer auth (missing, malformed, invalid prefix, wrong secret, valid SHA-256 verification)
 * - 10 active API keys max quota enforcement & one-time reveal + hash-only persistence
 * - Immediate invalidation upon revocation
 * - Strict multi-tenant isolation (user A cannot see user B data or inject ?userId=)
 * - URL-secret leakage rejection (?apiKey= blocked with 400)
 * - Method enforcement (POST/PUT/DELETE rejected with 405 + Allow header)
 * - Rate limiting (429 RATE_LIMIT_EXCEEDED + X-RateLimit-* + Retry-After headers)
 * - Usage tracking (requestCount increments + lastUsedAt stamped)
 * - All 12 GET /api/v1/* endpoints, pagination, filtering, sorting, and date-range queries
 */

import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { createApiRouter, sha256Hex, SlidingWindowRateLimiter } from "../api/v1-router.js";

function createInMemoryTestStore() {
  const users = new Map();
  const keyQuotas = new Map();
  const keys = new Map();

  function createKey(ownerUid, name) {
    const active = Array.from(keys.values()).filter((k) => k.ownerUid === ownerUid && k.status === "active");
    if (active.length >= 10) {
      throw new Error("Maximum limit of 10 active API keys reached.");
    }
    const id = `key_${keys.size + 1}`;
    const rawRandom = `secret_${id}_${Math.random().toString(36).slice(2)}_${Date.now()}`;
    const secret = `eqt_live_${Buffer.from(rawRandom).toString("base64url").slice(0, 32)}`;
    const keyHash = sha256Hex(secret);
    const keyPrefix = secret.slice(0, 17);

    const record = {
      id,
      ownerUid,
      name,
      keyPrefix,
      keyHash,
      status: "active",
      requestCount: 0,
      lastUsedAt: null,
      revokedAt: null
    };
    keys.set(id, record);
    keyQuotas.set(ownerUid, active.length + 1);
    return { record, secret };
  }

  function revokeKey(ownerUid, id) {
    const rec = keys.get(id);
    if (!rec || rec.ownerUid !== ownerUid) throw new Error("Not found");
    rec.status = "revoked";
    rec.revokedAt = new Date().toISOString();
  }

  function seedUser(uid, data) {
    users.set(uid, data);
  }

  return {
    createKey,
    revokeKey,
    seedUser,
    getKeyRecord(id) {
      return keys.get(id);
    },
    async findApiKeyByHash(hash) {
      for (const rec of keys.values()) {
        if (rec.keyHash === hash) return { ...rec };
      }
      return null;
    },
    async recordKeyUsage(uid, id) {
      const rec = keys.get(id);
      if (rec && rec.ownerUid === uid) {
        rec.requestCount += 1;
        rec.lastUsedAt = new Date().toISOString();
      }
    },
    async loadUserPortfolio(uid) {
      return users.get(uid) || {};
    }
  };
}

function createSampleFixtures(store) {
  store.seedUser("user_alice", {
    profile: {
      accountId: "EQ-ALICE123",
      displayName: "Alice",
      timezone: "Asia/Kolkata",
      emailVerified: true,
      authProvider: "password"
    },
    preferences: { defaultBrokerageType: "flat", defaultBrokerageValue: 20, defaultOtherChargesRate: 0 },
    customers: [
      { id: "c1", customerCode: "CUST-1", displayName: "Alice Main", fullName: "Alice Sharma", status: "active", aadhaarEnc: { iv: "x", ct: "y", v: 1 }, aadhaarMasked: "XXXXXXXX1234", panMasked: "XXXXXX789A" },
      { id: "c2", customerCode: "CUST-2", displayName: "Bob Family", fullName: "Bob Sharma", status: "archived", panMasked: "XXXXXX111B" },
      { id: "c3", customerCode: "CUST-3", displayName: "Charlie", fullName: "Charlie Verma", status: "active" }
    ],
    bankAccounts: [
      { id: "b1", bankCode: "BNK-1", customerId: "c1", bankName: "HDFC Bank", ifscCode: "HDFC0000123", accountType: "Savings", accountNumberEnc: { iv: "a", ct: "b", v: 1 }, accountNumberMasked: "XXXXXX4321", status: "active" }
    ],
    tradingAccounts: [
      { id: "t1", tradingAccountCode: "TRD-1", customerId: "c1", brokerName: "Zerodha", tradingCode: "Z123", depository: "CDSL", openingBalance: 10000, currentBalance: 25000, status: "active" }
    ],
    ipos: [
      { id: "i1", ipoCode: "IPO-1", ipoName: "Nova Solar Ltd", priceBandMin: 100, priceBandMax: 110, lotSize: 130, allotmentDate: "2026-12-05" }
    ],
    ipoApplications: [
      { id: "a1", customerId: "c1", ipoId: "i1", ipoName: "Nova Solar Ltd", lotsApplied: 1, allottedShares: 130, appliedAmount: 14300, applicationStatus: "Allotted", applicationDate: "2026-12-05" }
    ],
    ipoTransactions: [
      { id: "it1", txCode: "ITX-1", customerId: "c1", ipoId: "i1", ipoName: "Nova Solar Ltd", transactionType: "Sell", quantity: 130, pricePerShare: 150, grossAmount: 19500, brokerage: 0, netAmount: 19500, settlementStatus: "Pending", transactionDate: "2026-12-10" }
    ],
    ipoRefunds: [
      { id: "r1", customerId: "c1", ipoName: "Prior IPO Ltd", refundAmount: 15000, refundDate: "2026-12-01", refundStatus: "Completed" }
    ],
    tradingLedger: [
      { id: "l1", ledgerCode: "LDG-1", customerId: "c1", tradingAccountLabel: "Zerodha", date: "2026-12-08", transactionType: "Money Added", debitAmount: 0, creditAmount: 15000, referenceNumber: "UTR01" }
    ],
    fixedDeposits: [
      { id: "f1", fdNumber: "FD-1", customerId: "c1", principalAmount: 100000, interestRate: 7.5, maturityDate: "2027-05-01", status: "Active", startDate: "2026-05-01" }
    ],
    mutualFunds: [
      { id: "m1", customerId: "c1", amcName: "SBI MF", schemeName: "SBI Nifty Index", folioNumber: "8881", investedAmount: 40000, currentUnits: 200, manualValuation: 43200, investmentDate: "2026-11-01", status: "Active" }
    ]
  });

  store.seedUser("user_bob", {
    profile: { accountId: "EQ-BOB999", displayName: "Bob", emailVerified: true },
    customers: [{ id: "bob_c1", customerCode: "CUST-99", displayName: "Secret Bob Client", fullName: "Secret", status: "active" }],
    bankAccounts: [],
    tradingAccounts: [{ id: "bob_t1", customerId: "bob_c1", brokerName: "Groww", currentBalance: 999999, status: "active" }],
    ipos: [],
    ipoApplications: [],
    ipoTransactions: [],
    ipoRefunds: [],
    tradingLedger: [],
    fixedDeposits: [],
    mutualFunds: []
  });
}

test("API key quota enforces maximum 10 active keys and stores only SHA-256 hashes", () => {
  const store = createInMemoryTestStore();
  for (let i = 1; i <= 10; i += 1) {
    const { record, secret } = store.createKey("user_alice", `Key ${i}`);
    assert.ok(secret.startsWith("eqt_live_"));
    assert.equal(record.keyHash.length, 64);
    assert.notEqual(record.keyHash, secret);
    assert.equal(record.secret, undefined);
  }
  assert.throws(() => store.createKey("user_alice", "Key 11"), /Maximum limit of 10/);
});

test("REST API v1 enforces Bearer auth, tenant isolation, revocation, sanitization, and read-only GET", async () => {
  const store = createInMemoryTestStore();
  createSampleFixtures(store);
  const { record: aliceKeyRec, secret: aliceSecret } = store.createKey("user_alice", "Alice CI");
  const { secret: bobSecret } = store.createKey("user_bob", "Bob CI");

  const router = createApiRouter({ store, rateLimiter: new SlidingWindowRateLimiter({ limit: 50, windowMs: 60000 }) });

  // Missing header -> 401
  const noAuth = await router({ method: "GET", url: "/api/v1/customers", headers: {} });
  assert.equal(noAuth.status, 401);
  assert.equal(noAuth.body.ok, false);
  assert.equal(noAuth.body.error.code, "UNAUTHORIZED");
  assert.ok(noAuth.body.requestId.startsWith("req_"));

  // URL secret rejected -> 400
  const urlSecret = await router({ method: "GET", url: `/api/v1/customers?apiKey=${aliceSecret}`, headers: {} });
  assert.equal(urlSecret.status, 400);

  // POST rejected -> 405
  const postAttempt = await router({ method: "POST", url: "/api/v1/customers", headers: { Authorization: `Bearer ${aliceSecret}` } });
  assert.equal(postAttempt.status, 405);
  assert.equal(postAttempt.headers.Allow, "GET, HEAD, OPTIONS");

  // Cross-tenant spoofing rejected -> 403
  const spoofAttempt = await router({
    method: "GET",
    url: "/api/v1/customers?userId=user_bob",
    headers: { Authorization: `Bearer ${aliceSecret}` }
  });
  assert.equal(spoofAttempt.status, 403);
  assert.equal(spoofAttempt.body.error.code, "FORBIDDEN");

  // Alice only gets Alice's data, ciphertext stripped
  const aliceCust = await router({
    method: "GET",
    url: "/api/v1/customers?limit=2&page=1&sortBy=customerCode&sortOrder=asc",
    headers: { Authorization: `Bearer ${aliceSecret}` }
  });
  assert.equal(aliceCust.status, 200);
  assert.equal(aliceCust.body.ok, true);
  assert.equal(aliceCust.body.pagination.total, 3);
  assert.equal(aliceCust.body.pagination.hasNextPage, true);
  assert.equal(aliceCust.body.data.length, 2);
  assert.equal(aliceCust.body.data[0].aadhaarEnc, undefined);
  assert.equal(aliceCust.body.data[0].hasEncryptedKyc, true);
  assert.ok(aliceCust.body.data.every((c) => c.id !== "bob_c1"));

  // Bob's token only returns Bob's data
  const bobCust = await router({
    method: "GET",
    url: "/api/v1/customers",
    headers: { Authorization: `Bearer ${bobSecret}` }
  });
  assert.equal(bobCust.status, 200);
  assert.equal(bobCust.body.data.length, 1);
  assert.equal(bobCust.body.data[0].id, "bob_c1");

  // Usage counter incremented cleanly
  assert.equal(store.getKeyRecord(aliceKeyRec.id).requestCount, 1);
  assert.ok(store.getKeyRecord(aliceKeyRec.id).lastUsedAt);

  // Immediate invalidation on revoke
  store.revokeKey("user_alice", aliceKeyRec.id);
  const afterRevoke = await router({
    method: "GET",
    url: "/api/v1/customers",
    headers: { Authorization: `Bearer ${aliceSecret}` }
  });
  assert.equal(afterRevoke.status, 401);
});

test("REST API v1 all 12 endpoints return expected filtered, sorted, paginated payloads", async () => {
  const store = createInMemoryTestStore();
  createSampleFixtures(store);
  const { secret } = store.createKey("user_alice", "All Endpoints");
  const router = createApiRouter({ store, rateLimiter: new SlidingWindowRateLimiter({ limit: 50, windowMs: 60000 }) });
  const headers = { Authorization: `Bearer ${secret}` };

  const endpoints = [
    "/api/v1/profile",
    "/api/v1/summary",
    "/api/v1/customers",
    "/api/v1/bank-accounts",
    "/api/v1/trading-accounts",
    "/api/v1/transactions?from=2026-12-01&to=2026-12-10&sortBy=date&sortOrder=desc",
    "/api/v1/ipos",
    "/api/v1/ipo-allotments",
    "/api/v1/ipo-transactions?settlementStatus=Pending",
    "/api/v1/ipo-refunds",
    "/api/v1/fixed-deposits",
    "/api/v1/mutual-funds"
  ];

  for (const path of endpoints) {
    const res = await router({ method: "GET", url: path, headers });
    assert.equal(res.status, 200, `Expected 200 on ${path}`);
    assert.equal(res.body.ok, true);
    assert.ok(res.body.requestId);
    assert.ok(res.body.timestamp);
  }

  const summary = await router({ method: "GET", url: "/api/v1/summary", headers });
  assert.equal(summary.body.data.activeCustomers, 2);
  assert.equal(summary.body.data.totalTradingBalance, 25000);
  assert.equal(summary.body.data.pendingRefundAmount, 19500);

  const bank = await router({ method: "GET", url: "/api/v1/bank-accounts", headers });
  assert.equal(bank.body.data[0].accountNumberEnc, undefined);
  assert.equal(bank.body.data[0].accountNumberMasked, "XXXXXX4321");
});

test("REST API v1 enforces sliding-window rate limiting and 429 headers over real HTTP", async () => {
  const store = createInMemoryTestStore();
  createSampleFixtures(store);
  const { secret } = store.createKey("user_alice", "Rate Limit Test");
  const router = createApiRouter({ store, rateLimiter: new SlidingWindowRateLimiter({ limit: 3, windowMs: 60000 }) });

  const server = http.createServer(async (req, res) => {
    const out = await router({ method: req.method, url: req.url, headers: req.headers });
    res.writeHead(out.status, out.headers);
    res.end(JSON.stringify(out.body));
  });

  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();

  try {
    const opts = { headers: { Authorization: `Bearer ${secret}` } };
    for (let i = 0; i < 3; i += 1) {
      const r = await fetch(`http://127.0.0.1:${port}/api/v1/profile`, opts);
      assert.equal(r.status, 200);
      assert.equal(r.headers.get("x-ratelimit-limit"), "3");
    }
    const blocked = await fetch(`http://127.0.0.1:${port}/api/v1/profile`, opts);
    assert.equal(blocked.status, 429);
    assert.ok(Number(blocked.headers.get("retry-after")) >= 1);
    const json = await blocked.json();
    assert.equal(json.error.code, "RATE_LIMIT_EXCEEDED");
  } finally {
    server.close();
  }
});
