/**
 * Date helpers for the client report. Everything is reduced to a plain ISO day
 * (yyyy-mm-dd) in a FIXED zone, so the server's own timezone can never shift a
 * day, and formatting a day string involves no timezone at all.
 */
export const REPORT_TIME_ZONE = "America/Los_Angeles";

const fmt = new Intl.DateTimeFormat("en-CA", {
  timeZone: REPORT_TIME_ZONE,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});

/** Strict calendar-valid yyyy-mm-dd. */
export function isIsoDay(value: unknown): value is string {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const d = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === value;
}

/** A stored timestamp -> its calendar day in America/Los_Angeles, or null if unusable. */
export function laDay(ts: string | null | undefined): string | null {
  if (!ts) return null;
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return null;
  const parts = fmt.formatToParts(d);
  const get = (t: string) => parts.find((p) => p.type === t)?.value;
  const out = `${get("year")}-${get("month")}-${get("day")}`;
  return isIsoDay(out) ? out : null;
}

const SHORT = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** "2026-12-12" -> "12 Dec 2026"; anything else -> "". */
export function formatShortDay(iso: string | null): string {
  if (!isIsoDay(iso)) return "";
  return `${Number(iso.slice(8, 10))} ${SHORT[Number(iso.slice(5, 7)) - 1]} ${iso.slice(0, 4)}`;
}

const stamp = new Intl.DateTimeFormat("en-US", {
  timeZone: REPORT_TIME_ZONE,
  year: "numeric",
  month: "short",
  day: "numeric",
  hour: "numeric",
  minute: "2-digit",
  hour12: true,
  timeZoneName: "short",
});

/** A stored timestamp -> "16 Dec 2026, 3:42 PM PST" in America/Los_Angeles, or "" if unusable. */
export function formatLaDateTime(ts: string | null | undefined): string {
  if (!ts) return "";
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return "";
  const parts = stamp.formatToParts(d);
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "";
  return `${get("day")} ${get("month")} ${get("year")}, ${get("hour")}:${get("minute")} ${get("dayPeriod")} ${get("timeZoneName")}`;
}
