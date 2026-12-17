/**
 * Global Background Task Manager.
 * Executes async operations (database writes, batch imports, exports, email actions)
 * without blocking page navigation or unrelated UI actions.
 * Supports concurrent tasks, duplicate suppression (dedupeKey), and per-resource
 * serialization (lockKeys) to prevent conflicting updates.
 */

const AUTO_DISMISS_SUCCESS_MS = 4500;
const AUTO_DISMISS_ERROR_MS = 9000;

let nextTaskSeq = 1;
const tasks = [];
const listeners = new Set();
const activeDedupeMap = new Map();
const lockChains = new Map();
const dismissTimers = new Map();
let dockPaused = false;

function emit() {
  const snapshot = tasks.map((t) => ({ ...t }));
  for (const fn of listeners) {
    try {
      fn(snapshot);
    } catch {
      // Ignore subscriber render error
    }
  }
}

export function subscribeBackgroundTasks(fn) {
  listeners.add(fn);
  fn(tasks.map((t) => ({ ...t })));
  return () => listeners.delete(fn);
}

export function getBackgroundTasks() {
  return tasks.map((t) => ({ ...t }));
}

export function setBackgroundDockPaused(paused) {
  dockPaused = Boolean(paused);
  if (!dockPaused) {
    for (const t of tasks) {
      if (t.status !== "running" && !dismissTimers.has(t.id)) {
        scheduleAutoDismiss(t.id, t.status === "error" ? AUTO_DISMISS_ERROR_MS : AUTO_DISMISS_SUCCESS_MS);
      }
    }
  } else {
    for (const timer of dismissTimers.values()) {
      clearTimeout(timer);
    }
    dismissTimers.clear();
  }
}

function scheduleAutoDismiss(taskId, delayMs) {
  if (dockPaused) return;
  if (dismissTimers.has(taskId)) {
    clearTimeout(dismissTimers.get(taskId));
  }
  const timer = setTimeout(() => {
    dismissTimers.delete(taskId);
    if (dockPaused) return;
    if (document.querySelector("dialog[open]")) {
      scheduleAutoDismiss(taskId, 2000);
      return;
    }
    dismissBackgroundTask(taskId);
  }, delayMs);
  dismissTimers.set(taskId, timer);
}

export function dismissBackgroundTask(taskId) {
  if (dismissTimers.has(taskId)) {
    clearTimeout(dismissTimers.get(taskId));
    dismissTimers.delete(taskId);
  }
  const idx = tasks.findIndex((t) => t.id === taskId);
  if (idx !== -1 && tasks[idx].status !== "running") {
    tasks.splice(idx, 1);
    emit();
  }
}

function isTransientFirestoreError(err) {
  const code = String(err?.code || "").toLowerCase();
  return (
    code.includes("unavailable") ||
    code.includes("aborted") ||
    code.includes("deadline-exceeded")
  );
}

async function runWithLockKeys(keys, fn) {
  const uniqueKeys = Array.from(new Set((keys || []).filter(Boolean))).sort();
  if (!uniqueKeys.length) {
    return fn();
  }

  const prevPromises = uniqueKeys.map((k) => lockChains.get(k) || Promise.resolve());
  let release;
  const currentGate = new Promise((res) => {
    release = res;
  });
  for (const k of uniqueKeys) {
    lockChains.set(k, currentGate);
  }

  try {
    await Promise.all(prevPromises);
    return await fn();
  } finally {
    release();
    for (const k of uniqueKeys) {
      if (lockChains.get(k) === currentGate) {
        lockChains.delete(k);
      }
    }
  }
}

/**
 * Schedules and runs an async operation in the background.
 * Returns the task promise (callers may ignore it to keep the UI non-blocking).
 */
export function runBackgroundTask({
  title,
  successMessage = "Completed successfully.",
  errorMessage = "Operation failed.",
  dedupeKey = "",
  lockKey = "",
  lockKeys = [],
  retryable = false,
  task
}) {
  if (dedupeKey && activeDedupeMap.has(dedupeKey)) {
    return activeDedupeMap.get(dedupeKey);
  }

  const id = `bg-task-${nextTaskSeq++}`;
  const entry = {
    id,
    title: String(title || "Processing…"),
    detail: "",
    status: "running",
    dedupeKey,
    createdAt: Date.now(),
    finishedAt: null
  };

  tasks.push(entry);
  emit();

  const updateProgress = (nextTitle, detail = "") => {
    if (entry.status !== "running") return;
    if (nextTitle) entry.title = String(nextTitle);
    entry.detail = String(detail || "");
    emit();
  };

  const allLockKeys = [...(lockKeys || []), ...(lockKey ? [lockKey] : [])];

  const promise = runWithLockKeys(allLockKeys, async () => {
    const maxAttempts = retryable ? 2 : 1;
    let lastError = null;
    for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
      try {
        return await task({ updateProgress, attempt });
      } catch (err) {
        lastError = err;
        if (attempt < maxAttempts && isTransientFirestoreError(err)) {
          await new Promise((r) => setTimeout(r, 450 * attempt));
          continue;
        }
        throw err;
      }
    }
    throw lastError;
  })
    .then((result) => {
      entry.status = "success";
      entry.finishedAt = Date.now();
      entry.title =
        typeof successMessage === "function" ? successMessage(result) : String(successMessage);
      entry.detail = "";
      emit();
      scheduleAutoDismiss(id, AUTO_DISMISS_SUCCESS_MS);
      return result;
    })
    .catch((err) => {
      entry.status = "error";
      entry.finishedAt = Date.now();
      entry.title = typeof errorMessage === "function" ? errorMessage(err) : String(errorMessage);
      entry.detail = err?.message ? String(err.message) : "Please try again.";
      emit();
      scheduleAutoDismiss(id, AUTO_DISMISS_ERROR_MS);
      return null;
    })
    .finally(() => {
      if (dedupeKey && activeDedupeMap.get(dedupeKey) === promise) {
        activeDedupeMap.delete(dedupeKey);
      }
    });

  if (dedupeKey) {
    activeDedupeMap.set(dedupeKey, promise);
  }

  return promise;
}
