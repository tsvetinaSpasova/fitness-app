// Training weeks run Monday 00:00 to Sunday 23:59 in the coach's time zone,
// so weekly progress resets at the same moment for everyone regardless of
// where the server runs (Vercel renders in UTC).
// No imports on purpose: the e2e tests use this too.

export const WEEK_TIME_ZONE = "Europe/London";

/** Offset of `timeZone` from UTC at instant `date`, in milliseconds. */
function zoneOffsetMs(date: Date, timeZone: string) {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone,
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  }).formatToParts(date);
  const get = (type: string) => Number(parts.find((p) => p.type === type)!.value);
  const asUtc = Date.UTC(get("year"), get("month") - 1, get("day"), get("hour"), get("minute"), get("second"));
  return asUtc - Math.floor(date.getTime() / 1000) * 1000;
}

/** The instant the current training week began: Monday 00:00 in `timeZone`. */
export function startOfTrainingWeek(now = new Date(), timeZone = WEEK_TIME_ZONE): Date {
  // Wall-clock "now" in the zone, expressed as if it were UTC.
  const local = new Date(now.getTime() + zoneOffsetMs(now, timeZone));
  const daysSinceMonday = (local.getUTCDay() + 6) % 7;
  const mondayLocal = Date.UTC(
    local.getUTCFullYear(),
    local.getUTCMonth(),
    local.getUTCDate() - daysSinceMonday
  );
  // Convert local midnight back to a real instant. Midnight is never inside a
  // UK DST jump (those happen at 01:00/02:00), so one offset lookup is enough.
  return new Date(mondayLocal - zoneOffsetMs(new Date(mondayLocal), timeZone));
}

/** True if `date` falls in the current Monday–Sunday training week. */
export function isInCurrentTrainingWeek(date: string | Date, now = new Date()) {
  return new Date(date).getTime() >= startOfTrainingWeek(now).getTime();
}
