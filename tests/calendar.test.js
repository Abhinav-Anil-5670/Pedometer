import {
  diffDayKeys,
  getLocalDayBounds,
  getLocalDayKey,
  getLocalHour,
  shiftDayKey,
  splitRangeByLocalDays,
} from '@/utils/calendar';

describe('Calendar-aware local day boundaries', () => {
  test('handles midnight rollover accurately in UTC and Asia/Kolkata', () => {
    const beforeMidnightKolkata = Date.UTC(2026, 11, 25, 18, 29, 59); // 23:59:59 IST
    const afterMidnightKolkata = Date.UTC(2026, 11, 25, 18, 30, 1);   // 00:00:01 IST next day

    expect(getLocalDayKey(beforeMidnightKolkata, 'Asia/Kolkata')).toBe('2026-12-25');
    expect(getLocalHour(beforeMidnightKolkata, 'Asia/Kolkata')).toBe(23);
    expect(getLocalDayKey(afterMidnightKolkata, 'Asia/Kolkata')).toBe('2026-12-26');
    expect(getLocalHour(afterMidnightKolkata, 'Asia/Kolkata')).toBe(0);
  });

  test('computes exact 23-hour DST spring-forward day bounds in America/New_York', () => {
    // 2026-03-08 is US spring-forward day
    const bounds = getLocalDayBounds('2026-03-08', 'America/New_York');
    expect(bounds.durationHours).toBe(23);
    expect(getLocalDayKey(bounds.startMs - 1000, 'America/New_York')).toBe('2026-03-07');
    expect(getLocalDayKey(bounds.startMs, 'America/New_York')).toBe('2026-03-08');
    expect(getLocalDayKey(bounds.endMs, 'America/New_York')).toBe('2026-03-09');
  });

  test('computes exact 25-hour DST fall-back day bounds in America/New_York', () => {
    // 2026-11-01 is US fall-back day
    const bounds = getLocalDayBounds('2026-11-01', 'America/New_York');
    expect(bounds.durationHours).toBe(25);
    expect(getLocalDayKey(bounds.endMs - 1000, 'America/New_York')).toBe('2026-11-01');
    expect(getLocalDayKey(bounds.endMs, 'America/New_York')).toBe('2026-11-02');
  });

  test('computes timezone changes without mutating historical day keys', () => {
    const instant = Date.UTC(2026, 11, 25, 22, 0, 0);
    expect(getLocalDayKey(instant, 'America/Los_Angeles')).toBe('2026-12-25');
    expect(getLocalDayKey(instant, 'Asia/Tokyo')).toBe('2026-12-26');
  });

  test('shifts and diffs multi-day gaps across leap year boundaries', () => {
    expect(shiftDayKey('2024-02-28', 1)).toBe('2024-02-29');
    expect(shiftDayKey('2024-02-29', 1)).toBe('2024-03-01');
    expect(diffDayKeys('2026-12-22', '2026-12-25')).toBe(3);
    expect(diffDayKeys('2026-12-25', '2026-12-22')).toBe(-3);
  });

  test('splits cross-midnight ranges by local calendar days without losing coverage', () => {
    const startMs = Date.UTC(2026, 11, 24, 22, 0, 0);
    const endMs = Date.UTC(2026, 11, 26, 8, 30, 0);
    const segments = splitRangeByLocalDays(startMs, endMs, 'UTC');

    expect(segments).toHaveLength(3);
    expect(segments[0].dayKey).toBe('2026-12-24');
    expect(segments[1].dayKey).toBe('2026-12-25');
    expect(segments[2].dayKey).toBe('2026-12-26');
    expect(segments[0].startMs).toBe(startMs);
    expect(segments[0].endMs).toBe(segments[1].startMs);
    expect(segments[1].endMs).toBe(segments[2].startMs);
    expect(segments[2].endMs).toBe(endMs);
  });
});
