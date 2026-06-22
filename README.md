# SearchableCity — Map → 3D Print

Turn any part of a city into a **3D-printable model**, entirely in your browser.
Draw an area on a map, pull its buildings from OpenStreetMap, watch a 3D city
synthesize in real time, then slice it into tiles sized for your 3D printer —
all client-side, **no backend, no server, no sign-in**.

```
 ① Select area            ② Review model              ③ Size & tile
 ┌───────────────┐        ┌────────────────┐          ┌────────────────────┐
 │  Mapbox map   │        │  3D city model │          │  model on printer  │
 │  □ rectangle  │  ───►  │  • 6 quality    │  ───►    │  bed grid (3D)     │
 │  ◇ freeform   │        │    tiers        │          │  • pick printer    │
 │  ▣ borough    │        │  • orbit/zoom   │          │  • set size + base │
 └───────────────┘        │  approve / back │          │  → STL tiles (.zip)│
                          └────────────────┘          └────────────────────┘
```

---

## Highlights

- **Three-step wizard:** pick an area → review the 3D model → size & tile for printing.
- **Flexible selection:** drag a **rectangle**, draw a **freeform** shape, or one-click a whole **NYC borough**.
- **Live data:** buildings come from **OpenStreetMap** (Overpass) anywhere on Earth; New York City is pre-cached for instant results.
- **6 quality tiers**, from chunky *Massing* blocks to *Max (HD)* with real OSM `building:part` skyscraper detail; plus an **Advanced** panel (clustering, courtyards, flatten roofs, water carve, vertical exaggeration…). Buildings are **colored by height**.
- **Printer-aware tiling:** choose a printer (build volumes for Bambu, Prusa, Creality, Anycubic, Elegoo, Voron, Qidi…), set the finished size and a **base thickness**, and get watertight **STL tiles** in a zip, with a live 3D preview of the model on the printer bed.
- **100% static:** deploys to GitHub Pages or Cloudflare Pages with no runtime and no external storage.

---

## How it works

Everything below runs in the browser (heavy geometry in a **Web Worker** so the UI never freezes):

```
selection (GeoJSON)
   │  inside NYC?  → spatial-grid GeoJSON chunks (public/nyc/buildings/, fetch only overlapping cells)
   │  elsewhere?   → Overpass API (browser fetch)
   ▼
Web Worker:  project (proj4 UTM) → height from OSM tags (roof/levels + antenna filter)
             → cluster / courtyard-close / per-building (turf) → extrude (three.js)
             → height-colored THREE.BufferGeometry
   ▼
Review (react-three-fiber)  →  approve  →  Tiling:
   scale metres→mm for your size → clip each footprint per printer-bed cell
   (Sutherland–Hodgman) → re-extrude closed tiles → STL + JSZip
```

The synthesis and tiling are a faithful TypeScript port of the original Python
pipeline (`osmnx` + `trimesh`); the Python now lives in `backend/` only as an
**offline tool** to pre-generate the NYC data — it never runs at request time.

---

## Tech stack

| Area | Libraries |
|---|---|
| Framework | Next.js 14 (App Router, **static export**), React 18, TypeScript |
| Styling | Tailwind CSS, lucide-react icons |
| Map / drawing | Mapbox GL JS, mapbox-gl-draw (custom rectangle + freehand modes) |
| 3D | three.js, @react-three/fiber, @react-three/drei (WebGL) |
| Geometry | @turf/turf, proj4 |
| Export | three STLExporter, JSZip |
| Offline data tools | Python: osmnx, trimesh, geopandas, shapely (in `backend/`) |

---

## Project structure

```
realtime_site/
├─ app/                  Next.js app (page.tsx = wizard orchestrator)
├─ components/           MapSelector, ReviewStep, TilingStep, ModelViewer, BedViewer, …
├─ lib/
│  ├─ client.ts          orchestrator: cache-vs-OSM, runs the worker
│  ├─ worker.ts          Web Worker (off-thread synthesis)
│  ├─ synth.ts           OSM → THREE geometry (the pipeline port)
│  ├─ tiling.ts          per-bed clipping → STL tiles + zip
│  ├─ osm.ts             browser Overpass fetch
│  ├─ nyc.ts             NYC chunk loader (manifest + spatial grid)
│  ├─ geo.ts             UTM projection
│  └─ printers.ts        printer build-volume presets
├─ public/nyc/           static NYC data (generated — see below)
├─ backend/              OFFLINE data-prep tools (not a server)
│  ├─ precache_nyc.py    fetch all 5 boroughs from OSM
│  └─ build_static_data.py  emit chunked GeoJSON + manifest
└─ serve_static.py       local static server with range support
```

---

## Getting started

Requires Node 18+ (and Python 3.10+ only if you want to regenerate NYC data).

```bash
npm install
npm run dev        # http://localhost:3000
```

In dev, drawing anywhere works immediately via Overpass. Then:

- **Select** an area (rectangle / freeform / borough). Picking a tool disables map panning so your drag draws the shape.
- **Generate 3D model** → review it; switch quality tiers or open **Advanced settings** (each change re-synthesizes live).
- **Approve** → choose printer, finished size, margin, and base thickness; **Generate tiles** → download the `.zip`.

### Build & preview the static site
```bash
npm run preview    # builds to ./out, then serves it with range support on :8080
```
> `next dev` and Python's `http.server` don't serve HTTP range requests; this
> app's chunked NYC data doesn't need range, but `serve_static.py` (used by
> `npm run serve`) supports it anyway.

---

## NYC instant cache (optional, pre-generated)

NYC is pre-fetched so in-city selections never call OSM. Buildings are stored as
a **spatial grid of small GeoJSON chunks** (`public/nyc/buildings/<col>_<row>.json`,
~0.02° cells) plus a `manifest.json`; the browser fetches only the cells your
selection overlaps. Largest chunk ≈ **3.6 MB** (under every static-host limit),
gzipped ~9× by the CDN.

These files are **generated, not committed**. To (re)build them:
```bash
cd backend
pip install -r requirements.txt
python precache_nyc.py          # fetch 5 boroughs from OSM (slow, once)
python build_static_data.py     # write public/nyc/ chunks + manifest + water + boundaries
# optional: python precache_nyc.py --skip-fetch --meshes   # precompute whole-borough GLBs
```
Outside NYC needs none of this — it always uses Overpass.

---

## Deployment

This deploys to **https://printmycity.github.io/** (GitHub Pages, served at the
root domain — no `basePath` needed).

**One-time:** create an **empty public** repo named exactly **`printmycity.github.io`**
under the **`printmycity`** org, and sign in to git (`gh auth login`).

**Each deploy:**
```powershell
./deploy.ps1            # regenerate NYC data + build + push  (first time)
./deploy.ps1 -SkipData  # data already built → just build + push
```
The script builds `./out` (with `.nojekyll`) and force-pushes it to the repo's
`main` branch. GitHub Pages serves the root of `main` automatically for a
`<org>.github.io` repo; site is live in ~1 minute.

Mapbox: if your token is URL-restricted, add `printmycity.github.io` to its
allowed URLs in the Mapbox dashboard.

### Other hosts
- **Cloudflare Pages** — upload `./out` as-is (per-file limit 25 MB; largest chunk 3.6 MB).
- **GitHub project page** (`user.github.io/repo`) — set `basePath`/`assetPrefix` in `next.config.js` and `NEXT_PUBLIC_DATA_BASE` to the `/repo` subpath.

No HTTP range support is required anywhere. To host the chunks on a different
origin, set `NEXT_PUBLIC_DATA_BASE` (`lib/nyc.ts` honors it).

---

## Configuration

| Env var | Purpose |
|---|---|
| `NEXT_PUBLIC_MAPBOX_TOKEN` | Mapbox token for the map (in `.env.local`). If you URL-restrict it, allow your deploy domain. |
| `NEXT_PUBLIC_DATA_BASE` | Override the `/nyc` static-data base (e.g. a subpath or other origin). |

- **Printers:** add/edit build volumes in `lib/printers.ts`.
- **Quality tiers:** defined in `components/ReviewStep.tsx` (`QUALITY`).
- **Grid cell size:** `CELL` in `backend/build_static_data.py` (smaller = better locality, more files).

---

## Quality tiers

| Tier | What you get |
|---|---|
| Massing | big flat blocks, fastest |
| Draft | chunky blocks, peak roofs |
| Standard | grouped solid blocks (balanced) |
| High | every building separate |
| Ultra | per-building, no simplification, courtyards |
| Max (HD) | + OSM `building:part` stepped/setback skyscraper massing |

Heights are true-to-life by default (vertical exaggeration = 1.0; adjustable in Advanced).

---

## Limitations / notes

- A **whole-borough custom selection** fetches many chunks and is heavy to synthesize in-browser; use the precomputed borough meshes, or keep custom selections to neighborhood scale. The app warns on very large areas.
- Model fidelity depends on OSM tags (missing heights default to 12 m).
- Overpass is rate-limited and called per visitor; fine for personal/low-traffic use.
- WebGL is used for rendering (WebGPU isn't needed at these triangle counts).

---

## Credits

Building data © **OpenStreetMap** contributors (ODbL). Maps © **Mapbox**.
Built over the SearchableCity TANGIBLE printing pipeline.
