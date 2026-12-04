/**
 * Builds site/data/departures.json from the official MOT GTFS file.
 *
 *   npm run build-data
 *
 * Output: for each corridor, every departure from the origin station in the right direction,
 * from yesterday through `daysAhead` days ahead (limited to the file's coverage range).
 * Times are epoch seconds, so the page needs no time-zone math.
 *
 * Safety: if a corridor gets no departures across the whole range (meaning a station or line
 * name changed in the file), the script fails and doesn't write a file. That way the last good
 * version stays published.
 */
import fsp from 'node:fs/promises';
import path from 'node:path';
import { config } from './config.ts';
import { buildIndex, downloadGtfs, serviceActive } from './gtfs.ts';
import { addDays, localDateStr, serviceTimeToEpoch, weekday } from './time.ts';

const { zipPath, lastModified } = await downloadGtfs();
const index = await buildIndex(zipPath, lastModified);

const today = localDateStr(Date.now());
const dates: string[] = [];
for (let i = -1; i <= config.daysAhead; i++) {
  const d = addDays(today, i);
  if (d >= index.coverage.from && d <= index.coverage.to) dates.push(d);
}
console.log(`[build] Dates: ${dates.join(', ')}`);

const corridors = config.corridors.map((cor) => {
  const originNames = new Set(cor.originNames);
  const dirCities = new Set(cor.directionCities);
  const originStops = Object.values(index.stops).filter((s) => originNames.has(s.name));
  if (!originStops.length) throw new Error(`Origin station "${cor.originNames.join('/')}" not found in the GTFS file`);
  const originIds = new Set(originStops.map((s) => s.id));

  // Trips on the requested line that pass the origin station and then continue in the right direction
  const candidates = Object.values(index.trips).flatMap((trip) => {
    if (index.routes[trip.routeId]?.shortName !== cor.line) return [];
    const i = trip.stops.findIndex((ts) => originIds.has(ts.stopId));
    if (i < 0 || i === trip.stops.length - 1) return [];
    const after = trip.stops.slice(i + 1).map((ts) => index.stops[ts.stopId]).filter(Boolean);
    if (!after.some((s) => dirCities.has(s.city))) return [];
    const final = after[after.length - 1].name;
    return [{ trip, dep: trip.stops[i].dep, dest: cor.destLabels?.[final] ?? final }];
  });

  const seen = new Set<string>();
  const departures: { t: number; d: string }[] = [];
  const perDay: Record<string, number> = {};
  for (const date of dates) {
    const wd = weekday(date);
    for (const c of candidates) {
      if (!serviceActive(index, c.trip.serviceId, date, wd)) continue;
      const t = Math.round(serviceTimeToEpoch(date, c.dep) / 1000);
      const key = `${t}|${c.dest}`;
      if (seen.has(key)) continue;
      seen.add(key);
      departures.push({ t, d: c.dest });
      perDay[date] = (perDay[date] ?? 0) + 1;
    }
  }
  departures.sort((a, b) => a.t - b.t);

  const routeIds = [...new Set(candidates.map((c) => c.trip.routeId))];
  console.log(`[build] ${cor.title}: line R${cor.line} (route_id ${routeIds.join(',')}), stations ${originStops.map((s) => `${s.code}/platform ${s.platform}`).join(', ')}`);
  console.log(`[build]   Departures per day: ${JSON.stringify(perDay)}; destinations: ${[...new Set(departures.map((x) => x.d))].join(', ')}`);
  if (!departures.length) throw new Error(`No departures found for "${cor.title}" — check station/line names in the file`);

  return {
    id: cor.id,
    title: cor.title,
    line: `R${cor.line}`,
    stop: { name: originStops[0].name, codes: [...new Set(originStops.map((s) => s.code))] },
    departures,
  };
});

const out = {
  version: 1,
  generatedAt: new Date().toISOString(),
  timeZone: config.timeZone,
  source: {
    name: 'משרד התחבורה – GTFS רשמי',
    url: config.gtfsUrl,
    lastModified: index.lastModified,
    coverage: index.coverage,
  },
  dates,
  corridors,
};

await fsp.mkdir(path.dirname(config.outFile), { recursive: true });
await fsp.writeFile(config.outFile, JSON.stringify(out));
const size = (await fsp.stat(config.outFile)).size;
console.log(`[build] Wrote ${path.relative(process.cwd(), config.outFile)} (${(size / 1024).toFixed(1)}KB)`);
