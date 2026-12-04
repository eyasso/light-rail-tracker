/**
 * Data build settings.
 *
 * This file holds no departure times. It only defines how to find the stations,
 * lines, and directions inside the official MOT GTFS file. All times come from the file.
 *
 * Verified in the official file (December 2026):
 *   - Red Line operator: "תבל" (agency_id 22), route_type = 0, lines 1/2/3 (R1/R2/R3)
 *   - Station names: "קרית אריה" (code 36307), "אצטדיון בלומפילד" (code 20451)
 *   - Each station's stop_desc contains "עיר: ...", used to determine direction.
 */
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');

export interface CorridorConfig {
  id: string;
  /** Column title in the UI */
  title: string;
  /** route_short_name in the GTFS ("3" = R3) */
  line: string;
  /** Origin station name (exact match to stops.txt) */
  originNames: string[];
  /** The trip counts only if, after the origin, it passes a station in one of these cities */
  directionCities: string[];
  /** Short display names for the destination (final station name in the file → display text) */
  destLabels?: Record<string, string>;
}

export const config = {
  timeZone: 'Asia/Jerusalem',
  gtfsUrl: process.env.GTFS_URL ?? 'https://gtfs.mot.gov.il/gtfsfiles/israel-public-transportation.zip',
  /** Working folder for the downloaded zip (not published) */
  workDir: path.join(root, 'data'),
  /** The JSON file the page reads */
  outFile: path.join(root, 'site', 'data', 'departures.json'),
  /** Operator: 22 = תבל (Red Line) */
  agencyIds: ['22'],
  /** 0 = Tram (light rail) */
  routeTypes: ['0'],
  /** How many days ahead to put in the file (limited to the GTFS file's coverage range) */
  daysAhead: 7,

  corridors: [
    {
      id: 'kiryat-arye-ta',
      title: 'קריית אריה ← ת״א',
      line: '3',
      originNames: ['קרית אריה'],
      directionCities: ['תל אביב יפו'],
      destLabels: { 'אליפלט': 'אליפלט ת״א' },
    },
    {
      id: 'bloomfield-pt',
      title: 'בלומפילד ← פתח תקווה',
      line: '1',
      originNames: ['אצטדיון בלומפילד'],
      directionCities: ['רמת גן', 'בני ברק', 'פתח תקווה'],
      destLabels: { 'תחנה מרכזית פתח תקווה': 'תחנה מרכזית פ״ת' },
    },
  ] as CorridorConfig[],
};
