/** Number parsing and formatting. The interface uses a decimal point and no thousands separator. */

const NUMBER_PATTERN = /^[+-]?(\d+(\.\d*)?|\.\d+)$/;

/**
 * Parses form text as a number. Only the decimal point is accepted as separator; a comma is
 * rejected, so "1,420" is never read as 1.42. Returns `null` for empty or non-numeric text.
 */
export function parseNumber(text: string): number | null {
  const trimmed = text.trim();
  if (!NUMBER_PATTERN.test(trimmed)) return null;
  const value = Number(trimmed);
  return Number.isFinite(value) ? value : null;
}

/** Fixed number of decimals, decimal point, no thousands separator. */
export function formatNumber(value: number, digits: number): string {
  // Strips floating-point residue such as 468.74999999999994, which would otherwise round to "468.7" instead of "468.8".
  const cleaned = Number(value.toPrecision(12));
  return formatClean(cleaned, digits);
}

function formatClean(value: number, digits: number): string {
  return new Intl.NumberFormat("en-US", {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
    useGrouping: false,
  }).format(value);
}

/** Shortest form for prefilled values, without trailing zeros: 3 → "3", 0.4 → "0.4". */
export function formatInput(value: number): string {
  return String(value);
}

/** Duration in h, min and s: "45 s", "3 min 20 s", "1 h 5 min". */
export function formatDuration(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return "";
  if (seconds < 10 && seconds % 1 !== 0) return `${formatNumber(seconds, 1)} s`;
  const total = Math.round(seconds);
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const rest = total % 60;
  if (hours > 0) return minutes > 0 ? `${hours} h ${minutes} min` : `${hours} h`;
  if (minutes > 0) return rest > 0 ? `${minutes} min ${rest} s` : `${minutes} min`;
  return `${rest} s`;
}

/** Duration as a clock, for tight spaces: "0:07", "3:20", "1:05:00". */
export function formatClock(seconds: number): string {
  const total = Math.max(0, Math.round(Number.isFinite(seconds) ? seconds : 0));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const rest = String(total % 60).padStart(2, "0");
  return hours > 0 ? `${hours}:${String(minutes).padStart(2, "0")}:${rest}` : `${minutes}:${rest}`;
}

/** File size in multiples of 1024: "8 KB", "1.2 MB". */
export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return "";
  if (bytes < 1024) return `${bytes} B`;
  const kilobytes = bytes / 1024;
  if (kilobytes < 1024) return `${formatNumber(kilobytes, kilobytes < 10 ? 1 : 0)} KB`;
  const megabytes = kilobytes / 1024;
  return `${formatNumber(megabytes, megabytes < 100 ? 1 : 0)} MB`;
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

type DateParts = (type: Intl.DateTimeFormatPartTypes) => string;

function dateParts(iso: string, timeZone?: string): DateParts | null {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return null;
  const parts = new Intl.DateTimeFormat("en-US", {
    day: "numeric",
    month: "numeric",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
    timeZone,
  }).formatToParts(date);
  return (type) => parts.find((item) => item.type === type)?.value ?? "";
}

/**
 * Date and time as "27 Nov 2026, 22:05" (24-hour clock, always ending in "HH:MM"), in the local
 * time zone unless one is given.
 */
export function formatDateTime(iso: string, timeZone?: string): string {
  const part = dateParts(iso, timeZone);
  if (!part) return "";
  return `${part("day")} ${MONTHS[Number(part("month")) - 1]} ${part("year")}, ${part("hour")}:${part("minute")}`;
}

/** Calendar date as "27 Nov 2026", in the local time zone unless one is given. */
export function formatDate(iso: string, timeZone?: string): string {
  const part = dateParts(iso, timeZone);
  if (!part) return "";
  return `${part("day")} ${MONTHS[Number(part("month")) - 1]} ${part("year")}`;
}

/** Interval between two instants [s]. */
export function secondsBetween(startIso: string, endIso: string): number {
  return (new Date(endIso).getTime() - new Date(startIso).getTime()) / 1000;
}
