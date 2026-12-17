/**
 * Floating Global Background Task Dock (bottom-right corner).
 * Uses popover="manual" (with fixed-position fallback) so tasks remain visible
 * across page navigation without interrupting user focus or input.
 */

import { createIcon } from "/js/icons.js";
import {
  dismissBackgroundTask,
  setBackgroundDockPaused,
  subscribeBackgroundTasks
} from "/js/services/background-tasks.js";

const supportsPopover = Object.hasOwn(HTMLElement.prototype, "popover");

export function initBackgroundTaskDock() {
  if (document.getElementById("bg-task-dock")) return;

  const dock = document.createElement("aside");
  dock.id = "bg-task-dock";
  dock.className = "bg-task-dock";
  dock.setAttribute("role", "region");
  dock.setAttribute("aria-label", "Background tasks");
  if (supportsPopover) {
    dock.setAttribute("popover", "manual");
  } else {
    dock.hidden = true;
  }

  const list = document.createElement("div");
  list.className = "bg-task-list";

  const liveRegion = document.createElement("div");
  liveRegion.className = "visually-hidden";
  liveRegion.setAttribute("aria-live", "polite");
  liveRegion.setAttribute("aria-atomic", "true");

  dock.append(liveRegion, list);
  document.body.append(dock);

  const pause = () => setBackgroundDockPaused(true);
  const resume = () => {
    if (!dock.matches(":hover") && !dock.contains(document.activeElement)) {
      setBackgroundDockPaused(false);
    }
  };
  dock.addEventListener("mouseenter", pause);
  dock.addEventListener("mouseleave", resume);
  dock.addEventListener("focusin", pause);
  dock.addEventListener("focusout", () => {
    setTimeout(resume, 0);
  });

  const announcedCompleted = new Set();

  function showDock() {
    if (supportsPopover) {
      if (!dock.matches(":popover-open")) {
        try {
          dock.showPopover();
        } catch {
          // Ignore if top-layer toggle throws during unload
        }
      }
    } else {
      dock.hidden = false;
    }
  }

  function hideDock() {
    if (supportsPopover) {
      if (dock.matches(":popover-open")) {
        try {
          dock.hidePopover();
        } catch {
          // Ignore
        }
      }
    } else {
      dock.hidden = true;
    }
  }

  function renderTasks(taskList) {
    if (!taskList.length) {
      list.replaceChildren();
      hideDock();
      return;
    }

    const runningCount = taskList.filter((t) => t.status === "running").length;
    const nodes = [];

    if (runningCount > 1) {
      const header = document.createElement("div");
      header.className = "bg-task-summary";
      header.textContent = `${runningCount} background tasks running`;
      nodes.push(header);
    }

    for (const t of taskList) {
      const card = document.createElement("div");
      card.className = `bg-task-card is-${t.status}`;
      card.dataset.taskId = t.id;

      const indicator = document.createElement("div");
      indicator.className = "bg-task-indicator";
      indicator.setAttribute("aria-hidden", "true");
      if (t.status === "running") {
        const spinner = document.createElement("span");
        spinner.className = "bg-task-spinner";
        indicator.append(spinner);
      } else if (t.status === "success") {
        indicator.append(createIcon("check-circle", 17));
      } else {
        indicator.append(createIcon("alert-circle", 17));
      }

      const content = document.createElement("div");
      content.className = "bg-task-content";

      const titleEl = document.createElement("p");
      titleEl.className = "bg-task-title";
      titleEl.textContent = t.title;
      content.append(titleEl);

      if (t.detail) {
        const detailEl = document.createElement("p");
        detailEl.className = "bg-task-detail";
        detailEl.textContent = t.detail;
        content.append(detailEl);
      }

      card.append(indicator, content);

      if (t.status !== "running") {
        const closeBtn = document.createElement("button");
        closeBtn.type = "button";
        closeBtn.className = "bg-task-close";
        closeBtn.setAttribute("aria-label", `Dismiss notification: ${t.title}`);
        closeBtn.append(createIcon("x", 14));
        closeBtn.addEventListener("click", () => dismissBackgroundTask(t.id));
        card.append(closeBtn);

        const announceKey = `${t.id}:${t.status}`;
        if (!announcedCompleted.has(announceKey)) {
          announcedCompleted.add(announceKey);
          const msg = t.detail ? `${t.title}. ${t.detail}` : t.title;
          if (typeof document.ariaNotify === "function") {
            document.ariaNotify(msg);
          } else {
            liveRegion.textContent = msg;
          }
        }
      }

      nodes.push(card);
    }

    list.replaceChildren(...nodes);
    showDock();
  }

  subscribeBackgroundTasks(renderTasks);

  // Re-promote dock if a modal dialog closes while notifications are visible
  const observer = new MutationObserver(() => {
    if (!document.querySelector("dialog[open]") && list.childElementCount > 0) {
      if (supportsPopover && dock.matches(":popover-open")) {
        try {
          dock.hidePopover();
          dock.showPopover();
        } catch {
          // Ignore
        }
      }
    }
  });
  observer.observe(document.body, { attributes: true, subtree: true, attributeFilter: ["open"] });
}
