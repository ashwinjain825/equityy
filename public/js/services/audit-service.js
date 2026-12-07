/**
 * Append-only security & financial audit log service.
 * Records sensitive actions (reveals, exports, deletions, manual adjustments)
 * without ever writing plaintext secrets or unmasked PII.
 */

import {
  addDoc,
  collection,
  limit,
  onSnapshot,
  orderBy,
  query,
  serverTimestamp
} from "https://www.gstatic.com/firebasejs/13.4.0/firebase-firestore.js";
import { auth, db } from "/firebase-config.js";

export async function recordAuditEvent({ action, entityType, entityId = "", summary }) {
  const uid = auth.currentUser?.uid;
  if (!uid) return;

  try {
    await addDoc(collection(db, "users", uid, "auditLogs"), {
      ownerUid: uid,
      action: String(action || "EVENT").slice(0, 60),
      entityType: String(entityType || "system").slice(0, 40),
      entityId: String(entityId || "").slice(0, 120),
      summary: String(summary || "").slice(0, 280),
      createdAt: serverTimestamp()
    });
  } catch {
    // Audit write should not crash non-critical UI actions if offline
  }
}

export function subscribeAuditLogs(uid, onData, onError) {
  if (!uid) return () => {};
  const q = query(
    collection(db, "users", uid, "auditLogs"),
    orderBy("createdAt", "desc"),
    limit(100)
  );
  return onSnapshot(
    q,
    (snap) => {
      onData(snap.docs.map((d) => ({ id: d.id, ...d.data() })));
    },
    onError
  );
}
