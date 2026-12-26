import { getDatabase } from '@/database/client';
import { getDailyActivity, getHourlyActivity } from '@/repositories/activityRepository';
import { getDeviceTimeZone, getLocalDayKey } from '@/utils/calendar';

export async function loadTodayActivitySnapshot(dayKey = null) {
  const db = await getDatabase();
  const targetDay = dayKey || getLocalDayKey(Date.now(), getDeviceTimeZone());
  const [daily, hourly] = await Promise.all([
    getDailyActivity(db, targetDay),
    getHourlyActivity(db, targetDay),
  ]);

  return {
    dayKey: targetDay,
    daily,
    hourly,
  };
}
