# Build and publish the static site to https://printmycity.github.io/
#
#   ./deploy.ps1            # regenerate NYC data, build, push
#   ./deploy.ps1 -SkipData  # skip the (slow) NYC data rebuild, just build + push
#
# Pushes in batches because GitHub secret-scanning push-protection can't scan one
# huge push in time and rejects it. Prereqs: an empty public repo named
# printmycity.github.io under the printmycity org, and git signed in.
param([switch]$SkipData)

$root = $PSScriptRoot
$repo = "https://github.com/printmycity/printmycity.github.io.git"

# --- build (fail hard here) ---
$ErrorActionPreference = "Stop"
Set-Location $root
if (-not $SkipData) {
  Write-Host "Regenerating NYC static data..." -ForegroundColor Cyan
  python backend/build_static_data.py
}
Write-Host "Building static site (./out)..." -ForegroundColor Cyan
npm run build
if (-not (Test-Path "$root\out\index.html")) { throw "Build did not produce out/index.html" }
"" | Out-File -FilePath "$root\out\.nojekyll" -Encoding ascii -NoNewline
$big = Get-ChildItem "$root\out" -Recurse -File | Where-Object { $_.Length -gt 99MB }
if ($big) { $big | ForEach-Object { Write-Host "TOO BIG: $($_.FullName)" -ForegroundColor Red }; throw "File over 100 MB" }

# --- publish (git is noisy on stderr; don't let that abort) ---
$ErrorActionPreference = "Continue"
Set-Location "$root\out"
Remove-Item -Recurse -Force ".git" -ErrorAction SilentlyContinue
git init -b main *>$null
git remote add origin $repo *>$null

# Commit 1: app shell + small data (exclude the big building chunks)
git add -A *>$null
git reset -q -- nyc/buildings *>$null
git -c user.name="printmycity" -c user.email="deploy@printmycity.github.io" commit -q -m "App shell + base data" *>$null
Write-Host "Pushing app shell..." -ForegroundColor Cyan
git push -f -u origin main *>$null
if ($LASTEXITCODE -ne 0) { Set-Location $root; throw "App shell push failed (exit $LASTEXITCODE)" }

# Then the building chunks in batches so each push scans in time
$files = Get-ChildItem "nyc/buildings" -File | ForEach-Object { "nyc/buildings/$($_.Name)" }
$batch = 60
for ($i = 0; $i -lt $files.Count; $i += $batch) {
  $end = [Math]::Min($i + $batch - 1, $files.Count - 1)
  git add -- $files[$i..$end] *>$null
  git -c user.name="printmycity" -c user.email="deploy@printmycity.github.io" commit -q -m "data $i" *>$null
  Write-Host ("Pushing data {0}-{1} of {2}..." -f $i, $end, $files.Count) -ForegroundColor Cyan
  git push -q origin main *>$null
  if ($LASTEXITCODE -ne 0) { Set-Location $root; throw "Data push failed at $i (exit $LASTEXITCODE)" }
}

Set-Location $root
Write-Host "Deployed. Live in ~1 min at https://printmycity.github.io/" -ForegroundColor Green
