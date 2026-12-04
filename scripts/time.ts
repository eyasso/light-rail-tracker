/**
 * עזרי זמן לפי אזור הזמן Asia/Jerusalem (כולל שעון קיץ).
 * GTFS מגדיר זמנים כ"שניות מתחילת יום השירות", ויכול לעבור את 24:00.
 */
import { config } from './config.ts';

const partsFmt = new Intl.DateTimeFormat('en-US', {
  timeZone: config.timeZone,
  year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', second: '2-digit',
  hourCycle: 'h23',
});

function localParts(epochMs: number) {
  const p: Record<string, number> = {};
  for (const x of partsFmt.formatToParts(new Date(epochMs))) {
    if (x.type !== 'literal') p[x.type] = Number(x.value);
  }
  return p as { year: number; month: number; day: number; hour: number; minute: number; second: number };
}

/** הפרש אזור הזמן מ-UTC (במילישניות) ברגע נתון */
function tzOffsetMs(epochMs: number): number {
  const p = localParts(epochMs);
  const asUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
  return asUtc - Math.floor(epochMs / 1000) * 1000;
}

/** תאריך מקומי בפורמט GTFS (YYYYMMDD) */
export function localDateStr(epochMs: number): string {
  const p = localParts(epochMs);
  return `${p.year}${String(p.month).padStart(2, '0')}${String(p.day).padStart(2, '0')}`;
}

/** מוסיף ימים לתאריך YYYYMMDD */
export function addDays(dateStr: string, days: number): string {
  const y = Number(dateStr.slice(0, 4));
  const m = Number(dateStr.slice(4, 6));
  const d = Number(dateStr.slice(6, 8));
  const t = new Date(Date.UTC(y, m - 1, d + days));
  return `${t.getUTCFullYear()}${String(t.getUTCMonth() + 1).padStart(2, '0')}${String(t.getUTCDate()).padStart(2, '0')}`;
}

/** יום בשבוע (0=ראשון) של תאריך YYYYMMDD */
export function weekday(dateStr: string): number {
  return new Date(Date.UTC(Number(dateStr.slice(0, 4)), Number(dateStr.slice(4, 6)) - 1, Number(dateStr.slice(6, 8)))).getUTCDay();
}

/**
 * הופך "יום שירות + שניות מתחילתו" לזמן אבסולוטי (epoch ms).
 * לפי תקן GTFS, הבסיס הוא "12:00 פחות 12 שעות" ביום השירות, כך שגם ימים עם מעבר שעון מחושבים נכון.
 */
export function serviceTimeToEpoch(dateStr: string, seconds: number): number {
  const y = Number(dateStr.slice(0, 4));
  const m = Number(dateStr.slice(4, 6));
  const d = Number(dateStr.slice(6, 8));
  const noonUtcGuess = Date.UTC(y, m - 1, d, 12, 0, 0);
  const noonLocal = noonUtcGuess - tzOffsetMs(noonUtcGuess);
  return noonLocal - 12 * 3600_000 + seconds * 1000;
}

/** "HH:MM:SS" לשניות (תומך בשעות מעל 24) */
export function gtfsTimeToSec(t: string): number {
  if (!t) return NaN;
  const [h, m, s] = t.trim().split(':').map(Number);
  return h * 3600 + m * 60 + (s || 0);
}
