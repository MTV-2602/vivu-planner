export const MINUTES_PER_DAY = 24 * 60;

export function formatCalendarTime(minutes: number) {
  return `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;
}

export function parseCalendarTime(text: string) {
  const match = /^(\d{1,2}):([0-5]\d)$/.exec(text.trim());
  if (!match || Number(match[1]) >= 24) return null;
  return Number(match[1]) * 60 + Number(match[2]);
}

export function getCalendarTimeRange(startHour: number, startMinute: number, durationMinutes: number) {
  const start = startHour * 60 + startMinute;
  return {
    start_time: formatCalendarTime(start),
    end_time: formatCalendarTime(Math.min(start + durationMinutes, MINUTES_PER_DAY)),
  };
}
