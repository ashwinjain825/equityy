/**
 * Interactive Equitty REST API v1 Documentation Controller.
 * Publicly accessible without login; contains zero live keys or private tenant data.
 */

const ENDPOINT_GROUPS = [
  {
    group: "Account & Summaries",
    items: [
      {
        id: "ep-profile",
        method: "GET",
        path: "/api/v1/profile",
        title: "Get Authenticated User Profile",
        summary: "Returns non-sensitive profile metadata and account preferences for the API key owner.",
        params: [],
        sampleResponse: {
          ok: true,
          requestId: "req_21f8a9c40b",
          timestamp: "2026-12-17T14:20:00.000Z",
          apiVersion: "v1",
          data: {
            accountId: "EQ-7K4M9P2X",
            displayName: "Aarav Mehta",
            timezone: "Asia/Kolkata",
            emailVerified: true,
            preferences: {
              defaultBrokerageType: "flat",
              defaultBrokerageValue: 20,
              defaultOtherChargesRate: 0
            }
          }
        }
      },
      {
        id: "ep-summary",
        method: "GET",
        path: "/api/v1/summary",
        title: "Get Financial Summary & Balances",
        summary: "Computes consolidated portfolio metrics, IPO exposure, pending refunds, trading cash balance, FD principal, and MF invested totals.",
        params: [
          { name: "customerId", type: "string", desc: "Optional customer ID filter." },
          { name: "from", type: "string", desc: "Optional start date (YYYY-MM-DD)." },
          { name: "to", type: "string", desc: "Optional end date (YYYY-MM-DD)." }
        ],
        sampleResponse: {
          ok: true,
          requestId: "req_8c1d4a7e91",
          timestamp: "2026-12-17T14:20:02.000Z",
          apiVersion: "v1",
          data: {
            activeCustomers: 4,
            totalTradingBalance: 185420.5,
            totalIpoInvestment: 60000,
            pendingRefundAmount: 14850,
            activeFixedDepositPrincipal: 300000,
            activeMutualFundInvested: 145000,
            netCreditCashflow: 245000,
            netDebitCashflow: 189400
          }
        }
      }
    ]
  },
  {
    group: "Customers & Linked Accounts",
    items: [
      {
        id: "ep-customers",
        method: "GET",
        path: "/api/v1/customers",
        title: "List Customers",
        summary: "Lists customers owned by the authenticated user. Encrypted KYC fields remain protected and masked.",
        params: [
          { name: "status", type: "string", desc: "Filter by active or archived." },
          { name: "q", type: "string", desc: "Case-insensitive search by name or CUST code." },
          { name: "limit", type: "integer", desc: "Page size (1..100, default 25)." },
          { name: "page", type: "integer", desc: "Page number (default 1)." }
        ],
        sampleResponse: {
          ok: true,
          requestId: "req_3a7e8f12c9",
          timestamp: "2026-12-17T14:20:05.000Z",
          apiVersion: "v1",
          pagination: { page: 1, limit: 25, total: 2, totalPages: 1, hasNextPage: false },
          data: [
            {
              id: "cust_01",
              customerCode: "CUST-8K2P9Q",
              displayName: "Aarav",
              fullName: "Aarav Mehta",
              status: "active",
              panMasked: "XXXXXX123F",
              aadhaarMasked: "XXXXXXXX9012"
            }
          ]
        }
      },
      {
        id: "ep-bank-accounts",
        method: "GET",
        path: "/api/v1/bank-accounts",
        title: "List Bank Accounts",
        summary: "Returns bank accounts associated with your customers with masked account numbers and IFSC codes.",
        params: [
          { name: "customerId", type: "string", desc: "Filter by customer ID." },
          { name: "status", type: "string", desc: "active or archived." },
          { name: "limit", type: "integer", desc: "Page size (1..100)." },
          { name: "page", type: "integer", desc: "Page number." }
        ],
        sampleResponse: {
          ok: true,
          requestId: "req_7b4d2c9e10",
          timestamp: "2026-12-17T14:20:08.000Z",
          apiVersion: "v1",
          pagination: { page: 1, limit: 25, total: 1, totalPages: 1, hasNextPage: false },
          data: [
            {
              id: "bnk_01",
              bankCode: "BNK-4M9T2W",
              customerId: "cust_01",
              bankName: "HDFC Bank",
              accountType: "Savings",
              ifscCode: "HDFC0001234",
              accountNumberMasked: "XXXXXX7890",
              status: "active"
            }
          ]
        }
      },
      {
        id: "ep-trading-accounts",
        method: "GET",
        path: "/api/v1/trading-accounts",
        title: "List Trading & Demat Accounts",
        summary: "Returns CDSL/NSDL broker accounts with opening and ledger-computed closing balances.",
        params: [
          { name: "customerId", type: "string", desc: "Filter by customer ID." },
          { name: "brokerName", type: "string", desc: "Filter by broker name." },
          { name: "limit", type: "integer", desc: "Page size (1..100)." },
          { name: "page", type: "integer", desc: "Page number." }
        ],
        sampleResponse: {
          ok: true,
          requestId: "req_5c9a11e402",
          timestamp: "2026-12-17T14:20:10.000Z",
          apiVersion: "v1",
          pagination: { page: 1, limit: 25, total: 1, totalPages: 1, hasNextPage: false },
          data: [
            {
              id: "trd_01",
              tradingAccountCode: "TRD-7P3R8K",
              customerId: "cust_01",
              brokerName: "Zerodha",
              tradingCode: "ZM1234",
              depository: "CDSL",
              openingBalance: 50000,
              currentBalance: 84250.75,
              status: "active"
            }
          ]
        }
      }
    ]
  },
  {
    group: "IPO Lifecycle & Cashflows",
    items: [
      {
        id: "ep-transactions",
        method: "GET",
        path: "/api/v1/transactions",
        title: "List Unified Transactions",
        summary: "Consolidated feed combining Trading Account Ledger entries, IPO Buy/Sell trades, and IPO Refund settlements.",
        params: [
          { name: "customerId", type: "string", desc: "Filter by customer ID." },
          { name: "source", type: "string", desc: "trading_ledger, ipo_trade, or ipo_refund." },
          { name: "from", type: "string", desc: "Start date (YYYY-MM-DD)." },
          { name: "to", type: "string", desc: "End date (YYYY-MM-DD)." },
          { name: "sortBy", type: "string", desc: "date or amount (default date)." },
          { name: "sortOrder", type: "string", desc: "asc or desc (default desc)." },
          { name: "limit", type: "integer", desc: "Page size (1..100)." },
          { name: "page", type: "integer", desc: "Page number." }
        ],
        sampleResponse: {
          ok: true,
          requestId: "req_90bc12e844",
          timestamp: "2026-12-17T14:20:14.000Z",
          apiVersion: "v1",
          pagination: { page: 1, limit: 25, total: 12, totalPages: 1, hasNextPage: false },
          data: [
            {
              id: "tx_ldg_01",
              source: "trading_ledger",
              date: "2026-12-10",
              customerId: "cust_01",
              transactionType: "Share Sale Proceeds",
              debitAmount: 0,
              creditAmount: 24500,
              referenceNumber: "REF-88421"
            }
          ]
        }
      },
      {
        id: "ep-ipos",
        method: "GET",
        path: "/api/v1/ipos",
        title: "List IPO Master Records",
        summary: "Returns IPO master definitions containing IPO Name, Price Band, Lot Size, and Allotment Date.",
        params: [
          { name: "q", type: "string", desc: "Search by IPO name." },
          { name: "from", type: "string", desc: "Filter allotmentDate >= from." },
          { name: "to", type: "string", desc: "Filter allotmentDate <= to." },
          { name: "limit", type: "integer", desc: "Page size (1..100)." },
          { name: "page", type: "integer", desc: "Page number." }
        ],
        sampleResponse: {
          ok: true,
          requestId: "req_6e11d3f204",
          timestamp: "2026-12-17T14:20:16.000Z",
          apiVersion: "v1",
          pagination: { page: 1, limit: 25, total: 1, totalPages: 1, hasNextPage: false },
          data: [
            {
              id: "ipo_01",
              ipoCode: "IPO-3V8M2Q",
              ipoName: "Acme Energy Systems Ltd",
              priceBandMin: 420,
              priceBandMax: 445,
              lotSize: 33,
              allotmentDate: "2026-12-12"
            }
          ]
        }
      },
      {
        id: "ep-ipo-allotments",
        method: "GET",
        path: "/api/v1/ipo-allotments",
        title: "List IPO Allotments",
        summary: "Returns customer IPO allotment allocations linked to IPO Masters and trading accounts.",
        params: [
          { name: "customerId", type: "string", desc: "Filter by customer ID." },
          { name: "ipoId", type: "string", desc: "Filter by IPO Master ID." },
          { name: "status", type: "string", desc: "Allotted, Applied, Refunded, etc." },
          { name: "from", type: "string", desc: "Start applicationDate." },
          { name: "to", type: "string", desc: "End applicationDate." },
          { name: "limit", type: "integer", desc: "Page size." },
          { name: "page", type: "integer", desc: "Page number." }
        ],
        sampleResponse: {
          ok: true,
          requestId: "req_a294d0e77b",
          timestamp: "2026-12-17T14:20:18.000Z",
          apiVersion: "v1",
          pagination: { page: 1, limit: 25, total: 1, totalPages: 1, hasNextPage: false },
          data: [
            {
              id: "app_01",
              customerId: "cust_01",
              ipoId: "ipo_01",
              ipoName: "Acme Energy Systems Ltd",
              lotsApplied: 1,
              allottedShares: 33,
              appliedAmount: 14685,
              applicationStatus: "Allotted",
              applicationDate: "2026-12-12"
            }
          ]
        }
      },
      {
        id: "ep-ipo-transactions",
        method: "GET",
        path: "/api/v1/ipo-transactions",
        title: "List IPO Buy & Sell Trades",
        summary: "Returns IPO Buy/Sell executions, combined brokerage & other charges, and settlement statuses (Pending / Settled).",
        params: [
          { name: "customerId", type: "string", desc: "Filter by customer ID." },
          { name: "ipoId", type: "string", desc: "Filter by IPO Master ID." },
          { name: "transactionType", type: "string", desc: "Buy or Sell." },
          { name: "settlementStatus", type: "string", desc: "Pending or Settled." },
          { name: "from", type: "string", desc: "Start transactionDate." },
          { name: "to", type: "string", desc: "End transactionDate." }
        ],
        sampleResponse: {
          ok: true,
          requestId: "req_f138e4c210",
          timestamp: "2026-12-17T14:20:20.000Z",
          apiVersion: "v1",
          pagination: { page: 1, limit: 25, total: 1, totalPages: 1, hasNextPage: false },
          data: [
            {
              id: "itx_01",
              txCode: "ITX-9W2C5N",
              customerId: "cust_01",
              ipoName: "Acme Energy Systems Ltd",
              transactionType: "Sell",
              quantity: 33,
              pricePerShare: 580,
              grossAmount: 19140,
              brokerage: 0,
              netAmount: 19140,
              settlementStatus: "Pending",
              transactionDate: "2026-12-15"
            }
          ]
        }
      },
      {
        id: "ep-ipo-refunds",
        method: "GET",
        path: "/api/v1/ipo-refunds",
        title: "List IPO Refunds",
        summary: "Returns recorded bank refund payouts and sell settlement receipts including deducted charges.",
        params: [
          { name: "customerId", type: "string", desc: "Filter by customer ID." },
          { name: "from", type: "string", desc: "Start refundDate." },
          { name: "to", type: "string", desc: "End refundDate." },
          { name: "limit", type: "integer", desc: "Page size." },
          { name: "page", type: "integer", desc: "Page number." }
        ],
        sampleResponse: {
          ok: true,
          requestId: "req_4d89b3a05f",
          timestamp: "2026-12-17T14:20:22.000Z",
          apiVersion: "v1",
          pagination: { page: 1, limit: 25, total: 1, totalPages: 1, hasNextPage: false },
          data: [
            {
              id: "ref_01",
              customerId: "cust_01",
              ipoName: "Acme Energy Systems Ltd",
              refundAmount: 19092.4,
              refundDate: "2026-12-16",
              refundStatus: "Completed"
            }
          ]
        }
      }
    ]
  },
  {
    group: "Fixed Income & Funds",
    items: [
      {
        id: "ep-fixed-deposits",
        method: "GET",
        path: "/api/v1/fixed-deposits",
        title: "List Fixed Deposits",
        summary: "Returns customer FD schedules, principal, rate, estimated interest, maturity dates, and status.",
        params: [
          { name: "customerId", type: "string", desc: "Filter by customer ID." },
          { name: "status", type: "string", desc: "Active, Matured, or Closed." },
          { name: "from", type: "string", desc: "Filter maturityDate >= from." },
          { name: "to", type: "string", desc: "Filter maturityDate <= to." }
        ],
        sampleResponse: {
          ok: true,
          requestId: "req_7c19f02a6b",
          timestamp: "2026-12-17T14:20:24.000Z",
          apiVersion: "v1",
          pagination: { page: 1, limit: 25, total: 1, totalPages: 1, hasNextPage: false },
          data: [
            {
              id: "fd_01",
              fdNumber: "FD-501920",
              customerId: "cust_01",
              principalAmount: 150000,
              interestRate: 7.25,
              expectedInterest: 10875,
              maturityAmount: 160875,
              maturityDate: "2027-06-30",
              status: "Active"
            }
          ]
        }
      },
      {
        id: "ep-mutual-funds",
        method: "GET",
        path: "/api/v1/mutual-funds",
        title: "List Mutual Funds",
        summary: "Returns SIP and lumpsum mutual fund folios, units purchased, current units, redemptions, and manual valuations.",
        params: [
          { name: "customerId", type: "string", desc: "Filter by customer ID." },
          { name: "status", type: "string", desc: "Active or Redeemed." },
          { name: "from", type: "string", desc: "Start investmentDate." },
          { name: "to", type: "string", desc: "End investmentDate." }
        ],
        sampleResponse: {
          ok: true,
          requestId: "req_0f71a8c39d",
          timestamp: "2026-12-17T14:20:26.000Z",
          apiVersion: "v1",
          pagination: { page: 1, limit: 25, total: 1, totalPages: 1, hasNextPage: false },
          data: [
            {
              id: "mf_01",
              customerId: "cust_01",
              amcName: "HDFC Mutual Fund",
              schemeName: "HDFC Nifty 50 Index Direct Growth",
              folioNumber: "9102837465",
              investedAmount: 50000,
              currentUnits: 231.481,
              manualValuation: 54200,
              status: "Active"
            }
          ]
        }
      }
    ]
  }
];

let globalLang = "curl";

function escapeHtml(value) {
  return String(value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

function buildCodeSamples(ep) {
  const queryExample = ep.params?.length
    ? `?limit=25&page=1`
    : "";
  const url = `https://equityy.web.app${ep.path}${queryExample}`;

  const curl = `<span class="tok-cmd">curl</span> -sS -X GET <span class="tok-str">"${url}"</span> \\\n  -H <span class="tok-str">"Authorization: Bearer eqt_live_YOUR_API_KEY"</span> \\\n  -H <span class="tok-str">"Accept: application/json"</span>`;

  const python = `<span class="tok-kw">import</span> requests\n\nresp = requests.get(\n    <span class="tok-str">"${url}"</span>,\n    headers={<span class="tok-str">"Authorization"</span>: <span class="tok-str">"Bearer eqt_live_YOUR_API_KEY"</span>},\n    timeout=<span class="tok-num">15</span>,\n)\nresp.raise_for_status()\n<span class="tok-kw">print</span>(resp.json()[<span class="tok-str">"data"</span>])`;

  const javascript = `<span class="tok-kw">const</span> res = <span class="tok-kw">await</span> fetch(<span class="tok-str">"${url}"</span>, {\n  headers: {\n    Authorization: <span class="tok-str">"Bearer eqt_live_YOUR_API_KEY"</span>,\n    Accept: <span class="tok-str">"application/json"</span>\n  }\n});\n<span class="tok-kw">const</span> payload = <span class="tok-kw">await</span> res.json();\nconsole.log(payload.data);`;

  const rawText = {
    curl: `curl -sS -X GET "${url}" \\\n  -H "Authorization: Bearer eqt_live_YOUR_API_KEY" \\\n  -H "Accept: application/json"`,
    python: `import requests\n\nresp = requests.get(\n    "${url}",\n    headers={"Authorization": "Bearer eqt_live_YOUR_API_KEY"},\n    timeout=15,\n)\nresp.raise_for_status()\nprint(resp.json()["data"])`,
    javascript: `const res = await fetch("${url}", {\n  headers: {\n    Authorization: "Bearer eqt_live_YOUR_API_KEY",\n    Accept: "application/json"\n  }\n});\nconst payload = await res.json();\nconsole.log(payload.data);`
  };

  return { html: { curl, python, javascript }, raw: rawText };
}

function buildSparkSamples() {
  const firebaseWebKey = "AIzaSyDaWrwkZ3nbKcIXVcF0XYJgR6qwI8HcEgs";
  const curl = `# 1. Sign in via Firebase Auth REST API using the public Firebase Web key (NOT your eqt_live_ key)\ncurl -sS -X POST "https://identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=${firebaseWebKey}" \\\n  -H "Content-Type: application/json" \\\n  -d '{"email":"USER_EMAIL","password":"USER_PASSWORD","returnSecureToken":true}'\n\n# 2. Read owner-isolated customers from Cloud Firestore REST API\ncurl -sS "https://firestore.googleapis.com/v1/projects/equityy/databases/(default)/documents/users/USER_UID/customers?pageSize=25" \\\n  -H "Authorization: Bearer FIREBASE_ID_TOKEN"`;

  const python = `import requests\n\n# Public Firebase Web Project Key for Equitty (do NOT pass an eqt_live_ key here)\nFIREBASE_WEB_API_KEY = "${firebaseWebKey}"\n\nauth = requests.post(\n    "https://identitytoolkit.googleapis.com/v1/accounts:signInWithPassword",\n    params={"key": FIREBASE_WEB_API_KEY},\n    json={"email": "USER_EMAIL", "password": "USER_PASSWORD", "returnSecureToken": True},\n).json()\n\nuid, token = auth["localId"], auth["idToken"]\ndocs = requests.get(\n    f"https://firestore.googleapis.com/v1/projects/equityy/databases/(default)/documents/users/{uid}/customers",\n    headers={"Authorization": f"Bearer {token}"},\n).json()\nprint(docs)`;

  const javascript = `// Public Firebase Web Project Key for Equitty (do NOT pass an eqt_live_ key here)\nconst FIREBASE_WEB_API_KEY = "${firebaseWebKey}";\n\nconst authRes = await fetch(\n  \`https://identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=\${FIREBASE_WEB_API_KEY}\`,\n  {\n    method: "POST",\n    headers: { "Content-Type": "application/json" },\n    body: JSON.stringify({ email: "USER_EMAIL", password: "USER_PASSWORD", returnSecureToken: true })\n  }\n);\nconst { localId, idToken } = await authRes.json();\nconst docsRes = await fetch(\n  \`https://firestore.googleapis.com/v1/projects/equityy/databases/(default)/documents/users/\${localId}/customers\`,\n  { headers: { Authorization: \`Bearer \${idToken}\` } }\n);\nconsole.log(await docsRes.json());`;

  return {
    html: {
      curl: escapeHtml(curl),
      python: escapeHtml(python),
      javascript: escapeHtml(javascript)
    },
    raw: { curl, python, javascript }
  };
}

function createCodeWidget(title, samples) {
  const card = document.createElement("div");
  card.className = "code-card";

  const head = document.createElement("div");
  head.className = "code-card-head";

  const tabs = document.createElement("div");
  tabs.className = "code-tabs";

  const pre = document.createElement("pre");
  pre.className = "code-pre";
  const code = document.createElement("code");
  pre.append(code);

  const copyBtn = document.createElement("button");
  copyBtn.type = "button";
  copyBtn.className = "copy-code-btn";
  copyBtn.textContent = "Copy";

  let activeLang = globalLang;

  function renderLang(lang) {
    activeLang = lang;
    for (const btn of tabs.querySelectorAll(".code-tab")) {
      btn.classList.toggle("is-active", btn.dataset.lang === lang);
    }
    code.innerHTML = samples.html[lang];
  }

  for (const [key, label] of [["curl", "cURL"], ["python", "Python"], ["javascript", "JavaScript"]]) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "code-tab";
    btn.dataset.lang = key;
    btn.textContent = label;
    btn.addEventListener("click", () => renderLang(key));
    tabs.append(btn);
  }

  copyBtn.addEventListener("click", async () => {
    try {
      await navigator.clipboard.writeText(samples.raw[activeLang]);
      copyBtn.textContent = "Copied!";
      setTimeout(() => {
        copyBtn.textContent = "Copy";
      }, 1800);
    } catch {
      copyBtn.textContent = "Copy failed";
    }
  });

  const labelEl = document.createElement("span");
  labelEl.textContent = title;
  head.append(labelEl, tabs, copyBtn);
  card.append(head, pre);
  card._syncGlobalLang = renderLang;
  renderLang(globalLang);
  return card;
}

function createJsonResponseCard(sampleObj) {
  const jsonText = JSON.stringify(sampleObj, null, 2);
  const card = document.createElement("div");
  card.className = "code-card";

  const head = document.createElement("div");
  head.className = "code-card-head";
  const title = document.createElement("span");
  title.textContent = "200 OK · Sample Response";

  const copyBtn = document.createElement("button");
  copyBtn.type = "button";
  copyBtn.className = "copy-code-btn";
  copyBtn.textContent = "Copy JSON";
  copyBtn.addEventListener("click", async () => {
    try {
      await navigator.clipboard.writeText(jsonText);
      copyBtn.textContent = "Copied!";
      setTimeout(() => {
        copyBtn.textContent = "Copy JSON";
      }, 1800);
    } catch {
      copyBtn.textContent = "Copy failed";
    }
  });

  const pre = document.createElement("pre");
  pre.className = "code-pre";
  const code = document.createElement("code");
  code.textContent = jsonText;
  pre.append(code);

  head.append(title, copyBtn);
  card.append(head, pre);
  return card;
}

function renderDocumentation() {
  const nav = document.getElementById("docs-sidebar-nav");
  const container = document.getElementById("endpoints-container");
  const sparkMount = document.getElementById("spark-code-panel");

  sparkMount.replaceChildren(createCodeWidget("Direct Firebase Spark REST Workflow", buildSparkSamples()));

  const guideGroup = document.createElement("div");
  guideGroup.className = "nav-group";
  guideGroup.innerHTML = `
    <p class="nav-group-title">Getting Started</p>
    <a class="nav-item" href="#section-overview"><span>Overview</span></a>
    <a class="nav-item" href="#section-authentication"><span>Authentication</span></a>
    <a class="nav-item" href="#section-spark-architecture"><span>Spark Plan Compatibility</span></a>
    <a class="nav-item" href="#section-envelope-pagination"><span>Pagination &amp; Filters</span></a>
    <a class="nav-item" href="#section-errors-limits"><span>Rate Limits &amp; Errors</span></a>
  `;
  nav.append(guideGroup);

  for (const group of ENDPOINT_GROUPS) {
    const navGroup = document.createElement("div");
    navGroup.className = "nav-group";
    const groupTitle = document.createElement("p");
    groupTitle.className = "nav-group-title";
    groupTitle.textContent = group.group;
    navGroup.append(groupTitle);

    for (const ep of group.items) {
      const link = document.createElement("a");
      link.className = "nav-item";
      link.href = `#${ep.id}`;
      link.innerHTML = `<span>${escapeHtml(ep.path.replace("/api/v1", ""))}</span><span class="method-badge">${ep.method}</span>`;
      navGroup.append(link);

      const section = document.createElement("section");
      section.id = ep.id;
      section.className = "endpoint-section";
      section.dataset.search = `${ep.path} ${ep.title} ${ep.summary} ${ep.params.map((p) => `${p.name} ${p.desc}`).join(" ")}`.toLowerCase();

      const paramsHtml = ep.params.length
        ? `<div class="card-block">
            <h4>Query Parameters</h4>
            <table class="params-table">
              <thead><tr><th>Parameter</th><th>Type</th><th>Description</th></tr></thead>
              <tbody>
                ${ep.params
                  .map(
                    (p) =>
                      `<tr><td><code>${escapeHtml(p.name)}</code></td><td>${escapeHtml(p.type)}</td><td>${escapeHtml(p.desc)}</td></tr>`
                  )
                  .join("")}
              </tbody>
            </table>
          </div>`
        : `<div class="card-block"><h4>Query Parameters</h4><p style="margin:0;color:#64748b;font-size:0.875rem;">No query parameters required.</p></div>`;

      const leftCol = document.createElement("div");
      leftCol.innerHTML = paramsHtml;

      const rightCol = document.createElement("div");
      rightCol.append(createCodeWidget("Request Example", buildCodeSamples(ep)));
      rightCol.append(createJsonResponseCard(ep.sampleResponse));

      const grid = document.createElement("div");
      grid.className = "endpoint-grid";
      grid.append(leftCol, rightCol);

      section.innerHTML = `
        <div class="endpoint-head">
          <span class="method-badge">${ep.method}</span>
          <span class="endpoint-path">${escapeHtml(ep.path)}</span>
        </div>
        <h2>${escapeHtml(ep.title)}</h2>
        <p>${escapeHtml(ep.summary)}</p>
      `;
      section.append(grid);
      container.append(section);
    }

    nav.append(navGroup);
  }
}

function initInteractions() {
  const searchInput = document.getElementById("docs-search-input");
  const searchCount = document.getElementById("docs-search-count");
  const emptyState = document.getElementById("docs-empty-search");
  const sidebar = document.getElementById("docs-sidebar");
  const navToggle = document.getElementById("docs-nav-toggle");

  navToggle.addEventListener("click", () => {
    const open = sidebar.classList.toggle("is-open");
    navToggle.setAttribute("aria-expanded", String(open));
  });

  sidebar.addEventListener("click", (e) => {
    if (e.target.closest("a.nav-item")) {
      sidebar.classList.remove("is-open");
      navToggle.setAttribute("aria-expanded", "false");
    }
  });

  for (const btn of document.querySelectorAll("[data-global-lang]")) {
    btn.addEventListener("click", () => {
      globalLang = btn.dataset.globalLang;
      for (const b of document.querySelectorAll("[data-global-lang]")) {
        b.classList.toggle("is-active", b.dataset.globalLang === globalLang);
      }
      for (const card of document.querySelectorAll(".code-card")) {
        if (typeof card._syncGlobalLang === "function") {
          card._syncGlobalLang(globalLang);
        }
      }
    });
  }

  document.addEventListener("keydown", (e) => {
    if (e.key === "/" && document.activeElement !== searchInput && !["INPUT", "TEXTAREA"].includes(document.activeElement?.tagName)) {
      e.preventDefault();
      searchInput.focus();
    }
  });

  searchInput.addEventListener("input", () => {
    const q = searchInput.value.trim().toLowerCase();
    const sections = Array.from(document.querySelectorAll(".docs-section, .endpoint-section"));
    let visible = 0;

    for (const sec of sections) {
      const text = `${sec.dataset.search || ""} ${sec.textContent.toLowerCase()}`;
      const match = !q || text.includes(q);
      sec.hidden = !match;
      if (match) visible += 1;
    }

    if (q) {
      searchCount.hidden = false;
      searchCount.textContent = `${visible} match${visible === 1 ? "" : "es"}`;
    } else {
      searchCount.hidden = true;
    }
    emptyState.hidden = visible > 0;
  });
}

renderDocumentation();
initInteractions();
