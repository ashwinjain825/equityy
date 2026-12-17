#!/usr/bin/env python3
"""
Equitty All-Rounder Telegram Bot (@equityy_app_bot)
Zero-dependency Python 3 bot connecting directly to Equitty's Firebase Auth
and Cloud Firestore REST APIs (100% Firebase Spark free-tier compatible).

Features:
- Multi-user per-chat session login (/login), automatic token refresh, /logout, /whoami
- Interactive dashboard menus, inline customer & ledger drill-down, cross-module search
- Financial summary (/summary), IPO Master & Allotments, Pending Sell refund settlements
- Trading Accounts & Ledger entries, Fixed Deposits & 30-day maturity alerts, Mutual Funds
- Unified Transactions explorer with pagination & CSV document exports (/export)
- Offline financial calculators (/calc, /ipo_calc, /fd_calc) & guided creation flows
"""

from __future__ import annotations

import csv
import contextlib
import datetime as dt
import html
import io
import json
import logging
import os
import secrets
import signal
import sqlite3
import sys
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from typing import Any

# ---------------------------------------------------------------------------
# Environment & Configuration Loading
# ---------------------------------------------------------------------------

BASE_DIR = Path(__file__).resolve().parent


def load_dotenv(env_path: Path) -> None:
    if not env_path.exists():
        return
    for raw_line in env_path.read_text(encoding="utf-8").splitlines():
        line = raw_line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, val = line.split("=", 1)
        key = key.strip()
        val = val.strip().strip('"').strip("'")
        if key and key not in os.environ:
            os.environ[key] = val


load_dotenv(BASE_DIR / ".env")

BOT_TOKEN = os.environ.get("TELEGRAM_BOT_TOKEN", "").strip()
FIREBASE_PROJECT_ID = os.environ.get("FIREBASE_PROJECT_ID", "equityy").strip()
FIREBASE_WEB_API_KEY = os.environ.get(
    "FIREBASE_WEB_API_KEY", "AIzaSyDaWrwkZ3nbKcIXVcF0XYJgR6qwI8HcEgs"
).strip()
SESSION_DB_PATH = str((BASE_DIR / os.environ.get("EQUITTY_BOT_DB", "equityy_bot_sessions.db")).resolve())

TELEGRAM_API_BASE = f"https://api.telegram.org/bot{BOT_TOKEN}"
IDENTITY_TOOLKIT_BASE = "https://identitytoolkit.googleapis.com/v1"
SECURE_TOKEN_BASE = "https://securetoken.googleapis.com/v1"
FIRESTORE_DOCS_BASE = (
    f"https://firestore.googleapis.com/v1/projects/{FIREBASE_PROJECT_ID}/databases/(default)/documents"
)

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s [%(levelname)s] %(message)s",
    handlers=[logging.StreamHandler(sys.stdout)],
)
log = logging.getLogger("equityy-bot")

CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"
MAX_TELEGRAM_TEXT = 3950


# ---------------------------------------------------------------------------
# Generic Helpers & Formatting
# ---------------------------------------------------------------------------

def h(text: Any) -> str:
    return html.escape(str(text if text is not None else ""))


def fmt_inr(amount: Any) -> str:
    try:
        val = float(amount or 0)
    except (TypeError, ValueError):
        val = 0.0
    neg = "-" if val < 0 else ""
    abs_val = abs(val)
    whole, frac = f"{abs_val:.2f}".split(".")
    if len(whole) > 3:
        last3 = whole[-3:]
        rest = whole[:-3]
        parts = []
        while len(rest) > 2:
            parts.append(rest[-2:])
            rest = rest[:-2]
        if rest:
            parts.append(rest)
        formatted = ",".join(reversed(parts)) + "," + last3
    else:
        formatted = whole
    return f"{neg}Rs. {formatted}.{frac}"


def gen_code(prefix: str) -> str:
    return f"{prefix}-" + "".join(secrets.choice(CODE_ALPHABET) for _ in range(6))


def gen_doc_id() -> str:
    return secrets.token_hex(10)


def today_iso() -> str:
    return dt.date.today().isoformat()


def is_valid_iso_date(val: str) -> bool:
    if not val or len(val) != 10:
        return False
    try:
        dt.date.fromisoformat(val)
        return True
    except ValueError:
        return False


def http_json(
    url: str,
    *,
    method: str = "GET",
    headers: dict[str, str] | None = None,
    body: dict[str, Any] | list[Any] | None = None,
    timeout: int = 35,
) -> tuple[int, dict[str, Any]]:
    req_headers = {"Accept": "application/json", **(headers or {})}
    data_bytes = None
    if body is not None:
        data_bytes = json.dumps(body).encode("utf-8")
        req_headers.setdefault("Content-Type", "application/json")
    req = urllib.request.Request(url, data=data_bytes, headers=req_headers, method=method)
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            raw = resp.read().decode("utf-8")
            return resp.status, (json.loads(raw) if raw else {})
    except urllib.error.HTTPError as err:
        raw = err.read().decode("utf-8", errors="replace")
        try:
            parsed = json.loads(raw)
        except json.JSONDecodeError:
            parsed = {"raw": raw}
        return err.code, parsed


# ---------------------------------------------------------------------------
# SQLite Per-Chat Session & Conversation State Store
# ---------------------------------------------------------------------------

class SessionStore:
    def __init__(self, db_path: str) -> None:
        self.db_path = db_path
        self._lock = threading.Lock()
        self._init_db()

    @contextlib.contextmanager
    def _connect(self):
        conn = sqlite3.connect(self.db_path, check_same_thread=False)
        conn.row_factory = sqlite3.Row
        try:
            with conn:
                yield conn
        finally:
            conn.close()

    def _init_db(self) -> None:
        with self._lock, self._connect() as conn:
            conn.execute(
                """
                CREATE TABLE IF NOT EXISTS sessions (
                    chat_id INTEGER PRIMARY KEY,
                    uid TEXT NOT NULL,
                    email TEXT NOT NULL,
                    id_token TEXT NOT NULL,
                    refresh_token TEXT NOT NULL,
                    expires_at REAL NOT NULL,
                    updated_at REAL NOT NULL
                )
                """
            )
            conn.execute(
                """
                CREATE TABLE IF NOT EXISTS conv_state (
                    chat_id INTEGER PRIMARY KEY,
                    flow TEXT NOT NULL,
                    step TEXT NOT NULL,
                    data_json TEXT NOT NULL,
                    updated_at REAL NOT NULL
                )
                """
            )
            conn.commit()

    def get_session(self, chat_id: int) -> dict[str, Any] | None:
        with self._lock, self._connect() as conn:
            row = conn.execute("SELECT * FROM sessions WHERE chat_id = ?", (chat_id,)).fetchone()
            return dict(row) if row else None

    def save_session(
        self, chat_id: int, uid: str, email: str, id_token: str, refresh_token: str, expires_in: int
    ) -> dict[str, Any]:
        now = time.time()
        expires_at = now + max(60, int(expires_in))
        with self._lock, self._connect() as conn:
            conn.execute(
                """
                INSERT INTO sessions (chat_id, uid, email, id_token, refresh_token, expires_at, updated_at)
                VALUES (?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(chat_id) DO UPDATE SET
                    uid = excluded.uid,
                    email = excluded.email,
                    id_token = excluded.id_token,
                    refresh_token = excluded.refresh_token,
                    expires_at = excluded.expires_at,
                    updated_at = excluded.updated_at
                """,
                (chat_id, uid, email, id_token, refresh_token, expires_at, now),
            )
            conn.commit()
        return self.get_session(chat_id) or {}

    def delete_session(self, chat_id: int) -> None:
        with self._lock, self._connect() as conn:
            conn.execute("DELETE FROM sessions WHERE chat_id = ?", (chat_id,))
            conn.commit()

    def get_state(self, chat_id: int) -> dict[str, Any] | None:
        with self._lock, self._connect() as conn:
            row = conn.execute("SELECT * FROM conv_state WHERE chat_id = ?", (chat_id,)).fetchone()
            if not row:
                return None
            return {
                "chat_id": row["chat_id"],
                "flow": row["flow"],
                "step": row["step"],
                "data": json.loads(row["data_json"]),
            }

    def set_state(self, chat_id: int, flow: str, step: str, data: dict[str, Any] | None = None) -> None:
        now = time.time()
        payload = json.dumps(data or {})
        with self._lock, self._connect() as conn:
            conn.execute(
                """
                INSERT INTO conv_state (chat_id, flow, step, data_json, updated_at)
                VALUES (?, ?, ?, ?, ?)
                ON CONFLICT(chat_id) DO UPDATE SET
                    flow = excluded.flow,
                    step = excluded.step,
                    data_json = excluded.data_json,
                    updated_at = excluded.updated_at
                """,
                (chat_id, flow, step, payload, now),
            )
            conn.commit()

    def clear_state(self, chat_id: int) -> None:
        with self._lock, self._connect() as conn:
            conn.execute("DELETE FROM conv_state WHERE chat_id = ?", (chat_id,))
            conn.commit()


# ---------------------------------------------------------------------------
# Firebase Auth + Firestore REST Client (Spark Plan Compatible)
# ---------------------------------------------------------------------------

class FirebaseClientError(Exception):
    pass


def firebase_sign_in(email: str, password: str) -> dict[str, Any]:
    url = f"{IDENTITY_TOOLKIT_BASE}/accounts:signInWithPassword?key={urllib.parse.quote(FIREBASE_WEB_API_KEY)}"
    status, data = http_json(
        url,
        method="POST",
        body={"email": email.strip(), "password": password, "returnSecureToken": True},
    )
    if status != 200 or "idToken" not in data:
        msg = data.get("error", {}).get("message", "Authentication failed.")
        friendly = {
            "EMAIL_NOT_FOUND": "No Equitty account exists for that email.",
            "INVALID_PASSWORD": "Incorrect password.",
            "INVALID_LOGIN_CREDENTIALS": "Invalid email or password.",
            "TOO_MANY_ATTEMPTS_TRY_LATER": "Too many failed login attempts. Try again later.",
            "USER_DISABLED": "This account is disabled.",
        }.get(msg, f"Firebase Auth error: {msg}")
        raise FirebaseClientError(friendly)
    return data


def firebase_refresh_token(refresh_token: str) -> dict[str, Any]:
    url = f"{SECURE_TOKEN_BASE}/token?key={urllib.parse.quote(FIREBASE_WEB_API_KEY)}"
    body_bytes = urllib.parse.urlencode(
        {"grant_type": "refresh_token", "refresh_token": refresh_token}
    ).encode("utf-8")
    req = urllib.request.Request(
        url,
        data=body_bytes,
        headers={"Content-Type": "application/x-www-form-urlencoded"},
        method="POST",
    )
    try:
        with urllib.request.urlopen(req, timeout=20) as resp:
            return json.loads(resp.read().decode("utf-8"))
    except urllib.error.HTTPError as err:
        raise FirebaseClientError(f"Session expired ({err.code}). Please /login again.") from err


def ensure_valid_session(sessions: SessionStore, chat_id: int) -> dict[str, Any]:
    sess = sessions.get_session(chat_id)
    if not sess:
        raise FirebaseClientError("You are not signed in yet. Send /login to connect your Equitty account.")
    if time.time() >= float(sess["expires_at"]) - 90:
        refreshed = firebase_refresh_token(sess["refresh_token"])
        sess = sessions.save_session(
            chat_id=chat_id,
            uid=refreshed["user_id"],
            email=sess["email"],
            id_token=refreshed["id_token"],
            refresh_token=refreshed["refresh_token"],
            expires_in=int(refreshed.get("expires_in", 3600)),
        )
    return sess


def decode_fs_value(val: dict[str, Any]) -> Any:
    if not isinstance(val, dict):
        return None
    if "stringValue" in val:
        return val["stringValue"]
    if "integerValue" in val:
        return int(val["integerValue"])
    if "doubleValue" in val:
        return float(val["doubleValue"])
    if "booleanValue" in val:
        return bool(val["booleanValue"])
    if "timestampValue" in val:
        return val["timestampValue"]
    if "nullValue" in val:
        return None
    if "arrayValue" in val:
        return [decode_fs_value(item) for item in val["arrayValue"].get("values", [])]
    if "mapValue" in val:
        return decode_fs_fields(val["mapValue"].get("fields", {}))
    return None


def decode_fs_fields(fields: dict[str, Any]) -> dict[str, Any]:
    return {k: decode_fs_value(v) for k, v in (fields or {}).items()}


def encode_fs_value(val: Any) -> dict[str, Any]:
    if val is None:
        return {"nullValue": None}
    if isinstance(val, bool):
        return {"booleanValue": val}
    if isinstance(val, int):
        return {"integerValue": str(val)}
    if isinstance(val, float):
        return {"doubleValue": val}
    if isinstance(val, str):
        return {"stringValue": val}
    if isinstance(val, list):
        return {"arrayValue": {"values": [encode_fs_value(x) for x in val]}}
    if isinstance(val, dict):
        return {"mapValue": {"fields": {str(k): encode_fs_value(v) for k, v in val.items()}}}
    return {"stringValue": str(val)}


def encode_fs_fields(data: dict[str, Any]) -> dict[str, Any]:
    return {k: encode_fs_value(v) for k, v in data.items()}


def fs_get_doc(uid: str, id_token: str, subpath: str) -> dict[str, Any] | None:
    url = f"{FIRESTORE_DOCS_BASE}/{subpath}"
    status, data = http_json(url, headers={"Authorization": f"Bearer {id_token}"})
    if status == 404:
        return None
    if status != 200:
        msg = data.get("error", {}).get("message", f"Firestore error {status}")
        raise FirebaseClientError(msg)
    out = decode_fs_fields(data.get("fields", {}))
    out["id"] = data["name"].rsplit("/", 1)[-1]
    return out


def fs_list_collection(uid: str, id_token: str, col_name: str, page_size: int = 300) -> list[dict[str, Any]]:
    docs: list[dict[str, Any]] = []
    page_token = ""
    while True:
        qs = f"pageSize={page_size}" + (f"&pageToken={urllib.parse.quote(page_token)}" if page_token else "")
        url = f"{FIRESTORE_DOCS_BASE}/users/{uid}/{col_name}?{qs}"
        status, data = http_json(url, headers={"Authorization": f"Bearer {id_token}"})
        if status == 404:
            return []
        if status != 200:
            msg = data.get("error", {}).get("message", f"Firestore error {status}")
            raise FirebaseClientError(msg)
        for doc in data.get("documents", []):
            item = decode_fs_fields(doc.get("fields", {}))
            item["id"] = doc["name"].rsplit("/", 1)[-1]
            docs.append(item)
        page_token = data.get("nextPageToken", "")
        if not page_token:
            break
    return docs


def fs_commit(id_token: str, writes: list[dict[str, Any]]) -> None:
    url = f"{FIRESTORE_DOCS_BASE}:commit"
    status, data = http_json(
        url,
        method="POST",
        headers={"Authorization": f"Bearer {id_token}"},
        body={"writes": writes},
    )
    if status != 200:
        msg = data.get("error", {}).get("message", f"Commit failed ({status})")
        raise FirebaseClientError(msg)


def doc_resource_name(uid: str, col_name: str, doc_id: str) -> str:
    return f"projects/{FIREBASE_PROJECT_ID}/databases/(default)/documents/users/{uid}/{col_name}/{doc_id}"


def make_write_doc(
    uid: str,
    col_name: str,
    doc_id: str,
    fields: dict[str, Any],
    *,
    server_time_fields: list[str] | None = None,
    update_mask: list[str] | None = None,
) -> dict[str, Any]:
    encoded_fields = encode_fs_fields(fields)
    if server_time_fields:
        for f in server_time_fields:
            encoded_fields[f] = {"timestampValue": "1970-01-01T00:00:00Z"}
    write: dict[str, Any] = {
        "update": {
            "name": doc_resource_name(uid, col_name, doc_id),
            "fields": encoded_fields,
        }
    }
    if update_mask:
        write["updateMask"] = {"fieldPaths": update_mask}
    if server_time_fields:
        write["updateTransforms"] = [
            {"fieldPath": f, "setToServerValue": "REQUEST_TIME"} for f in server_time_fields
        ]
    return write


def build_audit_write(uid: str, action: str, entity_type: str, entity_id: str, summary: str) -> dict[str, Any]:
    return make_write_doc(
        uid,
        "auditLogs",
        gen_doc_id(),
        {
            "ownerUid": uid,
            "action": action[:80],
            "entityType": entity_type[:60],
            "entityId": entity_id[:128],
            "summary": summary[:300],
            "createdAt": None,
        },
        server_time_fields=["createdAt"],
    )


def unify_transactions(
    ledger: list[dict[str, Any]],
    ipo_txs: list[dict[str, Any]],
    ipo_refunds: list[dict[str, Any]],
) -> list[dict[str, Any]]:
    rows: list[dict[str, Any]] = []
    for l in ledger:
        rows.append(
            {
                "date": l.get("date", ""),
                "customerId": l.get("customerId", ""),
                "customerName": l.get("customerName", ""),
                "source": "Trading Ledger",
                "type": l.get("transactionType", ""),
                "account": l.get("tradingAccountLabel", ""),
                "debit": float(l.get("debitAmount") or 0),
                "credit": float(l.get("creditAmount") or 0),
                "ref": l.get("referenceNumber") or l.get("ledgerCode", ""),
                "notes": l.get("description") or l.get("adjustmentReason", ""),
            }
        )
    for tx in ipo_txs:
        net = float(tx.get("netAmount") or 0)
        is_buy = tx.get("transactionType") == "Buy"
        charges_note = (
            "Charges: NA (Pending)"
            if tx.get("transactionType") == "Sell" and tx.get("settlementStatus") == "Pending"
            else f"Charges: {float(tx.get('brokerage') or 0) + float(tx.get('otherCharges') or 0):.2f}"
        )
        rows.append(
            {
                "date": tx.get("transactionDate", ""),
                "customerId": tx.get("customerId", ""),
                "customerName": tx.get("customerName", ""),
                "source": "IPO Trade",
                "type": tx.get("transactionType", ""),
                "account": f"{tx.get('ipoName', '')} - {tx.get('tradingAccountLabel', '')}".strip(" -"),
                "debit": net if is_buy else 0.0,
                "credit": net if not is_buy else 0.0,
                "ref": tx.get("txCode", ""),
                "notes": f"{tx.get('quantity', 0)} @ {tx.get('pricePerShare', 0)} ({charges_note})",
            }
        )
    for r in ipo_refunds:
        amt = float(r.get("refundAmount") or 0)
        rows.append(
            {
                "date": r.get("refundDate", ""),
                "customerId": r.get("customerId", ""),
                "customerName": r.get("customerName", ""),
                "source": "IPO Refund",
                "type": r.get("refundStatus", "Completed"),
                "account": f"{r.get('ipoName', '')} - {r.get('bankAccountLabel', '')}".strip(" -"),
                "debit": 0.0,
                "credit": amt,
                "ref": r.get("referenceNumber") or r.get("txCode", ""),
                "notes": r.get("notes", ""),
            }
        )
    rows.sort(key=lambda x: str(x.get("date", "")), reverse=True)
    return rows


# ---------------------------------------------------------------------------
# Telegram Bot API Primitives (with Multipart Upload & Auto-Split)
# ---------------------------------------------------------------------------

def tg_call(method: str, payload: dict[str, Any] | None = None, timeout: int = 40) -> dict[str, Any]:
    url = f"{TELEGRAM_API_BASE}/{method}"
    status, data = http_json(url, method="POST", body=payload or {}, timeout=timeout)
    if not data.get("ok"):
        log.warning("Telegram %s error (%s): %s", method, status, data.get("description", data))
    return data


def tg_send_message(
    chat_id: int,
    text: str,
    *,
    reply_markup: dict[str, Any] | None = None,
    parse_mode: str = "HTML",
) -> None:
    chunks: list[str] = []
    remaining = text
    while len(remaining) > MAX_TELEGRAM_TEXT:
        split_at = remaining.rfind("\n", 0, MAX_TELEGRAM_TEXT)
        if split_at <= 0:
            split_at = MAX_TELEGRAM_TEXT
        chunks.append(remaining[:split_at])
        remaining = remaining[split_at:].lstrip("\n")
    chunks.append(remaining)

    for idx, chunk in enumerate(chunks):
        payload: dict[str, Any] = {
            "chat_id": chat_id,
            "text": chunk,
            "parse_mode": parse_mode,
            "disable_web_page_preview": True,
        }
        if reply_markup and idx == len(chunks) - 1:
            payload["reply_markup"] = reply_markup
        res = tg_call("sendMessage", payload)
        if not res.get("ok") and parse_mode == "HTML":
            payload.pop("parse_mode", None)
            tg_call("sendMessage", payload)


def tg_edit_message(
    chat_id: int,
    message_id: int,
    text: str,
    *,
    reply_markup: dict[str, Any] | None = None,
) -> None:
    clipped = text[:MAX_TELEGRAM_TEXT]
    payload: dict[str, Any] = {
        "chat_id": chat_id,
        "message_id": message_id,
        "text": clipped,
        "parse_mode": "HTML",
        "disable_web_page_preview": True,
    }
    if reply_markup is not None:
        payload["reply_markup"] = reply_markup
    res = tg_call("editMessageText", payload)
    if not res.get("ok"):
        desc = str(res.get("description", "")).lower()
        if "message is not modified" in desc:
            return
        tg_send_message(chat_id, clipped, reply_markup=reply_markup)


def tg_send_csv(chat_id: int, filename: str, csv_text: str, caption: str) -> None:
    boundary = "----EquittyBoundary" + secrets.token_hex(8)
    parts: list[bytes] = []

    def add_field(name: str, value: str) -> None:
        parts.append(
            f"--{boundary}\r\nContent-Disposition: form-data; name=\"{name}\"\r\n\r\n{value}\r\n".encode("utf-8")
        )

    add_field("chat_id", str(chat_id))
    add_field("caption", caption[:1024])
    parts.append(
        (
            f"--{boundary}\r\n"
            f'Content-Disposition: form-data; name="document"; filename="{filename}"\r\n'
            f"Content-Type: text/csv; charset=utf-8\r\n\r\n"
        ).encode("utf-8")
        + csv_text.encode("utf-8")
        + b"\r\n"
    )
    parts.append(f"--{boundary}--\r\n".encode("utf-8"))
    body = b"".join(parts)

    req = urllib.request.Request(
        f"{TELEGRAM_API_BASE}/sendDocument",
        data=body,
        headers={"Content-Type": f"multipart/form-data; boundary={boundary}"},
        method="POST",
    )
    with urllib.request.urlopen(req, timeout=30) as resp:
        resp.read()


def main_menu_keyboard(logged_in: bool) -> dict[str, Any]:
    if not logged_in:
        return {
            "inline_keyboard": [
                [{"text": "Sign In to Equitty", "callback_data": "act:login"}],
                [
                    {"text": "IPO Calculator", "callback_data": "nav:calc"},
                    {"text": "Help & Commands", "callback_data": "nav:help"},
                ],
                [{"text": "Open Web App", "url": "https://equityy.web.app"}],
            ]
        }
    return {
        "inline_keyboard": [
            [
                {"text": "Financial Summary", "callback_data": "nav:summary"},
                {"text": "Alerts", "callback_data": "nav:alerts"},
            ],
            [
                {"text": "Customers", "callback_data": "nav:customers:0"},
                {"text": "IPO Master", "callback_data": "nav:ipos"},
            ],
            [
                {"text": "Allotments", "callback_data": "nav:allotments"},
                {"text": "Pending Refunds", "callback_data": "nav:pending"},
            ],
            [
                {"text": "Trading Accounts", "callback_data": "nav:trading"},
                {"text": "Transactions", "callback_data": "nav:tx:0"},
            ],
            [
                {"text": "Fixed Deposits", "callback_data": "nav:fds"},
                {"text": "Mutual Funds", "callback_data": "nav:mfs"},
            ],
            [
                {"text": "Calculators", "callback_data": "nav:calc"},
                {"text": "Export CSV", "callback_data": "nav:export"},
            ],
        ]
    }


# ---------------------------------------------------------------------------
# Bot Application Controller
# ---------------------------------------------------------------------------

class EquittyTelegramBot:
    def __init__(self, sessions: SessionStore) -> None:
        self.sessions = sessions

    # ---- High-Level Renderers ----

    def render_summary(self, sess: dict[str, Any]) -> tuple[str, dict[str, Any]]:
        uid, tok = sess["uid"], sess["id_token"]
        customers = fs_list_collection(uid, tok, "customers")
        trading = fs_list_collection(uid, tok, "tradingAccounts")
        apps = fs_list_collection(uid, tok, "ipoApplications")
        ipo_txs = fs_list_collection(uid, tok, "ipoTransactions")
        refunds = fs_list_collection(uid, tok, "ipoRefunds")
        ledger = fs_list_collection(uid, tok, "tradingLedger")
        fds = fs_list_collection(uid, tok, "fixedDeposits")
        mfs = fs_list_collection(uid, tok, "mutualFunds")

        active_custs = sum(1 for c in customers if c.get("status") != "archived")
        trading_bal = sum(float(t.get("currentBalance") or 0) for t in trading if t.get("status") != "archived")
        ipo_invested = sum(float(a.get("appliedAmount") or 0) for a in apps)
        pending_txs = [tx for tx in ipo_txs if tx.get("transactionType") == "Sell" and tx.get("settlementStatus") == "Pending"]
        pending_amt = sum(float(tx.get("grossAmount") or tx.get("netAmount") or 0) for tx in pending_txs)

        active_fds = [f for f in fds if f.get("status") == "Active"]
        fd_principal = sum(float(f.get("principalAmount") or 0) for f in active_fds)
        active_mfs = [m for m in mfs if m.get("status") != "Redeemed"]
        mf_invested = sum(float(m.get("investedAmount") or 0) for m in active_mfs)

        unified = unify_transactions(ledger, ipo_txs, refunds)
        credits = sum(r["credit"] for r in unified)
        debits = sum(r["debit"] for r in unified)

        msg = (
            "<b>Equitty Portfolio Summary</b>\n"
            f"Account: <code>{h(sess['email'])}</code>\n"
            "────────────────────────\n"
            f"• <b>Active Customers:</b> {active_custs} ({len(customers)} total)\n"
            f"• <b>Trading Cash Balance:</b> {h(fmt_inr(trading_bal))}\n"
            f"• <b>IPO Allotment Value:</b> {h(fmt_inr(ipo_invested))}\n"
            f"• <b>Pending Sell Refunds:</b> {h(fmt_inr(pending_amt))} ({len(pending_txs)} trade(s))\n"
            f"• <b>Active FD Principal:</b> {h(fmt_inr(fd_principal))} ({len(active_fds)} FD(s))\n"
            f"• <b>Mutual Funds Invested:</b> {h(fmt_inr(mf_invested))} ({len(active_mfs)} folio(s))\n"
            "────────────────────────\n"
            f"• <b>Total Credits:</b> {h(fmt_inr(credits))}\n"
            f"• <b>Total Debits:</b> {h(fmt_inr(debits))}"
        )
        kb = {
            "inline_keyboard": [
                [
                    {"text": f"Pending Refunds ({len(pending_txs)})", "callback_data": "nav:pending"},
                    {"text": "Alerts", "callback_data": "nav:alerts"},
                ],
                [{"text": "Main Menu", "callback_data": "nav:menu"}],
            ]
        }
        return msg, kb

    def render_customers_page(self, sess: dict[str, Any], page: int = 0) -> tuple[str, dict[str, Any]]:
        customers = fs_list_collection(sess["uid"], sess["id_token"], "customers")
        customers.sort(key=lambda c: str(c.get("customerCode", "")))
        per_page = 6
        total = len(customers)
        if total == 0:
            return (
                "<b>Customers</b>\nNo customers found in your workspace yet.",
                {"inline_keyboard": [[{"text": "Main Menu", "callback_data": "nav:menu"}]]},
            )
        max_page = max(0, (total - 1) // per_page)
        page = max(0, min(page, max_page))
        slice_rows = customers[page * per_page : (page + 1) * per_page]

        lines = [f"<b>Customers ({total})</b> — Page {page + 1}/{max_page + 1}\nTap any customer to inspect accounts &amp; holdings:"]
        buttons: list[list[dict[str, str]]] = []
        for c in slice_rows:
            status = "Active" if c.get("status") != "archived" else "Archived"
            code = c.get("customerCode", "")
            name = c.get("displayName") or c.get("fullName") or "Unnamed"
            lines.append(f"• <code>{h(code)}</code> <b>{h(name)}</b> ({status})")
            buttons.append([{"text": f"{code} · {name}"[:36], "callback_data": f"cust:{c['id']}"}])

        nav_row: list[dict[str, str]] = []
        if page > 0:
            nav_row.append({"text": "← Prev", "callback_data": f"nav:customers:{page - 1}"})
        if page < max_page:
            nav_row.append({"text": "Next →", "callback_data": f"nav:customers:{page + 1}"})
        if nav_row:
            buttons.append(nav_row)
        buttons.append([{"text": "Main Menu", "callback_data": "nav:menu"}])
        return "\n".join(lines), {"inline_keyboard": buttons}

    def render_customer_detail(self, sess: dict[str, Any], cust_id: str) -> tuple[str, dict[str, Any]]:
        uid, tok = sess["uid"], sess["id_token"]
        cust = fs_get_doc(uid, tok, f"users/{uid}/customers/{cust_id}")
        if not cust:
            return "Customer not found.", {"inline_keyboard": [[{"text": "Customers", "callback_data": "nav:customers:0"}]]}

        banks = [b for b in fs_list_collection(uid, tok, "bankAccounts") if b.get("customerId") == cust_id]
        trading = [t for t in fs_list_collection(uid, tok, "tradingAccounts") if t.get("customerId") == cust_id]
        cards = [c for c in fs_list_collection(uid, tok, "cards") if c.get("customerId") == cust_id]
        fds = [f for f in fs_list_collection(uid, tok, "fixedDeposits") if f.get("customerId") == cust_id]
        mfs = [m for m in fs_list_collection(uid, tok, "mutualFunds") if m.get("customerId") == cust_id]
        apps = [a for a in fs_list_collection(uid, tok, "ipoApplications") if a.get("customerId") == cust_id]

        lines = [
            f"<b>{h(cust.get('fullName') or cust.get('displayName'))}</b> (<code>{h(cust.get('customerCode', ''))}</code>)",
            f"Status: <b>{h(cust.get('status', 'active').title())}</b> | Mobile: {h(cust.get('mobile') or '—')}",
            f"PAN: <code>{h(cust.get('panMasked') or '—')}</code> | Aadhaar: <code>{h(cust.get('aadhaarMasked') or '—')}</code>",
            "",
            f"<b>Bank Accounts ({len(banks)}):</b>",
        ]
        for b in banks[:5]:
            lines.append(f"• {h(b.get('bankName'))} (<code>{h(b.get('accountNumberMasked') or '****')}</code> · {h(b.get('ifscCode'))})")
        if not banks:
            lines.append("• None linked")

        lines.append(f"\n<b>Trading Accounts ({len(trading)}):</b>")
        for t in trading[:5]:
            lines.append(
                f"• {h(t.get('brokerName'))} ({h(t.get('tradingCode'))} · {h(t.get('depository'))}): "
                f"<b>{h(fmt_inr(t.get('currentBalance')))}</b>"
            )
        if not trading:
            lines.append("• None linked")

        if cards:
            lines.append(f"\n<b>Cards ({len(cards)}):</b> " + ", ".join(f"{h(c.get('issuerBank') or c.get('cardName') or '')} ••••{h(c.get('lastFourDigits'))}" for c in cards[:4]))
        lines.append(f"\n<b>Holdings:</b> {len(apps)} IPO Allotment(s) · {len(fds)} FD(s) · {len(mfs)} MF folio(s)")

        kb = {
            "inline_keyboard": [
                [{"text": "← All Customers", "callback_data": "nav:customers:0"}, {"text": "Main Menu", "callback_data": "nav:menu"}]
            ]
        }
        return "\n".join(lines), kb

    def render_ipos(self, sess: dict[str, Any]) -> tuple[str, dict[str, Any]]:
        ipos = fs_list_collection(sess["uid"], sess["id_token"], "ipos")
        ipos.sort(key=lambda i: str(i.get("allotmentDate") or ""), reverse=True)
        lines = [f"<b>IPO Master ({len(ipos)})</b>"]
        for i in ipos[:15]:
            lines.append(
                f"• <b>{h(i.get('ipoName'))}</b> (<code>{h(i.get('ipoCode'))}</code>)\n"
                f"  Band: {h(fmt_inr(i.get('priceBandMin')))} – {h(fmt_inr(i.get('priceBandMax')))} | "
                f"Lot: {i.get('lotSize')} | Allot: {h(i.get('allotmentDate') or 'TBD')}"
            )
        if not ipos:
            lines.append("No IPO Master records yet.")
        kb = {
            "inline_keyboard": [
                [{"text": "+ Add IPO Master", "callback_data": "act:add_ipo"}],
                [
                    {"text": "Allotments", "callback_data": "nav:allotments"},
                    {"text": "Pending Refunds", "callback_data": "nav:pending"},
                ],
                [{"text": "Main Menu", "callback_data": "nav:menu"}],
            ]
        }
        return "\n".join(lines), kb

    def render_allotments(self, sess: dict[str, Any]) -> tuple[str, dict[str, Any]]:
        apps = fs_list_collection(sess["uid"], sess["id_token"], "ipoApplications")
        apps.sort(key=lambda a: str(a.get("applicationDate") or ""), reverse=True)
        lines = [f"<b>IPO Allotments ({len(apps)})</b>"]
        for a in apps[:15]:
            lines.append(
                f"• <b>{h(a.get('ipoName'))}</b> — {h(a.get('customerName'))}\n"
                f"  {a.get('lotsApplied', 0)} lot(s) · {a.get('allottedQuantity', 0)} shares · "
                f"{h(fmt_inr(a.get('allottedAmount') or a.get('appliedAmount')))} [{h(a.get('applicationStatus'))}]"
            )
        if not apps:
            lines.append("No allotments recorded.")
        return "\n".join(lines), {"inline_keyboard": [[{"text": "IPO Master", "callback_data": "nav:ipos"}, {"text": "Main Menu", "callback_data": "nav:menu"}]]}

    def render_pending_refunds(self, sess: dict[str, Any]) -> tuple[str, dict[str, Any]]:
        txs = fs_list_collection(sess["uid"], sess["id_token"], "ipoTransactions")
        pending = [tx for tx in txs if tx.get("transactionType") == "Sell" and tx.get("settlementStatus") == "Pending"]
        lines = [f"<b>Pending Sell Settlements / Refunds ({len(pending)})</b>"]
        buttons: list[list[dict[str, str]]] = []
        for tx in pending[:10]:
            gross = float(tx.get("grossAmount") or tx.get("netAmount") or 0)
            lines.append(
                f"• <code>{h(tx.get('txCode'))}</code> <b>{h(tx.get('ipoName'))}</b> — {h(tx.get('customerName'))}\n"
                f"  {tx.get('quantity', 0)} shares | Gross Sale: <b>{h(fmt_inr(gross))}</b> | Brokerage: <i>NA (Pending)</i>"
            )
            buttons.append([{"text": f"Settle {tx.get('txCode')} ({tx.get('ipoName')})"[:38], "callback_data": f"settle:{tx['id']}"}])
        if not pending:
            lines.append("All IPO Sell settlements are up to date!")
        buttons.append([{"text": "IPO Refunds", "callback_data": "nav:refunds"}, {"text": "Main Menu", "callback_data": "nav:menu"}])
        return "\n".join(lines), {"inline_keyboard": buttons}

    def render_trading(self, sess: dict[str, Any]) -> tuple[str, dict[str, Any]]:
        accts = fs_list_collection(sess["uid"], sess["id_token"], "tradingAccounts")
        lines = [f"<b>Trading &amp; Demat Accounts ({len(accts)})</b>"]
        buttons: list[list[dict[str, str]]] = []
        for t in accts[:12]:
            lines.append(
                f"• <b>{h(t.get('brokerName'))}</b> (<code>{h(t.get('tradingCode'))}</code> · {h(t.get('depository'))}) — {h(t.get('customerName'))}\n"
                f"  Closing Balance: <b>{h(fmt_inr(t.get('currentBalance')))}</b>"
            )
            buttons.append([{"text": f"+ Ledger Entry ({t.get('brokerName')} · {t.get('tradingCode')})"[:38], "callback_data": f"addldg:{t['id']}"}])
        if not accts:
            lines.append("No trading accounts configured.")
        buttons.append([{"text": "Recent Ledger", "callback_data": "nav:ledger"}, {"text": "Main Menu", "callback_data": "nav:menu"}])
        return "\n".join(lines), {"inline_keyboard": buttons}

    def render_fds(self, sess: dict[str, Any]) -> tuple[str, dict[str, Any]]:
        fds = fs_list_collection(sess["uid"], sess["id_token"], "fixedDeposits")
        fds.sort(key=lambda f: str(f.get("maturityDate") or "9999-99-99"))
        lines = [f"<b>Fixed Deposits ({len(fds)})</b>"]
        for f in fds[:15]:
            lines.append(
                f"• <code>{h(f.get('fdNumber'))}</code> {h(f.get('customerName'))} ({h(f.get('bankName'))})\n"
                f"  Principal: <b>{h(fmt_inr(f.get('principalAmount')))}</b> @ {f.get('interestRate')}% | "
                f"Mat: {h(f.get('maturityDate'))} -> {h(fmt_inr(f.get('maturityAmount')))} [{h(f.get('status'))}]"
            )
        if not fds:
            lines.append("No fixed deposits recorded.")
        return "\n".join(lines), {"inline_keyboard": [[{"text": "Upcoming Maturities", "callback_data": "nav:maturities"}, {"text": "Main Menu", "callback_data": "nav:menu"}]]}

    def render_mfs(self, sess: dict[str, Any]) -> tuple[str, dict[str, Any]]:
        mfs = fs_list_collection(sess["uid"], sess["id_token"], "mutualFunds")
        lines = [f"<b>Mutual Funds ({len(mfs)})</b>"]
        for m in mfs[:15]:
            val = m.get("manualValuation")
            val_text = f" | Manual Val: <b>{h(fmt_inr(val))}</b>" if isinstance(val, (int, float)) else ""
            lines.append(
                f"• <b>{h(m.get('schemeName'))}</b> ({h(m.get('customerName'))})\n"
                f"  Folio: <code>{h(m.get('folioNumber'))}</code> | Units: {m.get('currentUnits')} | "
                f"Invested: {h(fmt_inr(m.get('investedAmount')))}{val_text} [{h(m.get('status'))}]"
            )
        if not mfs:
            lines.append("No mutual funds recorded.")
        return "\n".join(lines), {"inline_keyboard": [[{"text": "Main Menu", "callback_data": "nav:menu"}]]}

    def render_transactions_page(self, sess: dict[str, Any], page: int = 0) -> tuple[str, dict[str, Any]]:
        uid, tok = sess["uid"], sess["id_token"]
        unified = unify_transactions(
            fs_list_collection(uid, tok, "tradingLedger"),
            fs_list_collection(uid, tok, "ipoTransactions"),
            fs_list_collection(uid, tok, "ipoRefunds"),
        )
        per_page = 8
        total = len(unified)
        if total == 0:
            return "<b>Transactions</b>\nNo transactions found.", {"inline_keyboard": [[{"text": "Main Menu", "callback_data": "nav:menu"}]]}
        max_page = max(0, (total - 1) // per_page)
        page = max(0, min(page, max_page))
        slice_rows = unified[page * per_page : (page + 1) * per_page]

        lines = [f"<b>Unified Transactions ({total})</b> — Page {page + 1}/{max_page + 1}"]
        for r in slice_rows:
            amt_txt = f"+{fmt_inr(r['credit'])}" if r["credit"] > 0 else f"-{fmt_inr(r['debit'])}"
            lines.append(
                f"• <b>{h(r['date'])}</b> [{h(r['source'])}] {h(r['type'])}: <b>{h(amt_txt)}</b>\n"
                f"  {h(r['customerName'])} · {h(r['account'])} ({h(r['ref'])})"
            )
        buttons: list[list[dict[str, str]]] = []
        nav_row: list[dict[str, str]] = []
        if page > 0:
            nav_row.append({"text": "← Prev", "callback_data": f"nav:tx:{page - 1}"})
        if page < max_page:
            nav_row.append({"text": "Next →", "callback_data": f"nav:tx:{page + 1}"})
        if nav_row:
            buttons.append(nav_row)
        buttons.append([{"text": "Export Transactions CSV", "callback_data": "exp:transactions"}, {"text": "Main Menu", "callback_data": "nav:menu"}])
        return "\n".join(lines), {"inline_keyboard": buttons}

    def render_alerts(self, sess: dict[str, Any]) -> tuple[str, dict[str, Any]]:
        uid, tok = sess["uid"], sess["id_token"]
        fds = fs_list_collection(uid, tok, "fixedDeposits")
        ipo_txs = fs_list_collection(uid, tok, "ipoTransactions")
        profile = fs_get_doc(uid, tok, f"users/{uid}") or {}

        today = dt.date.today()
        cutoff = today + dt.timedelta(days=30)
        upcoming_fds = []
        for f in fds:
            if f.get("status") == "Active" and is_valid_iso_date(str(f.get("maturityDate", ""))):
                md = dt.date.fromisoformat(f["maturityDate"])
                if today <= md <= cutoff:
                    upcoming_fds.append(f)

        pending_sells = [tx for tx in ipo_txs if tx.get("transactionType") == "Sell" and tx.get("settlementStatus") == "Pending"]

        lines = ["<b>Portfolio Alerts &amp; Action Items</b>", "────────────────────────"]
        if not profile.get("emailVerified"):
            lines.append("• <b>Email Unverified:</b> Verify your Equitty account email to keep recovery enabled.")
        lines.append(f"• <b>Pending Sell IPO Refunds:</b> {len(pending_sells)} trade(s) waiting for settlement.")
        for tx in pending_sells[:5]:
            lines.append(f"   - {h(tx.get('txCode'))}: {h(tx.get('ipoName'))} ({h(tx.get('customerName'))})")
        lines.append(f"• <b>FD Maturities (&lt;= 30 days):</b> {len(upcoming_fds)} deposit(s).")
        for f in upcoming_fds[:5]:
            lines.append(f"   - {h(f.get('fdNumber'))} matures {h(f.get('maturityDate'))} ({h(fmt_inr(f.get('maturityAmount')))})")
        if len(pending_sells) == 0 and len(upcoming_fds) == 0 and profile.get("emailVerified"):
            lines.append("All clear! No pending settlements or imminent maturities.")

        kb = {
            "inline_keyboard": [
                [{"text": "Settle Pending Refunds", "callback_data": "nav:pending"}],
                [{"text": "Main Menu", "callback_data": "nav:menu"}],
            ]
        }
        return "\n".join(lines), kb

    # ---- CSV Export ----

    def handle_export(self, chat_id: int, sess: dict[str, Any], target: str) -> None:
        uid, tok = sess["uid"], sess["id_token"]
        target = target.lower().strip()
        buf = io.StringIO()
        writer = csv.writer(buf)

        if target == "customers":
            rows = fs_list_collection(uid, tok, "customers")
            writer.writerow(["Customer Code", "Display Name", "Full Name", "Status", "Mobile", "Email", "PAN Masked", "Aadhaar Masked"])
            for r in rows:
                writer.writerow([r.get("customerCode"), r.get("displayName"), r.get("fullName"), r.get("status"), r.get("mobile"), r.get("email"), r.get("panMasked"), r.get("aadhaarMasked")])
        elif target == "transactions":
            rows = unify_transactions(
                fs_list_collection(uid, tok, "tradingLedger"),
                fs_list_collection(uid, tok, "ipoTransactions"),
                fs_list_collection(uid, tok, "ipoRefunds"),
            )
            writer.writerow(["Date", "Source", "Type", "Customer", "Account", "Debit", "Credit", "Reference", "Notes"])
            for r in rows:
                writer.writerow([r["date"], r["source"], r["type"], r["customerName"], r["account"], r["debit"], r["credit"], r["ref"], r["notes"]])
        elif target == "ipos":
            rows = fs_list_collection(uid, tok, "ipos")
            writer.writerow(["IPO Code", "IPO Name", "Price Min", "Price Max", "Lot Size", "Allotment Date"])
            for r in rows:
                writer.writerow([r.get("ipoCode"), r.get("ipoName"), r.get("priceBandMin"), r.get("priceBandMax"), r.get("lotSize"), r.get("allotmentDate")])
        elif target == "fds":
            rows = fs_list_collection(uid, tok, "fixedDeposits")
            writer.writerow(["FD Number", "Customer", "Bank", "Principal", "Rate %", "Start Date", "Maturity Date", "Maturity Amount", "Status"])
            for r in rows:
                writer.writerow([r.get("fdNumber"), r.get("customerName"), r.get("bankName"), r.get("principalAmount"), r.get("interestRate"), r.get("startDate"), r.get("maturityDate"), r.get("maturityAmount"), r.get("status")])
        elif target == "mfs":
            rows = fs_list_collection(uid, tok, "mutualFunds")
            writer.writerow(["Customer", "AMC", "Scheme", "Folio", "Type", "Invested Amount", "Current Units", "Manual Valuation", "Status"])
            for r in rows:
                writer.writerow([r.get("customerName"), r.get("amcName"), r.get("schemeName"), r.get("folioNumber"), r.get("investmentType"), r.get("investedAmount"), r.get("currentUnits"), r.get("manualValuation"), r.get("status")])
        else:
            tg_send_message(chat_id, "Choose one: <code>/export customers</code>, <code>transactions</code>, <code>ipos</code>, <code>fds</code>, or <code>mfs</code>.")
            return

        tg_send_csv(chat_id, f"equityy_{target}_{today_iso()}.csv", buf.getvalue(), f"Equitty {target.upper()} export ({len(rows)} row(s))")

    # ---- Guided Conversation Flows ----

    def process_flow_step(self, chat_id: int, text: str, state: dict[str, Any], message_id: int) -> None:
        flow = state["flow"]
        step = state["step"]
        data = state["data"]
        val = text.strip()

        if val.lower() in {"/cancel", "cancel"}:
            self.sessions.clear_state(chat_id)
            tg_send_message(chat_id, "Cancelled current action.", reply_markup=main_menu_keyboard(bool(self.sessions.get_session(chat_id))))
            return

        if flow == "login":
            if step == "email":
                if "@" not in val or "." not in val:
                    tg_send_message(chat_id, "Please enter a valid email address (or /cancel):")
                    return
                self.sessions.set_state(chat_id, "login", "password", {"email": val})
                tg_send_message(chat_id, f"Email: <code>{h(val)}</code>\nNow reply with your Equitty <b>password</b> (this message will be auto-deleted for privacy):")
                return
            if step == "password":
                # Best-effort delete plaintext password message
                tg_call("deleteMessage", {"chat_id": chat_id, "message_id": message_id})
                self.sessions.clear_state(chat_id)
                try:
                    auth = firebase_sign_in(data["email"], val)
                    self.sessions.save_session(
                        chat_id,
                        uid=auth["localId"],
                        email=auth.get("email", data["email"]),
                        id_token=auth["idToken"],
                        refresh_token=auth["refreshToken"],
                        expires_in=int(auth.get("expiresIn", 3600)),
                    )
                    tg_send_message(
                        chat_id,
                        f"Signed in as <code>{h(auth.get('email', data['email']))}</code>.\nUse the menu below to manage your Equitty portfolio:",
                        reply_markup=main_menu_keyboard(True),
                    )
                except FirebaseClientError as err:
                    tg_send_message(chat_id, f"Sign-in failed: {h(err)}\nTry /login again.")
                return

        sess = ensure_valid_session(self.sessions, chat_id)
        uid, tok = sess["uid"], sess["id_token"]

        if flow == "add_ipo":
            if step == "name":
                if len(val) < 2 or len(val) > 120:
                    tg_send_message(chat_id, "IPO Name must be 2–120 characters. Try again:")
                    return
                data["ipoName"] = val
                self.sessions.set_state(chat_id, "add_ipo", "min_price", data)
                tg_send_message(chat_id, "Enter <b>Minimum Price Band (INR)</b> (e.g. <code>420</code>):")
                return
            if step == "min_price":
                try:
                    num = round(float(val), 2)
                    assert 0 <= num <= 10000000
                except Exception:
                    tg_send_message(chat_id, "Enter a valid non-negative number:")
                    return
                data["priceBandMin"] = num
                self.sessions.set_state(chat_id, "add_ipo", "max_price", data)
                tg_send_message(chat_id, f"Enter <b>Maximum Price Band (INR)</b> (&gt;= {num}):")
                return
            if step == "max_price":
                try:
                    num = round(float(val), 2)
                    assert data["priceBandMin"] <= num <= 10000000
                except Exception:
                    tg_send_message(chat_id, f"Enter a valid price &gt;= {data['priceBandMin']}:")
                    return
                data["priceBandMax"] = num
                self.sessions.set_state(chat_id, "add_ipo", "lot_size", data)
                tg_send_message(chat_id, "Enter <b>Lot Size</b> (integer shares, e.g. <code>33</code>):")
                return
            if step == "lot_size":
                try:
                    lot = int(val)
                    assert 1 <= lot <= 10000000
                except Exception:
                    tg_send_message(chat_id, "Enter a positive whole number for Lot Size:")
                    return
                data["lotSize"] = lot
                self.sessions.set_state(chat_id, "add_ipo", "allot_date", data)
                tg_send_message(chat_id, "Enter <b>Allotment Date</b> (<code>YYYY-MM-DD</code>) or type <code>skip</code>:")
                return
            if step == "allot_date":
                allot_date = "" if val.lower() == "skip" else val
                if allot_date and not is_valid_iso_date(allot_date):
                    tg_send_message(chat_id, "Invalid date. Use <code>YYYY-MM-DD</code> or <code>skip</code>:")
                    return
                self.sessions.clear_state(chat_id)
                ipo_id = gen_doc_id()
                ipo_code = gen_code("IPO")
                doc_fields = {
                    "ownerUid": uid,
                    "ipoCode": ipo_code,
                    "companyName": data["ipoName"],
                    "ipoName": data["ipoName"],
                    "ipoType": "Mainboard",
                    "openDate": "",
                    "closeDate": "",
                    "allotmentDate": allot_date,
                    "listingDate": "",
                    "priceBandMin": float(data["priceBandMin"]),
                    "priceBandMax": float(data["priceBandMax"]),
                    "lotSize": int(data["lotSize"]),
                    "issueSize": "",
                    "notes": "Created via Telegram Bot",
                    "createdAt": None,
                    "updatedAt": None,
                }
                fs_commit(
                    tok,
                    [
                        make_write_doc(uid, "ipos", ipo_id, doc_fields, server_time_fields=["createdAt", "updatedAt"]),
                        build_audit_write(uid, "IPO_CREATED", "ipo", ipo_id, f"Added IPO {data['ipoName']} via Telegram"),
                    ],
                )
                tg_send_message(
                    chat_id,
                    f"Created IPO Master <b>{h(data['ipoName'])}</b> (<code>{ipo_code}</code>)!\n"
                    f"Band: {h(fmt_inr(data['priceBandMin']))} – {h(fmt_inr(data['priceBandMax']))} | Lot: {data['lotSize']}",
                    reply_markup=main_menu_keyboard(True),
                )
                return

        if flow == "settle_sell":
            if step == "amount":
                try:
                    received = round(float(val), 2)
                    gross = float(data["gross"])
                    assert 0 < received <= gross
                except Exception:
                    tg_send_message(chat_id, f"Enter a valid amount received (&gt; 0 and &lt;= {data['gross']}):")
                    return
                charges = round(float(data["gross"]) - received, 2)
                self.sessions.clear_state(chat_id)
                tx_id = data["txId"]
                tx = fs_get_doc(uid, tok, f"users/{uid}/ipoTransactions/{tx_id}")
                if not tx:
                    tg_send_message(chat_id, "Transaction no longer exists.")
                    return
                banks = [b for b in fs_list_collection(uid, tok, "bankAccounts") if b.get("customerId") == tx.get("customerId")]
                bank = banks[0] if banks else None
                refund_id = gen_doc_id()
                refund_doc = {
                    "ownerUid": uid,
                    "customerId": tx["customerId"],
                    "customerName": tx["customerName"],
                    "ipoId": tx["ipoId"],
                    "ipoName": tx["ipoName"],
                    "applicationId": "",
                    "applicationNumber": "",
                    "bankAccountId": bank["id"] if bank else "",
                    "bankAccountLabel": f"{bank.get('bankName', '')} ({bank.get('accountNumberMasked', '')})" if bank else "",
                    "transactionId": tx_id,
                    "txCode": tx["txCode"],
                    "grossAmount": float(data["gross"]),
                    "chargesDeducted": float(charges),
                    "refundAmount": float(received),
                    "refundDate": today_iso(),
                    "referenceNumber": "TG-SETTLE",
                    "refundStatus": "Completed",
                    "notes": "Settled via Equitty Telegram Bot",
                    "createdAt": None,
                    "updatedAt": None,
                }
                tx_update = {
                    "brokerage": float(charges),
                    "otherCharges": 0.0,
                    "netAmount": float(received),
                    "settlementStatus": "Settled",
                    "updatedAt": None,
                }
                fs_commit(
                    tok,
                    [
                        make_write_doc(uid, "ipoRefunds", refund_id, refund_doc, server_time_fields=["createdAt", "updatedAt"]),
                        make_write_doc(
                            uid,
                            "ipoTransactions",
                            tx_id,
                            tx_update,
                            server_time_fields=["updatedAt"],
                            update_mask=["brokerage", "otherCharges", "netAmount", "settlementStatus", "updatedAt"],
                        ),
                        build_audit_write(uid, "IPO_SELL_SETTLED", "ipoRefund", refund_id, f"Settled {tx['txCode']} via Telegram: received {received}, charges {charges}"),
                    ],
                )
                tg_send_message(
                    chat_id,
                    f"Settled <b>{h(tx['ipoName'])}</b> (<code>{h(tx['txCode'])}</code>)\n"
                    f"• Gross Sale: {h(fmt_inr(data['gross']))}\n"
                    f"• Received: <b>{h(fmt_inr(received))}</b>\n"
                    f"• Brokerage &amp; Charges: <b>{h(fmt_inr(charges))}</b>",
                    reply_markup=main_menu_keyboard(True),
                )
                return

        if flow == "add_ledger":
            if step == "amount":
                try:
                    amt = round(float(val), 2)
                    assert amt > 0
                except Exception:
                    tg_send_message(chat_id, "Enter a positive amount:")
                    return
                data["amount"] = amt
                self.sessions.set_state(chat_id, "add_ledger", "desc", data)
                tg_send_message(chat_id, "Enter short description (or type <code>skip</code>):")
                return
            if step == "desc":
                desc = "" if val.lower() == "skip" else val[:200]
                self.sessions.clear_state(chat_id)
                acct = fs_get_doc(uid, tok, f"users/{uid}/tradingAccounts/{data['acctId']}")
                if not acct:
                    tg_send_message(chat_id, "Trading account not found.")
                    return
                is_credit = data["dir"] == "credit"
                debit_amt = 0.0 if is_credit else float(data["amount"])
                credit_amt = float(data["amount"]) if is_credit else 0.0
                new_bal = round(float(acct.get("currentBalance") or 0) + credit_amt - debit_amt, 2)
                entry_id = gen_doc_id()
                ledger_code = gen_code("LDG")
                entry_fields = {
                    "ownerUid": uid,
                    "ledgerCode": ledger_code,
                    "date": today_iso(),
                    "tradingAccountId": acct["id"],
                    "tradingAccountLabel": f"{acct.get('brokerName', '')} ({acct.get('tradingCode', '')})",
                    "customerId": acct["customerId"],
                    "customerName": acct["customerName"],
                    "transactionType": "Money Added" if is_credit else "Money Withdrawn",
                    "debitAmount": debit_amt,
                    "creditAmount": credit_amt,
                    "balanceAfter": new_bal,
                    "description": desc or ("Added via Telegram" if is_credit else "Withdrawn via Telegram"),
                    "referenceNumber": "TG-LEDGER",
                    "linkedIpoId": "",
                    "linkedTransactionId": "",
                    "adjustmentReason": "",
                    "createdAt": None,
                }
                fs_commit(
                    tok,
                    [
                        make_write_doc(uid, "tradingLedger", entry_id, entry_fields, server_time_fields=["createdAt"]),
                        make_write_doc(
                            uid,
                            "tradingAccounts",
                            acct["id"],
                            {"currentBalance": new_bal, "updatedAt": None},
                            server_time_fields=["updatedAt"],
                            update_mask=["currentBalance", "updatedAt"],
                        ),
                        build_audit_write(uid, "LEDGER_POSTED", "tradingLedger", entry_id, f"Posted {ledger_code} ({data['dir']} {data['amount']}) via Telegram"),
                    ],
                )
                tg_send_message(
                    chat_id,
                    f"Ledger entry <code>{ledger_code}</code> posted!\n"
                    f"Account: <b>{h(acct.get('brokerName'))}</b> ({h(acct.get('tradingCode'))})\n"
                    f"Updated Closing Balance: <b>{h(fmt_inr(new_bal))}</b>",
                    reply_markup=main_menu_keyboard(True),
                )
                return

    # ---- Command & Callback Dispatch ----

    def handle_update(self, update: dict[str, Any]) -> None:
        if "callback_query" in update:
            self.handle_callback(update["callback_query"])
            return
        msg = update.get("message")
        if not msg:
            return
        chat_id = msg["chat"]["id"]
        text = (msg.get("text") or "").strip()
        if not text:
            return

        active_state = self.sessions.get_state(chat_id)
        if active_state and (not text.startswith("/") or text.lower().startswith("/cancel")):
            try:
                self.process_flow_step(chat_id, text, active_state, msg["message_id"])
            except FirebaseClientError as err:
                tg_send_message(chat_id, f"Error: {h(err)}")
            return

        cmd_parts = text.split(maxsplit=1)
        raw_cmd = cmd_parts[0].split("@")[0].lower()
        arg = cmd_parts[1].strip() if len(cmd_parts) > 1 else ""

        try:
            self.dispatch_command(chat_id, msg["message_id"], raw_cmd, arg)
        except FirebaseClientError as err:
            tg_send_message(chat_id, f"Notice: {h(err)}", reply_markup=main_menu_keyboard(bool(self.sessions.get_session(chat_id))))
        except Exception as exc:
            log.exception("Unhandled error handling command %s", raw_cmd)
            tg_send_message(chat_id, f"Unexpected error: {h(exc)}")

    def dispatch_command(self, chat_id: int, message_id: int, cmd: str, arg: str) -> None:
        logged_in = bool(self.sessions.get_session(chat_id))

        if cmd in {"/start", "/menu"}:
            self.sessions.clear_state(chat_id)
            title = (
                "<b>Welcome to Equitty Portfolio Bot</b>\n"
                "Manage customers, IPO allotments, pending sell refunds, trading ledgers, FDs, MFs, exports &amp; calculators.\n\n"
                + ("You are signed in and ready." if logged_in else "Tap <b>Sign In to Equitty</b> or run <code>/login</code> to connect your account.")
            )
            tg_send_message(chat_id, title, reply_markup=main_menu_keyboard(logged_in))
            return

        if cmd == "/help":
            help_text = (
                "<b>Equitty Bot Commands</b>\n\n"
                "<b>Account</b>\n"
                "• <code>/login</code> — Connect your Equitty account\n"
                "• <code>/whoami</code> — Profile &amp; account ID\n"
                "• <code>/logout</code> — Disconnect session\n\n"
                "<b>Portfolio &amp; Tracking</b>\n"
                "• <code>/summary</code> — Consolidated cash &amp; asset summary\n"
                "• <code>/customers</code> — Browse customer CRM &amp; linked accounts\n"
                "• <code>/search &lt;text&gt;</code> — Search customers, IPOs, FDs, MFs\n"
                "• <code>/alerts</code> — Pending refunds &amp; 30d maturity alerts\n\n"
                "<b>IPO &amp; Trading</b>\n"
                "• <code>/ipos</code>, <code>/add_ipo</code> — View or create IPO Master\n"
                "• <code>/allotments</code>, <code>/pending</code> — Allotments &amp; settle refunds\n"
                "• <code>/trading</code>, <code>/transactions</code> — Broker balances &amp; ledger\n\n"
                "<b>Fixed Income, Funds &amp; Exports</b>\n"
                "• <code>/fds</code>, <code>/maturities</code>, <code>/mfs</code>\n"
                "• <code>/export &lt;customers|transactions|ipos|fds|mfs&gt;</code> — CSV file\n\n"
                "<b>Offline Calculators</b>\n"
                "• <code>/calc &lt;gross&gt; &lt;received&gt;</code> — Charges diff calculator\n"
                "• <code>/ipo_calc &lt;price&gt; &lt;lot_size&gt; [lots]</code>\n"
                "• <code>/fd_calc &lt;principal&gt; &lt;rate%&gt; &lt;days&gt;</code>"
            )
            tg_send_message(chat_id, help_text, reply_markup=main_menu_keyboard(logged_in))
            return

        if cmd == "/cancel":
            self.sessions.clear_state(chat_id)
            tg_send_message(chat_id, "Cancelled.", reply_markup=main_menu_keyboard(logged_in))
            return

        if cmd == "/login":
            if arg and " " in arg:
                email, password = arg.split(maxsplit=1)
                tg_call("deleteMessage", {"chat_id": chat_id, "message_id": message_id})
                auth = firebase_sign_in(email, password)
                self.sessions.save_session(
                    chat_id,
                    uid=auth["localId"],
                    email=auth.get("email", email),
                    id_token=auth["idToken"],
                    refresh_token=auth["refreshToken"],
                    expires_in=int(auth.get("expiresIn", 3600)),
                )
                tg_send_message(chat_id, f"Signed in as <code>{h(auth.get('email', email))}</code>.", reply_markup=main_menu_keyboard(True))
                return
            self.sessions.set_state(chat_id, "login", "email", {})
            tg_send_message(chat_id, "Enter your Equitty account <b>email</b> (or /cancel):")
            return

        if cmd == "/logout":
            self.sessions.delete_session(chat_id)
            self.sessions.clear_state(chat_id)
            tg_send_message(chat_id, "Signed out and wiped session tokens cleanly.", reply_markup=main_menu_keyboard(False))
            return

        # Offline Calculators (no auth required)
        if cmd == "/calc":
            parts = arg.split()
            if len(parts) != 2:
                tg_send_message(chat_id, "Usage: <code>/calc &lt;gross_amount&gt; &lt;received_amount&gt;</code>\nExample: <code>/calc 19140 19092.40</code>")
                return
            gross, rec = float(parts[0]), float(parts[1])
            diff = round(gross - rec, 2)
            pct = (diff / gross * 100) if gross else 0.0
            tg_send_message(
                chat_id,
                f"<b>Sell Proceeds Variance</b>\n• Gross Sale: {h(fmt_inr(gross))}\n• Received: {h(fmt_inr(rec))}\n"
                f"• Brokerage &amp; Charges: <b>{h(fmt_inr(diff))}</b> ({pct:.3f}%)",
            )
            return

        if cmd == "/ipo_calc":
            parts = arg.split()
            if len(parts) not in {2, 3}:
                tg_send_message(chat_id, "Usage: <code>/ipo_calc &lt;price&gt; &lt;lot_size&gt; [lots]</code>\nExample: <code>/ipo_calc 445 33 2</code>")
                return
            price, lot_size = float(parts[0]), int(parts[1])
            lots = int(parts[2]) if len(parts) == 3 else 1
            shares = lot_size * lots
            cap = price * shares
            tg_send_message(
                chat_id,
                f"<b>IPO Capital Estimate</b>\n• Shares: {shares} ({lots} lot(s) x {lot_size})\n• Price: {h(fmt_inr(price))}\n• Required Capital: <b>{h(fmt_inr(cap))}</b>",
            )
            return

        if cmd == "/fd_calc":
            parts = arg.split()
            if len(parts) != 3:
                tg_send_message(chat_id, "Usage: <code>/fd_calc &lt;principal&gt; &lt;rate%&gt; &lt;days&gt;</code>\nExample: <code>/fd_calc 100000 7.25 365</code>")
                return
            principal, rate, days = float(parts[0]), float(parts[1]), int(parts[2])
            interest = round(principal * (rate / 100.0) * (days / 365.0), 2)
            tg_send_message(
                chat_id,
                f"<b>FD Simple Interest Estimate</b>\n• Principal: {h(fmt_inr(principal))}\n• Rate: {rate}% | Tenure: {days} day(s)\n"
                f"• Est. Interest: {h(fmt_inr(interest))}\n• Est. Maturity Value: <b>{h(fmt_inr(principal + interest))}</b>",
            )
            return

        # Authenticated commands below
        sess = ensure_valid_session(self.sessions, chat_id)

        if cmd == "/whoami":
            profile = fs_get_doc(sess["uid"], sess["id_token"], f"users/{sess['uid']}") or {}
            prefs = fs_get_doc(sess["uid"], sess["id_token"], f"users/{sess['uid']}/settings/preferences") or {}
            tg_send_message(
                chat_id,
                f"<b>Equitty Account</b>\n"
                f"• Name: <b>{h(profile.get('displayName') or profile.get('fullName'))}</b>\n"
                f"• User ID: <code>{h(profile.get('accountId'))}</code>\n"
                f"• Email: <code>{h(sess['email'])}</code> ({'Verified' if profile.get('emailVerified') else 'Unverified'})\n"
                f"• Timezone: {h(profile.get('timezone') or 'UTC')}\n"
                f"• Default Brokerage: {h(prefs.get('defaultBrokerageType', 'flat'))} ({prefs.get('defaultBrokerageValue', 20)})",
            )
        elif cmd == "/summary":
            txt, kb = self.render_summary(sess)
            tg_send_message(chat_id, txt, reply_markup=kb)
        elif cmd == "/customers":
            txt, kb = self.render_customers_page(sess, 0)
            tg_send_message(chat_id, txt, reply_markup=kb)
        elif cmd == "/ipos":
            txt, kb = self.render_ipos(sess)
            tg_send_message(chat_id, txt, reply_markup=kb)
        elif cmd == "/add_ipo":
            self.sessions.set_state(chat_id, "add_ipo", "name", {})
            tg_send_message(chat_id, "Enter the new <b>IPO Name</b> (e.g. <code>Acme Solar Ltd</code>, or /cancel):")
        elif cmd == "/allotments":
            txt, kb = self.render_allotments(sess)
            tg_send_message(chat_id, txt, reply_markup=kb)
        elif cmd in {"/pending", "/ipotrades"}:
            txt, kb = self.render_pending_refunds(sess)
            tg_send_message(chat_id, txt, reply_markup=kb)
        elif cmd == "/refunds":
            refunds = fs_list_collection(sess["uid"], sess["id_token"], "ipoRefunds")
            refunds.sort(key=lambda r: str(r.get("refundDate") or ""), reverse=True)
            lines = [f"<b>IPO Refunds ({len(refunds)})</b>"]
            for r in refunds[:15]:
                lines.append(f"• {h(r.get('refundDate'))} · <b>{h(r.get('ipoName'))}</b> ({h(r.get('customerName'))}): <b>{h(fmt_inr(r.get('refundAmount')))}</b>")
            tg_send_message(chat_id, "\n".join(lines), reply_markup=main_menu_keyboard(True))
        elif cmd == "/trading":
            txt, kb = self.render_trading(sess)
            tg_send_message(chat_id, txt, reply_markup=kb)
        elif cmd == "/ledger":
            ledger = fs_list_collection(sess["uid"], sess["id_token"], "tradingLedger")
            ledger.sort(key=lambda l: str(l.get("date") or ""), reverse=True)
            lines = [f"<b>Recent Trading Ledger ({len(ledger)})</b>"]
            for l in ledger[:12]:
                amt = f"+{fmt_inr(l['creditAmount'])}" if float(l.get("creditAmount") or 0) > 0 else f"-{fmt_inr(l.get('debitAmount') or 0)}"
                lines.append(f"• {h(l.get('date'))} | {h(l.get('tradingAccountLabel'))} | {h(l.get('transactionType'))}: <b>{h(amt)}</b>")
            tg_send_message(chat_id, "\n".join(lines), reply_markup=main_menu_keyboard(True))
        elif cmd == "/fds":
            txt, kb = self.render_fds(sess)
            tg_send_message(chat_id, txt, reply_markup=kb)
        elif cmd == "/maturities":
            txt, kb = self.render_alerts(sess)
            tg_send_message(chat_id, txt, reply_markup=kb)
        elif cmd == "/mfs":
            txt, kb = self.render_mfs(sess)
            tg_send_message(chat_id, txt, reply_markup=kb)
        elif cmd == "/transactions":
            txt, kb = self.render_transactions_page(sess, 0)
            tg_send_message(chat_id, txt, reply_markup=kb)
        elif cmd == "/alerts":
            txt, kb = self.render_alerts(sess)
            tg_send_message(chat_id, txt, reply_markup=kb)
        elif cmd == "/export":
            if not arg:
                tg_send_message(
                    chat_id,
                    "Select a dataset to export as CSV:",
                    reply_markup={
                        "inline_keyboard": [
                            [
                                {"text": "Customers CSV", "callback_data": "exp:customers"},
                                {"text": "Transactions CSV", "callback_data": "exp:transactions"},
                            ],
                            [
                                {"text": "IPOs CSV", "callback_data": "exp:ipos"},
                                {"text": "Fixed Deposits CSV", "callback_data": "exp:fds"},
                            ],
                            [{"text": "Mutual Funds CSV", "callback_data": "exp:mfs"}],
                        ]
                    },
                )
                return
            self.handle_export(chat_id, sess, arg)
        elif cmd == "/search":
            if not arg:
                tg_send_message(chat_id, "Usage: <code>/search &lt;name or symbol&gt;</code>")
                return
            q = arg.lower()
            uid, tok = sess["uid"], sess["id_token"]
            matches = []
            for c in fs_list_collection(uid, tok, "customers"):
                if q in f"{c.get('displayName','')} {c.get('fullName','')} {c.get('customerCode','')}".lower():
                    matches.append(f"Customer: {c.get('customerCode')} — {c.get('fullName')}")
            for i in fs_list_collection(uid, tok, "ipos"):
                if q in str(i.get("ipoName", "")).lower():
                    matches.append(f"IPO: {i.get('ipoName')} ({i.get('allotmentDate') or 'TBD'})")
            for f in fs_list_collection(uid, tok, "fixedDeposits"):
                if q in f"{f.get('fdNumber','')} {f.get('bankName','')} {f.get('customerName','')}".lower():
                    matches.append(f"FD: {f.get('fdNumber')} — {f.get('customerName')} ({fmt_inr(f.get('principalAmount'))})")
            for m in fs_list_collection(uid, tok, "mutualFunds"):
                if q in f"{m.get('schemeName','')} {m.get('folioNumber','')} {m.get('customerName','')}".lower():
                    matches.append(f"MF: {m.get('schemeName')} — {m.get('customerName')}")
            out = f"<b>Search Results for \"{h(arg)}\"</b>\n" + ("\n".join(f"• {h(x)}" for x in matches[:20]) if matches else "No matches found.")
            tg_send_message(chat_id, out)
        else:
            tg_send_message(chat_id, f"Unknown command <code>{h(cmd)}</code>. Send /help for all commands.")

    def handle_callback(self, cq: dict[str, Any]) -> None:
        cq_id = cq["id"]
        msg = cq.get("message") or {}
        chat_id = msg.get("chat", {}).get("id")
        message_id = msg.get("message_id")
        data = cq.get("data", "")
        tg_call("answerCallbackQuery", {"callback_query_id": cq_id})
        if not chat_id or not message_id:
            return

        try:
            if data == "act:login":
                self.sessions.set_state(chat_id, "login", "email", {})
                tg_send_message(chat_id, "Enter your Equitty account <b>email</b> (or /cancel):")
                return
            if data == "nav:help":
                self.dispatch_command(chat_id, message_id, "/help", "")
                return
            if data == "nav:calc":
                tg_send_message(
                    chat_id,
                    "<b>Quick Financial Calculators</b>\n"
                    "• <code>/calc 19140 19092.40</code> — Brokerage difference\n"
                    "• <code>/ipo_calc 445 33 2</code> — IPO lot capital\n"
                    "• <code>/fd_calc 100000 7.25 365</code> — FD interest estimator",
                )
                return
            if data == "nav:menu":
                logged_in = bool(self.sessions.get_session(chat_id))
                tg_edit_message(chat_id, message_id, "<b>Equitty Portfolio Workspace</b>\nChoose a module:", reply_markup=main_menu_keyboard(logged_in))
                return

            sess = ensure_valid_session(self.sessions, chat_id)

            if data == "nav:summary":
                txt, kb = self.render_summary(sess)
                tg_edit_message(chat_id, message_id, txt, reply_markup=kb)
            elif data.startswith("nav:customers:"):
                page = int(data.split(":")[2])
                txt, kb = self.render_customers_page(sess, page)
                tg_edit_message(chat_id, message_id, txt, reply_markup=kb)
            elif data.startswith("cust:"):
                txt, kb = self.render_customer_detail(sess, data.split(":", 1)[1])
                tg_edit_message(chat_id, message_id, txt, reply_markup=kb)
            elif data == "nav:ipos":
                txt, kb = self.render_ipos(sess)
                tg_edit_message(chat_id, message_id, txt, reply_markup=kb)
            elif data == "act:add_ipo":
                self.sessions.set_state(chat_id, "add_ipo", "name", {})
                tg_send_message(chat_id, "Enter the new <b>IPO Name</b> (or /cancel):")
            elif data == "nav:allotments":
                txt, kb = self.render_allotments(sess)
                tg_edit_message(chat_id, message_id, txt, reply_markup=kb)
            elif data == "nav:pending":
                txt, kb = self.render_pending_refunds(sess)
                tg_edit_message(chat_id, message_id, txt, reply_markup=kb)
            elif data == "nav:refunds":
                self.dispatch_command(chat_id, message_id, "/refunds", "")
            elif data.startswith("settle:"):
                tx_id = data.split(":", 1)[1]
                tx = fs_get_doc(sess["uid"], sess["id_token"], f"users/{sess['uid']}/ipoTransactions/{tx_id}")
                if not tx or tx.get("settlementStatus") != "Pending":
                    tg_send_message(chat_id, "This sell trade is no longer Pending.")
                    return
                gross = float(tx.get("grossAmount") or tx.get("netAmount") or 0)
                self.sessions.set_state(chat_id, "settle_sell", "amount", {"txId": tx_id, "gross": gross})
                tg_send_message(
                    chat_id,
                    f"Settling <b>{h(tx.get('ipoName'))}</b> (<code>{h(tx.get('txCode'))}</code>)\n"
                    f"Gross Sale Amount: <b>{h(fmt_inr(gross))}</b>\n\n"
                    "Reply with the <b>actual amount received</b> in your bank/account (e.g. <code>19092.40</code>, or /cancel):",
                )
            elif data == "nav:trading":
                txt, kb = self.render_trading(sess)
                tg_edit_message(chat_id, message_id, txt, reply_markup=kb)
            elif data == "nav:ledger":
                self.dispatch_command(chat_id, message_id, "/ledger", "")
            elif data.startswith("addldg:"):
                acct_id = data.split(":", 1)[1]
                tg_edit_message(
                    chat_id,
                    message_id,
                    "Select ledger entry direction:",
                    reply_markup={
                        "inline_keyboard": [
                            [
                                {"text": "+ Money Added (Credit)", "callback_data": f"ldir:credit:{acct_id}"},
                                {"text": "- Money Withdrawn (Debit)", "callback_data": f"ldir:debit:{acct_id}"},
                            ],
                            [{"text": "Cancel", "callback_data": "nav:trading"}],
                        ]
                    },
                )
            elif data.startswith("ldir:"):
                _, direction, acct_id = data.split(":", 2)
                self.sessions.set_state(chat_id, "add_ledger", "amount", {"acctId": acct_id, "dir": direction})
                tg_send_message(chat_id, f"Enter <b>{h(direction.upper())} amount (INR)</b> (or /cancel):")
            elif data == "nav:fds":
                txt, kb = self.render_fds(sess)
                tg_edit_message(chat_id, message_id, txt, reply_markup=kb)
            elif data in {"nav:alerts", "nav:maturities"}:
                txt, kb = self.render_alerts(sess)
                tg_edit_message(chat_id, message_id, txt, reply_markup=kb)
            elif data == "nav:mfs":
                txt, kb = self.render_mfs(sess)
                tg_edit_message(chat_id, message_id, txt, reply_markup=kb)
            elif data.startswith("nav:tx:"):
                page = int(data.split(":")[2])
                txt, kb = self.render_transactions_page(sess, page)
                tg_edit_message(chat_id, message_id, txt, reply_markup=kb)
            elif data == "nav:export":
                self.dispatch_command(chat_id, message_id, "/export", "")
            elif data.startswith("exp:"):
                self.handle_export(chat_id, sess, data.split(":", 1)[1])
        except FirebaseClientError as err:
            tg_send_message(chat_id, f"Notice: {h(err)}")
        except Exception as exc:
            log.exception("Unhandled callback error for %s", data)
            tg_send_message(chat_id, f"Unexpected error: {h(exc)}")


# ---------------------------------------------------------------------------
# Entry Point & Long-Polling Runner
# ---------------------------------------------------------------------------

def register_bot_commands() -> None:
    commands = [
        {"command": "start", "description": "Open main portfolio dashboard"},
        {"command": "login", "description": "Sign in to your Equitty account"},
        {"command": "summary", "description": "Financial overview and balances"},
        {"command": "customers", "description": "Browse customers and linked accounts"},
        {"command": "ipos", "description": "View IPO Master records"},
        {"command": "allotments", "description": "View customer IPO allotments"},
        {"command": "pending", "description": "Settle pending IPO Sell refunds"},
        {"command": "trading", "description": "Trading accounts and ledger entry"},
        {"command": "fds", "description": "Fixed deposits and maturity schedules"},
        {"command": "mfs", "description": "Mutual fund folios and valuations"},
        {"command": "transactions", "description": "Unified cashflow transactions"},
        {"command": "alerts", "description": "Pending refunds and 30d FD maturities"},
        {"command": "search", "description": "Search across Equitty records"},
        {"command": "export", "description": "Download CSV reports in chat"},
        {"command": "calc", "description": "Sell brokerage variance calculator"},
        {"command": "whoami", "description": "Inspect connected account"},
        {"command": "logout", "description": "Disconnect Equitty session"},
        {"command": "help", "description": "Show full command list"},
    ]
    tg_call("setMyCommands", {"commands": commands})


def run_polling() -> None:
    if not BOT_TOKEN:
        raise SystemExit("Missing TELEGRAM_BOT_TOKEN in environment or .env file.")

    me = tg_call("getMe")
    if not me.get("ok"):
        raise SystemExit(f"Failed to verify Telegram bot token: {me}")

    username = me["result"].get("username", "unknown")
    log.info("Equitty Bot online as @%s (project=%s)", username, FIREBASE_PROJECT_ID)
    register_bot_commands()

    sessions = SessionStore(SESSION_DB_PATH)
    bot = EquittyTelegramBot(sessions)
    running = True

    def stop_handler(_sig: int, _frame: Any) -> None:
        nonlocal running
        log.info("Shutting down Equitty Telegram Bot...")
        running = False

    signal.signal(signal.SIGINT, stop_handler)
    signal.signal(signal.SIGTERM, stop_handler)

    offset = 0
    with ThreadPoolExecutor(max_workers=6) as pool:
        while running:
            try:
                res = tg_call(
                    "getUpdates",
                    {"offset": offset, "timeout": 25, "allowed_updates": ["message", "callback_query"]},
                    timeout=32,
                )
                if not res.get("ok"):
                    time.sleep(2)
                    continue
                for update in res.get("result", []):
                    offset = max(offset, int(update["update_id"]) + 1)
                    pool.submit(bot.handle_update, update)
            except Exception as exc:
                if running:
                    log.warning("Polling error: %s", exc)
                    time.sleep(3)


if __name__ == "__main__":
    run_polling()
