// This module provides time parsing and display formatting methods.

// Parse photo taken time string into local Date representing the exact wall-clock shooting time, preventing day-shift bugs across timezones.
function parseTime(value: string | null | undefined): Date | null {
  if (!value) return null;
  const text = String(value).trim();
  if (!text) return null;

  // Extract wall-clock date components (YYYY-MM-DD HH:mm:ss, YYYY:MM:DD, or ISO with/without timezone)
  // directly to preserve the actual photo shooting calendar day and hour without timezone rolling.
  const localMatch = text.match(/^(\d{4})[:\-](\d{2})[:\-](\d{2})(?:[T\s](\d{2}):(\d{2})(?::(\d{2}))?)?/);
  if (localMatch) {
    const [, y, m, d, h, min, s] = localMatch;
    const local = new Date(Number(y), Number(m) - 1, Number(d), Number(h || 0), Number(min || 0), Number(s || 0));
    if (!Number.isNaN(local.getTime())) {
      return local;
    }
  }

  const date = new Date(text);
  if (Number.isNaN(date.getTime())) {
    return null;
  }

  return date;
}

// Safely normalize date inputs (ISO, PostgreSQL timestamptz, timestamps) into a standard UTC ISO string (ending with Z).
function toUtcIsoString(dateInput: string | Date | number | null | undefined): string | null {
  if (dateInput === null || dateInput === undefined || dateInput === "") {
    return null;
  }
  if (dateInput instanceof Date) {
    return Number.isNaN(dateInput.getTime()) ? null : dateInput.toISOString();
  }
  if (typeof dateInput === "number") {
    const d = new Date(dateInput);
    return Number.isNaN(d.getTime()) ? null : d.toISOString();
  }

  let text = String(dateInput).trim();
  if (!text) return null;

  // If already standard ISO ending with Z (e.g. "2026-10-03T14:16:50.041Z"):
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$/.test(text)) {
    return text;
  }

  // Normalize PostgreSQL timestamp format: replace space with 'T'
  if (text.includes(" ") && !text.includes("T")) {
    text = text.replace(" ", "T");
  }

  // Normalize PostgreSQL 2-digit timezone offset (e.g. +00 or -08) to standard RFC 3339 (+00:00 or -08:00)
  if (/[+-]\d{2}$/.test(text)) {
    text = `${text}:00`;
  }

  // If no timezone indicator present, force UTC evaluation by appending 'Z'
  if (!text.endsWith("Z") && !/[+-]\d{2}:\d{2}$/.test(text)) {
    text = `${text}Z`;
  }

  const d = new Date(text);
  if (!Number.isNaN(d.getTime())) {
    return d.toISOString();
  }

  const fallback = new Date(dateInput);
  if (!Number.isNaN(fallback.getTime())) {
    return fallback.toISOString();
  }

  return null;
}

// Parse ISO or database date string into millisecond timestamp accurately in UTC.
function parseUtcTime(value: string | Date | number | null | undefined): number | null {
  if (value === null || value === undefined || value === "") {
    return null;
  }
  if (value instanceof Date) {
    const ms = value.getTime();
    return Number.isNaN(ms) ? null : ms;
  }
  if (typeof value === "number") {
    return Number.isNaN(value) ? null : value;
  }

  const iso = toUtcIsoString(value);
  if (!iso) return null;

  const d = new Date(iso);
  const ms = d.getTime();
  return Number.isNaN(ms) ? null : ms;
}

// Format photo shooting time as local date, for list display.
function formatPhotoTakenDate(takenTime: string | null | undefined, locale = "en") {
  if (!takenTime) {
    return null
  }

  const date = parseTime(takenTime)
  if (!date) {
    return null
  }

  return new Intl.DateTimeFormat(locale, {
    year: "numeric",
    month: "long",
    day: "numeric",
    weekday: "long",
  }).format(date)
}

// Format photo shooting time as local date and time, for detailed display.
function formatPhotoTakenDateTime(takenTime: string | null | undefined, locale = "en") {
  if (!takenTime) {
    return null
  }

  const date = parseTime(takenTime)
  if (!date) {
    return takenTime
  }

  return new Intl.DateTimeFormat(locale, {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  }).format(date)
}

// Format recycling time as relative description.
function formatRecycleTime(recycleTime?: string | null, locale = "en") {
  if (!recycleTime) {
    return ""
  }

  const time = parseUtcTime(recycleTime)
  if (time === null) {
    return ""
  }

  const diff = Math.max(0, Date.now() - time)
  const hour = 60 * 60 * 1000
  const day = 24 * hour
  const rtf = new Intl.RelativeTimeFormat(locale, { numeric: "auto" })

  if (diff < hour) {
    return rtf.format(0, "hour")
  }

  if (diff < day) {
    return rtf.format(-Math.floor(diff / hour), "hour")
  }

  return rtf.format(-Math.floor(diff / day), "day")
}

// Format relative time via Intl.RelativeTimeFormat for multi-locale display.
function formatRelativeTime(dateStr: string | number | Date | null | undefined, locale = "en"): string {
  if (!dateStr) {
    return ""
  }

  const time = parseUtcTime(dateStr)
  if (time === null) {
    return String(dateStr)
  }

  const diffMs = Math.max(0, Date.now() - time)
  const diffSec = Math.floor(diffMs / 1000)
  const diffMin = Math.floor(diffSec / 60)
  const diffHour = Math.floor(diffMin / 60)
  const diffDay = Math.floor(diffHour / 24)
  const rtf = new Intl.RelativeTimeFormat(locale, { numeric: "auto", style: "narrow" })

  if (diffSec < 60) {
    return rtf.format(0, "second")
  }

  if (diffMin < 60) {
    return rtf.format(-diffMin, "minute")
  }

  if (diffHour < 24) {
    return rtf.format(-diffHour, "hour")
  }

  if (diffDay < 30) {
    return rtf.format(-diffDay, "day")
  }

  const date = new Date(time)
  return new Intl.DateTimeFormat(locale, {
    year: "numeric",
    month: "short",
    day: "numeric",
  }).format(date)
}

// Format "X years ago" relative description using the active locale.
function formatYearsAgo(yearsAgo: number, locale = "en"): string {
  return new Intl.RelativeTimeFormat(locale, { numeric: "always" }).format(-yearsAgo, "year")
}

// Read the current browser relative UTC offset minutes, East Eighth District is 480.
function getLocalTzOffsetMin() {
  return -new Date().getTimezoneOffset()
}

export {
  formatPhotoTakenDate,
  formatPhotoTakenDateTime,
  formatRecycleTime,
  formatRelativeTime,
  formatYearsAgo,
  getLocalTzOffsetMin,
  parseTime,
  parseUtcTime,
  toUtcIsoString,
}

