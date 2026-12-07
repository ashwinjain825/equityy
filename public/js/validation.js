/**
 * Accessible form validation controller aligned with Modern Web Guidance:
 * - Validates on blur (when edited) and on submit
 * - Clears error states immediately on input once fixed
 * - Keeps aria-invalid and aria-describedby synchronized
 * - Announces field errors through a single polite live region
 */

const announcer = document.createElement("div");
announcer.setAttribute("aria-live", "polite");
announcer.classList.add("visually-hidden");
document.body.append(announcer);

let announceTimer = null;
let announcedField = null;

const dirtyState = new WeakMap();
const customValidators = new WeakMap();

const EMAIL_REGEX = /^[a-zA-Z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-zA-Z0-9-]+(?:\.[a-zA-Z0-9-]+)+$/;
const ACCOUNT_ID_REGEX = /^EQ-[A-Z2-9]{8}$/;

function linkError(el, shown) {
  const errorId = el.dataset.error;
  if (!errorId) return;
  const ids = (el.getAttribute("aria-describedby") || "")
    .split(/\s+/)
    .filter((id) => id && id !== errorId);
  if (shown) ids.push(errorId);
  if (ids.length) el.setAttribute("aria-describedby", ids.join(" "));
  else el.removeAttribute("aria-describedby");
}

function getLabelText(el) {
  const label = el.labels?.[0];
  if (!label) return "";
  return label.textContent.replace(/\*/g, "").trim();
}

function announceError(el, message) {
  if (!message) return;
  const prefix = getLabelText(el);
  clearTimeout(announceTimer);
  announcer.textContent = "";
  announcedField = el;
  announceTimer = setTimeout(() => {
    announcer.textContent = prefix ? `${prefix}: ${message}` : message;
  }, 500);
}

function getDefaultErrorMessage(field) {
  if (field.validity.valueMissing) {
    return "This field is required.";
  }
  if (field.type === "email" && (field.validity.typeMismatch || !EMAIL_REGEX.test(field.value.trim()))) {
    return "Enter an email address in the format name@company.com.";
  }
  if (field.validity.tooShort) {
    return `Enter at least ${field.minLength} characters.`;
  }
  if (field.validity.tooLong) {
    return `Keep this within ${field.maxLength} characters.`;
  }
  if (field.validity.rangeUnderflow) {
    return `Value must be at least ${field.min}.`;
  }
  if (field.validity.rangeOverflow) {
    return `Value must be ${field.max} or less.`;
  }
  if (field.validity.stepMismatch) {
    return "Enter a whole number.";
  }
  if (field.validity.patternMismatch) {
    return field.dataset.patternMessage || "Value does not match the required format.";
  }
  return field.validationMessage || "Please check this value.";
}

export function isValidEmailStrict(value) {
  const trimmed = String(value || "").trim();
  return trimmed.length >= 5 && trimmed.length <= 254 && EMAIL_REGEX.test(trimmed);
}

export function isValidHttpsUrl(value) {
  const trimmed = String(value || "").trim();
  if (!trimmed) return true;
  if (trimmed.length > 500) return false;
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === "https:";
  } catch {
    return false;
  }
}

export function isValidAccountId(value) {
  return ACCOUNT_ID_REGEX.test(String(value || "").trim());
}

export function calculateAgeFromDob(dobString) {
  if (!dobString) return null;
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dobString);
  if (!match) return null;

  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const dob = new Date(Date.UTC(year, month - 1, day));

  if (
    dob.getUTCFullYear() !== year ||
    dob.getUTCMonth() !== month - 1 ||
    dob.getUTCDate() !== day
  ) {
    return null;
  }

  const now = new Date();
  const todayYear = now.getUTCFullYear();
  const todayMonth = now.getUTCMonth() + 1;
  const todayDay = now.getUTCDate();

  let age = todayYear - year;
  if (todayMonth < month || (todayMonth === month && todayDay < day)) {
    age -= 1;
  }
  return age;
}

export function validateDobBounds(dobString) {
  if (!dobString) return "";
  const age = calculateAgeFromDob(dobString);
  if (age === null) {
    return "Enter a valid calendar date.";
  }
  if (age < 0) {
    return "Date of birth cannot be in the future.";
  }
  if (age < 13 || age > 120) {
    return "Age based on date of birth must be between 13 and 120.";
  }
  return "";
}

export function evaluatePasswordRules(password) {
  const val = String(password || "");
  return {
    length: val.length >= 8,
    upper: /[A-Z]/.test(val),
    lower: /[a-z]/.test(val),
    number: /\d/.test(val),
    symbol: /[\W_]/.test(val)
  };
}

export function setFieldCustomValidator(field, fn) {
  customValidators.set(field, fn);
}

export function setFieldError(field, message) {
  const errorEl = document.getElementById(field.dataset.error || "");
  if (message) {
    field.setCustomValidity(message);
    field.classList.add("is-invalid");
    field.classList.remove("is-valid");
    field.setAttribute("aria-invalid", "true");
    if (errorEl) {
      errorEl.textContent = message;
      errorEl.hidden = false;
    }
    linkError(field, true);
  } else {
    field.setCustomValidity("");
    field.classList.remove("is-invalid");
    field.setAttribute("aria-invalid", "false");
    if (errorEl) {
      errorEl.textContent = "";
      errorEl.hidden = true;
    }
    linkError(field, false);
  }
}

export function resetFormValidation(form) {
  const controls = Array.from(form.querySelectorAll("input, select, textarea"));
  for (const field of controls) {
    dirtyState.delete(field);
    field.setCustomValidity("");
    field.classList.remove("is-invalid", "is-valid");
    field.setAttribute("aria-invalid", "false");
    const errorEl = document.getElementById(field.dataset.error || "");
    if (errorEl) {
      errorEl.textContent = "";
      errorEl.hidden = true;
    }
    linkError(field, false);
  }
}

export function bindFormValidation(form) {
  const controls = Array.from(form.querySelectorAll("input, select, textarea"));

  const runFieldValidation = (field, { announce = false } = {}) => {
    if (field.disabled || field.type === "hidden" || field.type === "checkbox") {
      return true;
    }

    field.setCustomValidity("");

    if (field.type === "email" && field.value.trim() && !isValidEmailStrict(field.value)) {
      field.setCustomValidity("Enter an email address in the format name@company.com.");
    }

    const customFn = customValidators.get(field);
    if (customFn && !field.validity.valueMissing) {
      const customMsg = customFn(field.value);
      if (customMsg) {
        field.setCustomValidity(customMsg);
      }
    }

    const isValid = field.validity.valid;
    const errorEl = document.getElementById(field.dataset.error || "");

    if (!isValid) {
      const message = getDefaultErrorMessage(field);
      field.classList.add("is-invalid");
      field.classList.remove("is-valid");
      field.setAttribute("aria-invalid", "true");
      if (errorEl) {
        errorEl.textContent = message;
        errorEl.hidden = false;
      }
      linkError(field, true);
      if (announce) {
        announceError(field, message);
      }
      return false;
    }

    field.classList.remove("is-invalid");
    if (field.value.trim().length > 0 && !field.readOnly) {
      field.classList.add("is-valid");
    } else {
      field.classList.remove("is-valid");
    }
    field.setAttribute("aria-invalid", "false");
    if (errorEl) {
      errorEl.textContent = "";
      errorEl.hidden = true;
    }
    linkError(field, false);

    if (announcedField === field) {
      clearTimeout(announceTimer);
      announcer.textContent = "";
    }
    return true;
  };

  for (const field of controls) {
    field.setAttribute("aria-invalid", "false");

    field.addEventListener("input", () => {
      const state = dirtyState.get(field) || { hasInteracted: false, hasBlurred: false };
      state.hasInteracted = true;
      dirtyState.set(field, state);

      if (state.hasBlurred || field.classList.contains("is-invalid")) {
        runFieldValidation(field, { announce: false });
      }
    });

    field.addEventListener("change", () => {
      if (field.type === "date" || field.tagName === "SELECT") {
        const state = dirtyState.get(field) || { hasInteracted: false, hasBlurred: false };
        state.hasInteracted = true;
        state.hasBlurred = true;
        dirtyState.set(field, state);
        runFieldValidation(field, { announce: true });
      }
    });

    field.addEventListener("blur", () => {
      const state = dirtyState.get(field) || { hasInteracted: false, hasBlurred: false };
      state.hasBlurred = true;
      dirtyState.set(field, state);

      if (state.hasInteracted || field.value.trim().length > 0) {
        runFieldValidation(field, { announce: true });
      }
    });
  }

  return () => {
    let firstInvalid = null;
    for (const field of controls) {
      const ok = runFieldValidation(field, { announce: false });
      if (!ok && !firstInvalid) {
        firstInvalid = field;
      }
    }
    if (firstInvalid) {
      firstInvalid.focus();
      return false;
    }
    return true;
  };
}

const PAN_REGEX = /^[A-Z]{5}[0-9]{4}[A-Z]$/;
const AADHAAR_REGEX = /^\d{12}$/;
const IFSC_REGEX = /^[A-Z]{4}0[A-Z0-9]{6}$/;
const MOBILE_REGEX = /^[+\d][\d\s-]{8,14}$/;
const LAST4_REGEX = /^\d{4}$/;

export function normalizePan(value) {
  return String(value || "").trim().toUpperCase().replace(/\s+/g, "");
}

export function isValidPan(value) {
  const norm = normalizePan(value);
  return norm === "" || PAN_REGEX.test(norm);
}

export function normalizeAadhaar(value) {
  return String(value || "").replace(/[\s-]+/g, "").trim();
}

export function isValidAadhaar(value) {
  const norm = normalizeAadhaar(value);
  return norm === "" || AADHAAR_REGEX.test(norm);
}

export function normalizeIfsc(value) {
  return String(value || "").trim().toUpperCase();
}

export function isValidIfsc(value) {
  const norm = normalizeIfsc(value);
  return IFSC_REGEX.test(norm);
}

export function isValidMobile(value) {
  const trimmed = String(value || "").trim();
  return MOBILE_REGEX.test(trimmed);
}

export function isValidLastFourDigits(value) {
  return LAST4_REGEX.test(String(value || "").trim());
}

export function containsForbiddenSecretPattern(value) {
  const lower = String(value || "").toLowerCase();
  return /\b(cvv|cvc|tpin|upi\s*pin|atm\s*pin|mpin)\b/.test(lower);
}

export function roundCurrency(num) {
  const parsed = Number(num);
  if (!Number.isFinite(parsed)) return 0;
  return Math.round((parsed + Number.EPSILON) * 100) / 100;
}

