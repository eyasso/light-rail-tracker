/**
 * Downloads and reads the official MOT GTFS file.
 *
 * The file is a ZIP of about 170MB, and stop_times.txt inside it is close to 1GB.
 * So it's read as a stream straight from the ZIP, line by line, and only Red Line
 * trips are kept in memory.
 */
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import readline from 'node:readline';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import yauzl from 'yauzl';
import { config } from './config.ts';
import { gtfsTimeToSec } from './time.ts';

export interface StopInfo { id: string; code: string; name: string; city: string; platform: string }
export interface TripStop { stopId: string; seq: number; dep: number }
export interface TripInfo { id: string; routeId: string; serviceId: string; headsign: string; stops: TripStop[] }
export interface RouteInfo { id: string; agencyName: string; shortName: string; longName: string }
export interface ServiceCalendar { days: boolean[]; start: string; end: string; added: string[]; removed: string[] }

export interface GtfsIndex {
  lastModified: string;
  routes: Record<string, RouteInfo>;
  stops: Record<string, StopInfo>;
  trips: Record<string, TripInfo>;
  calendar: Record<string, ServiceCalendar>;
  coverage: { from: string; to: string };
}

const log = (msg: string) => console.log(`[gtfs] ${msg}`);

// ---------- CSV ----------

/** Splits a CSV line (with quote support). MOT GTFS fields never span multiple lines. */
function parseCsvLine(line: string): string[] {
  if (line.indexOf('"') === -1) return line.split(',');
  const out: string[] = [];
  let cur = '';
  let q = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (q) {
      if (c === '"') { if (line[i + 1] === '"') { cur += '"'; i++; } else q = false; } else cur += c;
    } else if (c === '"') q = true;
    else if (c === ',') { out.push(cur); cur = ''; }
    else cur += c;
  }
  out.push(cur);
  return out;
}

function openEntry(zip: string, name: string): Promise<Readable | null> {
  return new Promise((resolve, reject) => {
    yauzl.open(zip, { lazyEntries: true, autoClose: false }, (err, zf) => {
      if (err || !zf) return reject(err);
      let found = false;
      zf.on('entry', (entry: yauzl.Entry) => {
        if (entry.fileName !== name) return zf.readEntry();
        found = true;
        zf.openReadStream(entry, (e2, stream) => {
          if (e2 || !stream) { zf.close(); return reject(e2); }
          stream.on('end', () => zf.close());
          resolve(stream);
        });
      });
      zf.on('end', () => { if (!found) { zf.close(); resolve(null); } });
      zf.on('error', reject);
      zf.readEntry();
    });
  });
}

/** Reads a CSV file from the ZIP. Returns the row count, or -1 if the file isn't in the ZIP. */
async function readCsv(zip: string, name: string, onRow: (f: string[], col: Record<string, number>) => void): Promise<number> {
  const stream = await openEntry(zip, name);
  if (!stream) return -1;
  const rl = readline.createInterface({ input: stream, crlfDelay: Infinity });
  let col: Record<string, number> | null = null;
  let n = 0;
  for await (const raw of rl) {
    if (!raw) continue;
    if (!col) {
      col = {};
      parseCsvLine(raw.replace(/^﻿/, '')).forEach((h, i) => { col![h.trim()] = i; });
      continue;
    }
    onRow(parseCsvLine(raw), col);
    n++;
  }
  return n;
}

// ---------- Download ----------

interface FeedMeta { lastModified: string; size: number }

/** Downloads the GTFS file if the server copy is newer than the local one. */
export async function downloadGtfs(): Promise<{ zipPath: string; lastModified: string }> {
  await fsp.mkdir(config.workDir, { recursive: true });
  const zipPath = path.join(config.workDir, 'gtfs.zip');
  const metaPath = path.join(config.workDir, 'gtfs-meta.json');
  let meta: FeedMeta | null = null;
  try { meta = JSON.parse(await fsp.readFile(metaPath, 'utf8')); } catch { /* no previous file */ }

  const head = await fetch(config.gtfsUrl, { method: 'HEAD', signal: AbortSignal.timeout(60_000) });
  if (!head.ok) throw new Error(`HEAD ${config.gtfsUrl} returned HTTP ${head.status}`);
  const lastModified = head.headers.get('last-modified') ?? '';
  log(`HEAD → ${head.status}, Last-Modified: ${lastModified}, size: ${head.headers.get('content-length')}`);

  if (fs.existsSync(zipPath) && meta?.lastModified && meta.lastModified === lastModified) {
    log('Local file is up to date, skipping download');
    return { zipPath, lastModified };
  }

  log('Downloading GTFS file…');
  const res = await fetch(config.gtfsUrl, { signal: AbortSignal.timeout(20 * 60_000) });
  if (!res.ok || !res.body) throw new Error(`GTFS download failed: HTTP ${res.status}`);
  const tmp = zipPath + '.part';
  await pipeline(Readable.fromWeb(res.body as never), fs.createWriteStream(tmp));
  await fsp.rename(tmp, zipPath);
  const size = (await fsp.stat(zipPath)).size;
  await fsp.writeFile(metaPath, JSON.stringify({ lastModified, size } satisfies FeedMeta));
  log(`Download finished: ${(size / 1e6).toFixed(1)}MB`);
  return { zipPath, lastModified };
}

// ---------- Parsing ----------

function cityFromDesc(desc: string): string {
  const m = /עיר:\s*(.*?)\s*(?:רציף:|קומה:|$)/.exec(desc);
  return m ? m[1].trim() : '';
}
function platformFromDesc(desc: string): string {
  const m = /רציף:\s*(\S*)/.exec(desc);
  return m ? m[1].trim() : '';
}

export async function buildIndex(zip: string, lastModified: string): Promise<GtfsIndex> {
  const t0 = Date.now();

  const agencies: Record<string, string> = {};
  await readCsv(zip, 'agency.txt', (f, c) => { agencies[f[c.agency_id]] = f[c.agency_name]; });

  const routes: Record<string, RouteInfo> = {};
  const types = new Set(config.routeTypes);
  const agencyIds = new Set(config.agencyIds);
  await readCsv(zip, 'routes.txt', (f, c) => {
    if (!types.has(f[c.route_type]) || !agencyIds.has(f[c.agency_id])) return;
    routes[f[c.route_id]] = {
      id: f[c.route_id], agencyName: agencies[f[c.agency_id]] ?? '',
      shortName: f[c.route_short_name] ?? '', longName: f[c.route_long_name] ?? '',
    };
  });
  log(`Light-rail routes: ${Object.values(routes).map((r) => `${r.shortName}/${r.id} (${r.agencyName})`).join(', ') || 'none'}`);
  if (!Object.keys(routes).length) throw new Error('No Red Line routes found in the GTFS file');

  const trips: Record<string, TripInfo> = {};
  await readCsv(zip, 'trips.txt', (f, c) => {
    if (!routes[f[c.route_id]]) return;
    trips[f[c.trip_id]] = { id: f[c.trip_id], routeId: f[c.route_id], serviceId: f[c.service_id], headsign: f[c.trip_headsign] ?? '', stops: [] };
  });

  const usedStops = new Set<string>();
  const scanned = await readCsv(zip, 'stop_times.txt', (f, c) => {
    const trip = trips[f[c.trip_id]];
    if (!trip) return;
    usedStops.add(f[c.stop_id]);
    const dep = gtfsTimeToSec(f[c.departure_time]);
    trip.stops.push({ stopId: f[c.stop_id], seq: Number(f[c.stop_sequence]), dep: Number.isNaN(dep) ? gtfsTimeToSec(f[c.arrival_time]) : dep });
  });
  for (const t of Object.values(trips)) t.stops.sort((a, b) => a.seq - b.seq);
  log(`Scanned ${scanned.toLocaleString()} stop_times rows; ${Object.keys(trips).length} Red Line trips`);

  const stops: Record<string, StopInfo> = {};
  await readCsv(zip, 'stops.txt', (f, c) => {
    const id = f[c.stop_id];
    if (!usedStops.has(id)) return;
    const desc = f[c.stop_desc] ?? '';
    stops[id] = { id, code: f[c.stop_code] ?? '', name: (f[c.stop_name] ?? '').trim(), city: cityFromDesc(desc), platform: platformFromDesc(desc) };
  });

  const usedServices = new Set(Object.values(trips).map((t) => t.serviceId));
  const calendar: Record<string, ServiceCalendar> = {};
  let from = '99999999';
  let to = '00000000';
  await readCsv(zip, 'calendar.txt', (f, c) => {
    const id = f[c.service_id];
    if (!usedServices.has(id)) return;
    const days = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'].map((d) => f[c[d]] === '1');
    calendar[id] = { days, start: f[c.start_date], end: f[c.end_date], added: [], removed: [] };
    if (f[c.start_date] < from) from = f[c.start_date];
    if (f[c.end_date] > to) to = f[c.end_date];
  });
  // The MOT file currently has no calendar_dates.txt, but it's supported anyway
  await readCsv(zip, 'calendar_dates.txt', (f, c) => {
    const id = f[c.service_id];
    if (!usedServices.has(id)) return;
    calendar[id] ??= { days: Array(7).fill(false), start: '', end: '', added: [], removed: [] };
    (f[c.exception_type] === '1' ? calendar[id].added : calendar[id].removed).push(f[c.date]);
  });

  log(`Index built in ${((Date.now() - t0) / 1000).toFixed(1)}s; calendar coverage ${from}–${to}`);
  return { lastModified, routes, stops, trips, calendar, coverage: { from, to } };
}

export function serviceActive(index: GtfsIndex, serviceId: string, date: string, weekday: number): boolean {
  const cal = index.calendar[serviceId];
  if (!cal) return false;
  if (cal.removed.includes(date)) return false;
  if (cal.added.includes(date)) return true;
  if (!cal.start || date < cal.start || date > cal.end) return false;
  return cal.days[weekday];
}
