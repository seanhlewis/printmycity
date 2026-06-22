# Dev server (Next.js). The app is 100% client-side — there is no backend.
# Note: `next dev` may not honor HTTP range requests for the big NYC .fgb, so
# the NYC instant-cache can be slow in dev. For the full experience run:
#     npm run preview      (build + range-capable static server on :8080)
$ErrorActionPreference = "Stop"
Set-Location $PSScriptRoot
npm run dev
