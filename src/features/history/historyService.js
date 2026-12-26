import { getDatabase } from '@/database/client';
import { getDailyActivity, getDailyHistory, getHourlyActivity } from '@/repositories/activityRepository';

export async function loadActivityHistory(limit = 90, offset = 0) {
  const db = await getDatabase();
  return getDailyHistory(db, limit, offset);
}

export async function loadHistoryDayDetail(dayKey) {
  const db = await getDatabase();
  const [daily, hourly] = await Promise.all([
    getDailyActivity(db, dayKey),
    getHourlyActivity(db, dayKey),
  ]);
  return { daily, hourly };
}
