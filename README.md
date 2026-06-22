# printmycity

Turn a map selection into a 3D-printable city model in the browser.

This is a static Next.js app: the UI, OpenStreetMap fetching, geometry synthesis,
3D review, printer-bed tiling, and STL ZIP export all run client-side.

## Features

- Rectangle, freeform, and NYC borough selection on a Mapbox map.
- Browser-side OSM building fetches outside NYC.
- Prebaked compact NYC borough massing files for fast whole-borough previews.
- Six quality presets plus advanced synthesis controls.
- Printer-aware model sizing and tiling with STL ZIP export.
- Static export suitable for GitHub Pages, Cloudflare Pages, or any static host.

## Setup

Requires Node 18+.

```bash
npm install
cp .env.example .env.local
npm run dev
```

Set `NEXT_PUBLIC_MAPBOX_TOKEN` in `.env.local` before starting the dev server.

## Build

```bash
npm run build
```

The static site is emitted to `out/`, which is intentionally ignored by Git.

## Repository Contents

```text
app/                  Next.js app shell
components/           Map, review, and tiling UI
lib/                  client-side data loading, synthesis, tiling, and export code
backend/              optional offline data-prep scripts
public/nyc/boundaries small borough boundary GeoJSON files
public/nyc/massing    compact prebaked borough massing files
```

Generated outputs, dependencies, caches, full NYC building chunks, and local env
files are intentionally not committed.

## Optional NYC Data Regeneration

The checked-in app includes only small NYC boundary and massing data. Larger
generated datasets such as `public/nyc/buildings/`, `public/nyc/water.json`, and
backend caches are ignored.

To regenerate NYC data locally:

```bash
cd backend
pip install -r requirements.txt
python precache_nyc.py
python build_static_data.py
python build_massing.py
```

Commit only the small generated assets that should ship with the source repo.

## Environment

| Variable | Purpose |
| --- | --- |
| `NEXT_PUBLIC_MAPBOX_TOKEN` | Mapbox token used by the selector map. |
| `NEXT_PUBLIC_DATA_BASE` | Optional override for the `/nyc` static-data base path. |

## Credits

Building data © OpenStreetMap contributors (ODbL). Maps © Mapbox.
