/**
 * Calendar-aware local day boundary utilities.
 *
 * Critical rules:
 * - Never assume every day is exactly 24 hours (DST spring-forward is ~23h,
 *   fall-back is ~25h).
 * - Derive local day keys (YYYY-MM-DD) from calendar components (year, month, day)
 *   rather than dividing timestamps by 86,400,000 ms.
 * - Accept optional explicit timezoneId for deterministic unit testing and
 *   consistent local-date attribution.
 */

export function getDeviceTimeZone() {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  } catch {
    return 'UTC';
  }
}

function pad2(n) {
  return String(n).padStart(2, '0');
}

/**
 * Extracts local calendar parts { year, month, day, hour, minute, second }
 * for a given epoch ms timestamp in the specified IANA timezone (or device local).
 */
export function getLocalCalendarParts(timestampMs, timeZone = getDeviceTimeZone()) {
  const date = new Date(timestampMs);
  if (Number.isNaN(date.getTime())) {
    return null;
  }

  try {
    const formatter = new Intl.DateTimeFormat('en-CA', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hourCycle: 'h23',
    });
    const parts = formatter.formatToParts(date);
    const map = {};
    for (const part of parts) {
      if (part.type !== 'literal') {
        map[part.type] = Number(part.value);
      }
    }
    const hour = map.hour === 24 ? 0 : map.hour;
    return {
      year: map.year,
      month: map.month,
      day: map.day,
      hour,
      minute: map.minute,
      second: map.second,
    };
  } catch {
    // Safe fallback to runtime local timezone if Intl fails with an invalid zone
    return {
      year: date.getFullYear(),
      month: date.getMonth() + 1,
      day: date.getDate(),
      hour: date.getHours(),
      minute: date.getMinutes(),
      second: date.getSeconds(),
    };
  }
}

/**
 * Formats a timestamp into a local calendar day key: "YYYY-MM-DD".
 */
export function getLocalDayKey(timestampMs, timeZone = getDeviceTimeZone()) {
  const parts = getLocalCalendarParts(timestampMs, timeZone);
  if (!parts) return null;
  return `${parts.year}-${pad2(parts.month)}-${pad2(parts.day)}`;
}

/**
 * Returns the local hour (0–23) for a given epoch timestamp.
 */
export function getLocalHour(timestampMs, timeZone = getDeviceTimeZone()) {
  const parts = getLocalCalendarParts(timestampMs, timeZone);
  return parts ? parts.hour : null;
}

/**
 * Computes the UTC offset in minutes at a specific instant in a timezone.
 * Positive values are east of UTC (e.g. Asia/Kolkata = +330), negative west.
 */
export function getUtcOffsetMinutes(timestampMs, timeZone = getDeviceTimeZone()) {
  const parts = getLocalCalendarParts(timestampMs, timeZone);
  if (!parts) return 0;
  const asUtc = Date.UTC(
    parts.year,
    parts.month - 1,
    parts.day,
    parts.hour,
    parts.minute,
    parts.second
  );
  const roundedMs = Math.floor(timestampMs / 1000) * 1000;
  return Math.round((asUtc - roundedMs) / 60000);
}

/**
 * Parses a "YYYY-MM-DD" day key into integer parts.
 */
export function parseDayKey(dayKey) {
  if (typeof dayKey !== 'string') return null;
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dayKey);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  return { year, month, day };
}

/**
 * Shifts a calendar day key by integer days using UTC calendar arithmetic
 * (immune to DST 23h/25h transitions).
 */
export function shiftDayKey(dayKey, deltaDays) {
  const parts = parseDayKey(dayKey);
  if (!parts || !Number.isInteger(deltaDays)) return null;
  const utcDate = new Date(Date.UTC(parts.year, parts.month - 1, parts.day + deltaDays));
  return `${utcDate.getUTCFullYear()}-${pad2(utcDate.getUTCMonth() + 1)}-${pad2(
    utcDate.getUTCDate()
  )}`;
}

/**
 * Returns the signed calendar day difference (toDayKey - fromDayKey).
 */
export function diffDayKeys(fromDayKey, toDayKey) {
  const a = parseDayKey(fromDayKey);
  const b = parseDayKey(toDayKey);
  if (!a || !b) return null;
  const msA = Date.UTC(a.year, a.month - 1, a.day);
  const msB = Date.UTC(b.year, b.month - 1, b.day);
  return Math.round((msB - msA) / 86400000);
}

/**
 * Finds the exact UTC epoch ms representing local midnight (00:00:00.000)
 * of the given dayKey in the given IANA timezone, accounting for DST transitions.
 */
export function getStartOfLocalDayMs(dayKey, timeZone = getDeviceTimeZone()) {
  const parts = parseDayKey(dayKey);
  if (!parts) return null;
  // Initial guess: midnight UTC for that calendar date
  const targetUtc = Date.UTC(parts.year, parts.month - 1, parts.day, 0, 0, 0, 0);
  const offset1 = getUtcOffsetMinutes(targetUtc, timeZone);
  let candidate = targetUtc - offset1 * 60000;
  // Second pass handles DST boundaries occurring between guess and true midnight
  const offset2 = getUtcOffsetMinutes(candidate, timeZone);
  if (offset2 !== offset1) {
    candidate = targetUtc - offset2 * 60000;
  }
  return candidate;
}

/**
 * Returns the exact [startMs, endMs) UTC interval for a local calendar day.
 * Duration may be 23h, 24h, or 25h across DST transitions.
 */
export function getLocalDayBounds(dayKey, timeZone = getDeviceTimeZone()) {
  const startMs = getStartOfLocalDayMs(dayKey, timeZone);
  const nextKey = shiftDayKey(dayKey, 1);
  const endMs = nextKey ? getStartOfLocalDayMs(nextKey, timeZone) : null;
  if (startMs === null || endMs === null) return null;
  return {
    dayKey,
    timeZone,
    startMs,
    endMs,
    durationHours: (endMs - startMs) / 3600000,
  };
}

/**
 * Splits a [startMs, endMs) UTC interval into contiguous sub-intervals aligned
 * to local calendar day boundaries (DST-safe). Used so iOS historical queries
 * never lump multi-day intervals into a single day.
 */
export function splitRangeByLocalDays(startMs, endMs, timeZone = getDeviceTimeZone()) {
  if (
    typeof startMs !== 'number' ||
    typeof endMs !== 'number' ||
    !Number.isFinite(startMs) ||
    !Number.isFinite(endMs) ||
    endMs <= startMs
  ) {
    return [];
  }

  const segments = [];
  let cursor = startMs;
  let guard = 0;

  while (cursor < endMs && guard < 366) {
    guard += 1;
    const dayKey = getLocalDayKey(cursor, timeZone);
    const bounds = dayKey ? getLocalDayBounds(dayKey, timeZone) : null;
    if (!bounds || bounds.endMs <= cursor) {
      break;
    }
    const segEnd = Math.min(endMs, bounds.endMs);
    if (segEnd > cursor) {
      segments.push({
        dayKey,
        startMs: cursor,
        endMs: segEnd,
      });
    }
    cursor = segEnd;
  }

  return segments;
}

/**
 * Formats a day key for display (e.g., "Fri, Dec 25").
 */
export function formatDayKeyLabel(dayKey, referenceDayKey = null) {
  if (referenceDayKey && dayKey === referenceDayKey) {
    return 'Today';
  }
  if (referenceDayKey && dayKey === shiftDayKey(referenceDayKey, -1)) {
    return 'Yesterday';
  }
  const parts = parseDayKey(dayKey);
  if (!parts) return dayKey || '';
  const utcMidday = new Date(Date.UTC(parts.year, parts.month - 1, parts.day, 12, 0, 0));
  try {
    return new Intl.DateTimeFormat(undefined, {
      timeZone: 'UTC',
      weekday: 'short',
      month: 'short',
      day: 'numeric',
    }).format(utcMidday);
  } catch {
    return dayKey;
  }
}

export function formatLongDate(dayKey) {
  const parts = parseDayKey(dayKey);
  if (!parts) return dayKey || '';
  const utcMidday = new Date(Date.UTC(parts.year, parts.month - 1, parts.day, 12, 0, 0));
  try {
    return new Intl.DateTimeFormat(undefined, {
      timeZone: 'UTC',
      weekday: 'long',
      month: 'long',
      day: 'numeric',
      year: 'numeric',
    }).format(utcMidday);
  } catch {
    return dayKey;
  }
}
