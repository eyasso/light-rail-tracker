# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project

A mobile-first, Hebrew/RTL departure board for the Tel Aviv Red Line light rail. A build script turns the official Ministry of Transport GTFS feed into a small JSON file. A static page in `site/` reads that file and is hosted on GitHub Pages. The README is in Hebrew and is the user-facing documentation.

## Commands

Requires Node.js >= 22.18. The `.ts` scripts run directly with `node` through Node's built-in type stripping. There is no tsc, bundler, linter or test suite.

```bash
npm install
npm run build-data   # downloads the ~175MB GTFS zip into data/, writes site/data/departures.json
npm run serve        # static server for site/ on http://localhost:8787 (PORT env overrides); also prints the LAN URL for phone testing
```

- `GTFS_URL=... npm run build-data` points the build at a different GTFS zip.
- To test the page at a specific time, append `?at=08:15` to the page URL. Tapping the status line opens a diagnostics panel.
- `data/` and `site/data/` are gitignored. Run `build-data` before `serve`, or the page shows "no data".

## Architecture

**Pipeline:** `.github/workflows/update.yml` → `npm run build-data` → `site/data/departures.json` → GitHub Pages deploys `site/` → `site/app.js` fetches the JSON.

**Build side (`scripts/`, TypeScript, ESM; imports must use the `.ts` extension):**
- `config.ts` holds no times. It defines *how to find* things in the GTFS: the agency (22 = Tavel), route_type 0, and the **corridors**. Each corridor is a line short name, origin station names (exact match to `stops.txt`), and `directionCities`. A trip counts for a corridor only if, after the origin stop, it passes a stop whose city (parsed from `stop_desc` "עיר: …") is in that list. `destLabels` shortens destination names. To add or change a column on the board, edit a corridor here.
- `gtfs.ts` downloads the zip, but reuses the copy in `data/` when its saved Last-Modified matches the server's (delete `data/` to force a fresh download). It streams the needed files out of it with `yauzl` into an in-memory index (routes, stops, trips with stop times, calendar). It does not extract the whole archive.
- `build-data.ts` expands the candidate trips over the dates from yesterday through `daysAhead`, clipped to the feed's coverage. It checks whether each service runs on each date and writes departures as **epoch seconds**, so the browser does no time-zone math. It **throws, and writes nothing, if any corridor ends up empty**. This is deliberate: a failed run keeps the last good deploy live.
- `time.ts` holds the Asia/Jerusalem helpers. GTFS times are seconds from "noon minus 12h" of the service day and can exceed 24:00. `serviceTimeToEpoch` implements this so that DST-transition days come out right.

**Site side (`site/`, plain JS/HTML/CSS, no build step):** `app.js` renders one column per corridor. The list holds every departure from the past 4 hours (`WINDOW_PAST_MS`), or further back if needed to include at least 2 past trains. `scrollToNext` then scrolls so the view opens with the 2 most recent departed trains at the top and the highlighted next train right below them; older past trains are above, reachable by scrolling up. This is the intended behavior: don't trim the list to 2 past rows. It caches the last good JSON in `localStorage`, but uses that copy only when the first load fails and nothing is on screen yet; a later failed refresh keeps the data already shown and displays an error. It reloads the data every 5 minutes (`REFETCH_MS`), every time the app returns to the foreground, and when the refresh button is pressed. After the user scrolls by hand, it does not auto-scroll for 20 seconds. The scroll position is computed after paint via `requestAnimationFrame` and `getBoundingClientRect`, and is clamped to the list bounds. `manifest.webmanifest` and the icons make it installable as a PWA.

**Data integrity rules (from the README; keep them):** every time shown must come from the GTFS file. Never hard-code times, never estimate or fill gaps by frequency, and always state that the times are scheduled, not real-time. If there is no data, show that explicitly.

**CI schedule:** GitHub cron is UTC only, so each Israel-time run (07:00, 12:00, 16:30) has both a winter cron and a summer cron. A "gate" step compares the current `Asia/Jerusalem` offset and lets only the matching cron continue. If you change a cron line, update the matching `case` patterns in the gate step too. The build job has read-only permissions; only the deploy job gets `pages: write`.

`siri-test.sh` is a future probe for real-time data from the MOT SIRI-SM service (`SIRI_KEY=... ./siri-test.sh`). It needs MOT credentials and a server with a whitelisted IP. The app does not use it.
