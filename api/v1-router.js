/**
 * Equitty REST API v1 Core Router.
 * Runtime-agnostic request handler implementing Stripe/GitHub-style conventions:
 * - Bearer API key authentication (`Authorization: Bearer eqt_live_...`, SHA-256 verification)
 * - Immediate revocation check & strict owner-UID isolation
 * - Sliding-window rate limiting with X-RateLimit-* & Retry-After headers
 * - Pagination, sorting, filtering, date-range queries, request IDs, and standardized JSON envelopes
 */

import crypto from "node:crypto";

const DEFAULT_RATE_LIMIT = 120;
const DEFAULT_WINDOW_MS = 60_000;
const DEFAULT_LIMIT = 25;
const MAX_LIMIT = 100;

export class ApiError extends Error {
  constructor(status, code, message, extra = {}) {
    super(message);
    this.status = status;
    this.code = code;
    this.extra = extra;
  }
}

export function sha256Hex(value) {
  return crypto.createHash("sha256").update(String(value || "")).digest("hex");
}

function generateRequestId() {
  return `req_${crypto.randomBytes(8).toString("hex")}`;
}

export class SlidingWindowRateLimiter {
  constructor({ limit = DEFAULT_RATE_LIMIT, windowMs = DEFAULT_WINDOW_MS } = {}) {
    this.limit = limit;
    this.windowMs = windowMs;
    this.buckets = new Map();
  }

  check(keyId, nowMs = Date.now()) {
    const cutoff = nowMs - this.windowMs;
    const timestamps = (this.buckets.get(keyId) || []).filter((ts) => ts > cutoff);
    const resetEpochSec = Math.ceil((timestamps.length ? timestamps[0] + this.windowMs : nowMs + this.windowMs) / 1000);

    if (timestamps.length >= this.limit) {
      const retryAfterSeconds = Math.max(1, Math.ceil((timestamps[0] + this.windowMs - nowMs) / 1000));
      this.buckets.set(keyId, timestamps);
      return {
        allowed: false,
        limit: this.limit,
        remaining: 0,
        resetEpochSec,
        retryAfterSeconds
      };
    }

    timestamps.push(nowMs);
    this.buckets.set(keyId, timestamps);
    return {
      allowed: true,
      limit: this.limit,
      remaining: Math.max(0, this.limit - timestamps.length),
      resetEpochSec,
      retryAfterSeconds: 0
    };
  }
}

function validateDateParam(name, value) {
  if (!value) return "";
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    throw new ApiError(400, "INVALID_PARAMETER", `Parameter "${name}" must follow YYYY-MM-DD format.`);
  }
  return value;
}

function parsePagination(searchParams) {
  const rawLimit = searchParams.get("limit");
  const rawPage = searchParams.get("page");

  let limit = DEFAULT_LIMIT;
  if (rawLimit !== null) {
    limit = Number(rawLimit);
    if (!Number.isInteger(limit) || limit < 1 || limit > MAX_LIMIT) {
      throw new ApiError(400, "INVALID_PARAMETER", `Parameter "limit" must be an integer between 1 and ${MAX_LIMIT}.`);
    }
  }

  let page = 1;
  if (rawPage !== null) {
    page = Number(rawPage);
    if (!Number.isInteger(page) || page < 1) {
      throw new ApiError(400, "INVALID_PARAMETER", 'Parameter "page" must be a positive integer >= 1.');
    }
  }

  return { page, limit };
}

function parseSort(searchParams, allowedFields, defaultField) {
  const sortBy = searchParams.get("sortBy") || defaultField;
  if (allowedFields.length && !allowedFields.includes(sortBy)) {
    throw new ApiError(
      400,
      "INVALID_PARAMETER",
      `Parameter "sortBy" must be one of: ${allowedFields.join(", ")}.`
    );
  }
  const sortOrder = (searchParams.get("sortOrder") || "desc").toLowerCase();
  if (sortOrder !== "asc" && sortOrder !== "desc") {
    throw new ApiError(400, "INVALID_PARAMETER", 'Parameter "sortOrder" must be "asc" or "desc".');
  }
  return { sortBy, sortOrder };
}

function applyDateRange(items, field, from, to) {
  return items.filter((item) => {
    const val = String(item[field] || "");
    if (!val && (from || to)) return false;
    if (from && val < from) return false;
    if (to && val > to) return false;
    return true;
  });
}

function sortRecords(items, sortBy, sortOrder) {
  const dir = sortOrder === "asc" ? 1 : -1;
  return [...items].sort((a, b) => {
    const va = a[sortBy] ?? "";
    const vb = b[sortBy] ?? "";
    if (typeof va === "number" && typeof vb === "number") {
      return (va - vb) * dir;
    }
    return String(va).localeCompare(String(vb), undefined, { numeric: true }) * dir;
  });
}

function paginateRecords(items, page, limit) {
  const total = items.length;
  const totalPages = Math.max(1, Math.ceil(total / limit));
  const offset = (page - 1) * limit;
  const sliced = items.slice(offset, offset + limit);
  return {
    data: sliced,
    pagination: {
      page,
      limit,
      total,
      totalPages,
      hasNextPage: page < totalPages
    }
  };
}

function sanitizeCustomer(c) {
  const { aadhaarEnc, panEnc, ...rest } = c;
  return {
    id: rest.id,
    customerCode: rest.customerCode || "",
    displayName: rest.displayName || "",
    fullName: rest.fullName || "",
    email: rest.email || "",
    mobile: rest.mobile || "",
    dateOfBirth: rest.dateOfBirth || "",
    status: rest.status || "active",
    aadhaarMasked: rest.aadhaarMasked || (aadhaarEnc ? "Encrypted" : ""),
    panMasked: rest.panMasked || (panEnc ? "Encrypted" : ""),
    hasEncryptedKyc: Boolean(aadhaarEnc || panEnc)
  };
}

function sanitizeBankAccount(b) {
  const { accountNumberEnc, ...rest } = b;
  return {
    id: rest.id,
    bankCode: rest.bankCode || "",
    customerId: rest.customerId || "",
    customerName: rest.customerName || "",
    bankName: rest.bankName || "",
    accountHolderName: rest.accountHolderName || "",
    accountType: rest.accountType || "Savings",
    ifscCode: rest.ifscCode || "",
    branchName: rest.branchName || "",
    accountNumberMasked: rest.accountNumberMasked || (accountNumberEnc ? "Encrypted" : ""),
    status: rest.status || "active"
  };
}

function unifyTransactions(snapshot) {
  const list = [];

  for (const l of snapshot.tradingLedger || []) {
    list.push({
      id: `tx_ldg_${l.id}`,
      source: "trading_ledger",
      date: l.date || "",
      customerId: l.customerId || "",
      customerName: l.customerName || "",
      transactionType: l.transactionType || "",
      accountLabel: l.tradingAccountLabel || "",
      debitAmount: Number(l.debitAmount || 0),
      creditAmount: Number(l.creditAmount || 0),
      amount: Math.max(Number(l.debitAmount || 0), Number(l.creditAmount || 0)),
      referenceNumber: l.referenceNumber || l.ledgerCode || "",
      notes: l.description || l.adjustmentReason || ""
    });
  }

  for (const tx of snapshot.ipoTransactions || []) {
    const net = Number(tx.netAmount || 0);
    const isBuy = tx.transactionType === "Buy";
    list.push({
      id: `tx_itx_${tx.id}`,
      source: "ipo_trade",
      date: tx.transactionDate || "",
      customerId: tx.customerId || "",
      customerName: tx.customerName || "",
      transactionType: tx.transactionType || "",
      accountLabel: `${tx.ipoName || ""} · ${tx.tradingAccountLabel || ""}`.trim(),
      debitAmount: isBuy ? net : 0,
      creditAmount: !isBuy ? net : 0,
      amount: net,
      referenceNumber: tx.txCode || "",
      notes: `${tx.quantity || 0} shares @ ${tx.pricePerShare || 0} (${tx.settlementStatus || "Settled"})`
    });
  }

  for (const r of snapshot.ipoRefunds || []) {
    const amt = Number(r.refundAmount || 0);
    list.push({
      id: `tx_ref_${r.id}`,
      source: "ipo_refund",
      date: r.refundDate || "",
      customerId: r.customerId || "",
      customerName: r.customerName || "",
      transactionType: r.refundStatus || "Completed",
      accountLabel: r.bankAccountLabel ? `${r.ipoName || ""} · ${r.bankAccountLabel}` : r.ipoName || "",
      debitAmount: 0,
      creditAmount: amt,
      amount: amt,
      referenceNumber: r.referenceNumber || r.txCode || "",
      notes: r.notes || ""
    });
  }

  return list;
}

function buildSummary(snapshot, { customerId, from, to }) {
  const inDate = (d) => (!from || (d && d >= from)) && (!to || (d && d <= to));
  const matchCust = (cid) => !customerId || cid === customerId;

  const customers = (snapshot.customers || []).filter((c) => matchCust(c.id));
  const tradingAccounts = (snapshot.tradingAccounts || []).filter((t) => matchCust(t.customerId) && t.status !== "archived");
  const ipoApps = (snapshot.ipoApplications || []).filter((a) => matchCust(a.customerId) && inDate(a.applicationDate));
  const ipoTxs = (snapshot.ipoTransactions || []).filter((tx) => matchCust(tx.customerId) && inDate(tx.transactionDate));
  const fds = (snapshot.fixedDeposits || []).filter((f) => matchCust(f.customerId) && f.status === "Active" && inDate(f.startDate));
  const mfs = (snapshot.mutualFunds || []).filter((m) => matchCust(m.customerId) && m.status !== "Redeemed" && inDate(m.investmentDate));
  const unified = unifyTransactions(snapshot).filter((u) => matchCust(u.customerId) && inDate(u.date));

  const pendingRefundFromTxs = ipoTxs
    .filter((tx) => tx.transactionType === "Sell" && tx.settlementStatus === "Pending")
    .reduce((sum, tx) => sum + Number(tx.grossAmount || tx.netAmount || 0), 0);

  return {
    activeCustomers: customers.filter((c) => c.status !== "archived").length,
    totalTradingBalance: Number(tradingAccounts.reduce((s, t) => s + Number(t.currentBalance || 0), 0).toFixed(2)),
    totalIpoInvestment: Number(ipoApps.reduce((s, a) => s + Number(a.appliedAmount || 0), 0).toFixed(2)),
    pendingRefundAmount: Number(pendingRefundFromTxs.toFixed(2)),
    activeFixedDepositPrincipal: Number(fds.reduce((s, f) => s + Number(f.principalAmount || 0), 0).toFixed(2)),
    activeMutualFundInvested: Number(mfs.reduce((s, m) => s + Number(m.investedAmount || 0), 0).toFixed(2)),
    netCreditCashflow: Number(unified.reduce((s, u) => s + u.creditAmount, 0).toFixed(2)),
    netDebitCashflow: Number(unified.reduce((s, u) => s + u.debitAmount, 0).toFixed(2))
  };
}

export function createApiRouter({ store, rateLimiter = new SlidingWindowRateLimiter() }) {
  if (!store) {
    throw new Error("API router requires a data store implementation.");
  }

  return async function handleApiRequest({ method, url, headers = {} }) {
    const requestId = generateRequestId();
    const timestamp = new Date().toISOString();
    const baseHeaders = {
      "Content-Type": "application/json; charset=utf-8",
      "X-Request-Id": requestId,
      "Cache-Control": "no-store"
    };

    const respond = (status, body, extraHeaders = {}) => ({
      status,
      headers: { ...baseHeaders, ...extraHeaders },
      body
    });

    try {
      const upperMethod = String(method || "GET").toUpperCase();
      if (upperMethod === "OPTIONS") {
        return respond(204, null, {
          Allow: "GET, HEAD, OPTIONS"
        });
      }
      if (upperMethod !== "GET" && upperMethod !== "HEAD") {
        throw new ApiError(
          405,
          "METHOD_NOT_ALLOWED",
          `HTTP ${upperMethod} is not allowed. Equitty API v1 is read-only and accepts GET requests.`,
          {},
        );
      }

      const parsedUrl = new URL(url, "https://equityy.web.app");
      const pathname = parsedUrl.pathname.replace(/\/+$/, "");

      if (!pathname.startsWith("/api/v1")) {
        throw new ApiError(404, "NOT_FOUND", `Route "${pathname}" does not exist.`);
      }

      // Reject credentials leaked into URL query params
      for (const forbiddenKey of ["apiKey", "api_key", "key", "token", "secret", "authorization"]) {
        if (parsedUrl.searchParams.has(forbiddenKey)) {
          throw new ApiError(
            400,
            "INVALID_PARAMETER",
            `Never pass "${forbiddenKey}" in the URL. Authenticate with the Authorization: Bearer header.`
          );
        }
      }

      // Extract Bearer token
      const authHeader = headers.authorization || headers.Authorization || "";
      const match = /^Bearer\s+(\S+)$/i.exec(String(authHeader).trim());
      if (!match) {
        throw new ApiError(401, "UNAUTHORIZED", "Missing or malformed Authorization: Bearer header.");
      }

      const rawToken = match[1];
      if (!rawToken.startsWith("eqt_live_") || rawToken.length < 20) {
        throw new ApiError(401, "UNAUTHORIZED", "Invalid API key format.");
      }

      const tokenHash = sha256Hex(rawToken);
      const keyRecord = await store.findApiKeyByHash(tokenHash);

      if (!keyRecord || keyRecord.status !== "active" || keyRecord.revokedAt) {
        throw new ApiError(401, "UNAUTHORIZED", "Invalid or revoked API key.");
      }

      const ownerUid = keyRecord.ownerUid;
      if (!ownerUid) {
        throw new ApiError(401, "UNAUTHORIZED", "API key has no valid owner scope.");
      }

      // Never trust client-supplied user/tenant IDs
      const suppliedUid =
        parsedUrl.searchParams.get("userId") ||
        parsedUrl.searchParams.get("uid") ||
        parsedUrl.searchParams.get("ownerUid");
      if (suppliedUid && suppliedUid !== ownerUid) {
        throw new ApiError(
          403,
          "FORBIDDEN",
          "Cross-tenant user identifiers are forbidden. Access is strictly scoped to the API key owner."
        );
      }

      // Rate limit enforcement
      const rate = rateLimiter.check(keyRecord.id);
      const rateHeaders = {
        "X-RateLimit-Limit": String(rate.limit),
        "X-RateLimit-Remaining": String(rate.remaining),
        "X-RateLimit-Reset": String(rate.resetEpochSec)
      };

      if (!rate.allowed) {
        throw new ApiError(
          429,
          "RATE_LIMIT_EXCEEDED",
          `Rate limit of ${rate.limit} requests per 60s exceeded.`,
          { retryAfterSeconds: rate.retryAfterSeconds, rateHeaders }
        );
      }

      // Record usage asynchronously without mutating caller response shape
      await store.recordKeyUsage(ownerUid, keyRecord.id);

      const searchParams = parsedUrl.searchParams;
      const from = validateDateParam("from", searchParams.get("from"));
      const to = validateDateParam("to", searchParams.get("to"));
      if (from && to && from > to) {
        throw new ApiError(400, "INVALID_PARAMETER", '"from" date must not be later than "to" date.');
      }

      const customerId = searchParams.get("customerId") || "";
      const q = (searchParams.get("q") || "").trim().toLowerCase();
      const snapshot = await store.loadUserPortfolio(ownerUid);

      let resultData;
      let pagination = null;

      switch (pathname) {
        case "/api/v1/profile": {
          const p = snapshot.profile || {};
          resultData = {
            accountId: p.accountId || "",
            displayName: p.displayName || "",
            timezone: p.timezone || "UTC",
            emailVerified: Boolean(p.emailVerified),
            authProvider: p.authProvider || "",
            preferences: snapshot.preferences || {}
          };
          break;
        }

        case "/api/v1/summary": {
          resultData = buildSummary(snapshot, { customerId, from, to });
          break;
        }

        case "/api/v1/customers": {
          const status = searchParams.get("status") || "";
          const { page, limit } = parsePagination(searchParams);
          const { sortBy, sortOrder } = parseSort(
            searchParams,
            ["displayName", "fullName", "customerCode", "status"],
            "customerCode"
          );
          let rows = (snapshot.customers || []).map(sanitizeCustomer);
          if (status) rows = rows.filter((r) => r.status === status);
          if (q) {
            rows = rows.filter(
              (r) =>
                r.displayName.toLowerCase().includes(q) ||
                r.fullName.toLowerCase().includes(q) ||
                r.customerCode.toLowerCase().includes(q)
            );
          }
          rows = sortRecords(rows, sortBy, sortOrder);
          ({ data: resultData, pagination } = paginateRecords(rows, page, limit));
          break;
        }

        case "/api/v1/bank-accounts": {
          const status = searchParams.get("status") || "";
          const { page, limit } = parsePagination(searchParams);
          const { sortBy, sortOrder } = parseSort(
            searchParams,
            ["bankName", "bankCode", "accountType", "status"],
            "bankName"
          );
          let rows = (snapshot.bankAccounts || []).map(sanitizeBankAccount);
          if (customerId) rows = rows.filter((r) => r.customerId === customerId);
          if (status) rows = rows.filter((r) => r.status === status);
          rows = sortRecords(rows, sortBy, sortOrder);
          ({ data: resultData, pagination } = paginateRecords(rows, page, limit));
          break;
        }

        case "/api/v1/trading-accounts": {
          const status = searchParams.get("status") || "";
          const brokerName = (searchParams.get("brokerName") || "").trim().toLowerCase();
          const { page, limit } = parsePagination(searchParams);
          const { sortBy, sortOrder } = parseSort(
            searchParams,
            ["brokerName", "tradingCode", "currentBalance", "openingBalance"],
            "brokerName"
          );
          let rows = [...(snapshot.tradingAccounts || [])];
          if (customerId) rows = rows.filter((r) => r.customerId === customerId);
          if (status) rows = rows.filter((r) => r.status === status);
          if (brokerName) rows = rows.filter((r) => String(r.brokerName || "").toLowerCase().includes(brokerName));
          rows = sortRecords(rows, sortBy, sortOrder);
          ({ data: resultData, pagination } = paginateRecords(rows, page, limit));
          break;
        }

        case "/api/v1/transactions": {
          const source = searchParams.get("source") || "";
          const { page, limit } = parsePagination(searchParams);
          const { sortBy, sortOrder } = parseSort(searchParams, ["date", "amount", "source"], "date");
          let rows = unifyTransactions(snapshot);
          if (customerId) rows = rows.filter((r) => r.customerId === customerId);
          if (source) rows = rows.filter((r) => r.source === source);
          rows = applyDateRange(rows, "date", from, to);
          rows = sortRecords(rows, sortBy, sortOrder);
          ({ data: resultData, pagination } = paginateRecords(rows, page, limit));
          break;
        }

        case "/api/v1/ipos": {
          const { page, limit } = parsePagination(searchParams);
          const { sortBy, sortOrder } = parseSort(searchParams, ["ipoName", "allotmentDate", "lotSize"], "allotmentDate");
          let rows = [...(snapshot.ipos || [])];
          if (q) rows = rows.filter((r) => String(r.ipoName || "").toLowerCase().includes(q));
          rows = applyDateRange(rows, "allotmentDate", from, to);
          rows = sortRecords(rows, sortBy, sortOrder);
          ({ data: resultData, pagination } = paginateRecords(rows, page, limit));
          break;
        }

        case "/api/v1/ipo-allotments": {
          const ipoId = searchParams.get("ipoId") || "";
          const status = searchParams.get("status") || "";
          const { page, limit } = parsePagination(searchParams);
          const { sortBy, sortOrder } = parseSort(
            searchParams,
            ["applicationDate", "ipoName", "appliedAmount", "allottedShares"],
            "applicationDate"
          );
          let rows = [...(snapshot.ipoApplications || [])];
          if (customerId) rows = rows.filter((r) => r.customerId === customerId);
          if (ipoId) rows = rows.filter((r) => r.ipoId === ipoId);
          if (status) rows = rows.filter((r) => r.applicationStatus === status);
          rows = applyDateRange(rows, "applicationDate", from, to);
          rows = sortRecords(rows, sortBy, sortOrder);
          ({ data: resultData, pagination } = paginateRecords(rows, page, limit));
          break;
        }

        case "/api/v1/ipo-transactions": {
          const ipoId = searchParams.get("ipoId") || "";
          const transactionType = searchParams.get("transactionType") || "";
          const settlementStatus = searchParams.get("settlementStatus") || "";
          const { page, limit } = parsePagination(searchParams);
          const { sortBy, sortOrder } = parseSort(
            searchParams,
            ["transactionDate", "ipoName", "netAmount", "quantity"],
            "transactionDate"
          );
          let rows = [...(snapshot.ipoTransactions || [])];
          if (customerId) rows = rows.filter((r) => r.customerId === customerId);
          if (ipoId) rows = rows.filter((r) => r.ipoId === ipoId);
          if (transactionType) rows = rows.filter((r) => r.transactionType === transactionType);
          if (settlementStatus) rows = rows.filter((r) => r.settlementStatus === settlementStatus);
          rows = applyDateRange(rows, "transactionDate", from, to);
          rows = sortRecords(rows, sortBy, sortOrder);
          ({ data: resultData, pagination } = paginateRecords(rows, page, limit));
          break;
        }

        case "/api/v1/ipo-refunds": {
          const { page, limit } = parsePagination(searchParams);
          const { sortBy, sortOrder } = parseSort(searchParams, ["refundDate", "refundAmount"], "refundDate");
          let rows = [...(snapshot.ipoRefunds || [])];
          if (customerId) rows = rows.filter((r) => r.customerId === customerId);
          rows = applyDateRange(rows, "refundDate", from, to);
          rows = sortRecords(rows, sortBy, sortOrder);
          ({ data: resultData, pagination } = paginateRecords(rows, page, limit));
          break;
        }

        case "/api/v1/fixed-deposits": {
          const status = searchParams.get("status") || "";
          const { page, limit } = parsePagination(searchParams);
          const { sortBy, sortOrder } = parseSort(
            searchParams,
            ["maturityDate", "principalAmount", "interestRate"],
            "maturityDate"
          );
          let rows = [...(snapshot.fixedDeposits || [])];
          if (customerId) rows = rows.filter((r) => r.customerId === customerId);
          if (status) rows = rows.filter((r) => r.status === status);
          rows = applyDateRange(rows, "maturityDate", from, to);
          rows = sortRecords(rows, sortBy, sortOrder);
          ({ data: resultData, pagination } = paginateRecords(rows, page, limit));
          break;
        }

        case "/api/v1/mutual-funds": {
          const status = searchParams.get("status") || "";
          const { page, limit } = parsePagination(searchParams);
          const { sortBy, sortOrder } = parseSort(
            searchParams,
            ["investmentDate", "investedAmount", "schemeName"],
            "investmentDate"
          );
          let rows = [...(snapshot.mutualFunds || [])];
          if (customerId) rows = rows.filter((r) => r.customerId === customerId);
          if (status) rows = rows.filter((r) => r.status === status);
          rows = applyDateRange(rows, "investmentDate", from, to);
          rows = sortRecords(rows, sortBy, sortOrder);
          ({ data: resultData, pagination } = paginateRecords(rows, page, limit));
          break;
        }

        default:
          throw new ApiError(404, "NOT_FOUND", `Endpoint "${pathname}" does not exist.`);
      }

      return respond(
        200,
        {
          ok: true,
          requestId,
          timestamp,
          apiVersion: "v1",
          ...(pagination ? { pagination } : {}),
          data: resultData
        },
        rateHeaders
      );
    } catch (err) {
      const apiErr =
        err instanceof ApiError
          ? err
          : new ApiError(500, "INTERNAL_ERROR", "An internal error occurred while processing the request.");

      const extraHeaders = {
        ...(apiErr.extra?.rateHeaders || {}),
        ...(apiErr.extra?.retryAfterSeconds ? { "Retry-After": String(apiErr.extra.retryAfterSeconds) } : {}),
        ...(apiErr.status === 405 ? { Allow: "GET, HEAD, OPTIONS" } : {})
      };

      const errorPayload = {
        code: apiErr.code,
        message: apiErr.message,
        status: apiErr.status,
        ...(apiErr.extra?.retryAfterSeconds ? { retryAfterSeconds: apiErr.extra.retryAfterSeconds } : {})
      };

      return respond(
        apiErr.status,
        {
          ok: false,
          requestId,
          timestamp,
          error: errorPayload
        },
        extraHeaders
      );
    }
  };
}
