# Builds mutool.exe from the pinned MuPDF source tarball into src/bin/win32-x64/mutool.exe.
# Windows equivalent of build-mutool.sh — used by CI (and locally on Windows).
#
# Requires: Visual Studio with MSBuild on PATH (CI uses microsoft/setup-msbuild).
# Usage: powershell -ExecutionPolicy Bypass -File build/build-mutool.ps1
$ErrorActionPreference = 'Stop'

$HERE = Split-Path -Parent $MyInvocation.MyCommand.Path
$ROOT = Split-Path -Parent $HERE

# Read the pin from checksums.json (single source of truth).
$checksums = Get-Content (Join-Path $HERE 'checksums.json') -Raw | ConvertFrom-Json
$MUPDF_URL = $checksums.mupdf.sourceUrl
$MUPDF_SHA256 = $checksums.mupdf.sha256.ToLower()

$OUT_DIR = Join-Path $ROOT 'src\bin\win32-x64'
New-Item -ItemType Directory -Force -Path $OUT_DIR | Out-Null

$WORK = New-Item -ItemType Directory -Force -Path (Join-Path $env:TEMP ("tikz-mupdf-" + [guid]::NewGuid().ToString('N')))
try {
    $archive = Join-Path $WORK 'mupdf.tar.gz'
    Write-Host "[fetch] $MUPDF_URL"
    Invoke-WebRequest -Uri $MUPDF_URL -OutFile $archive

    Write-Host "[verify] sha256"
    $actual = (Get-FileHash -Algorithm SHA256 $archive).Hash.ToLower()
    if ($actual -ne $MUPDF_SHA256) {
        throw "SHA-256 mismatch:`n  expected $MUPDF_SHA256`n  actual   $actual"
    }

    Write-Host "[unpack]"
    tar -xzf $archive -C $WORK
    $srcDir = Get-ChildItem -Path $WORK -Directory -Filter 'mupdf-*' | Select-Object -First 1
    if (-not $srcDir) { throw "unpacked MuPDF directory not found in $WORK" }

    $sln = Join-Path $srcDir.FullName 'platform\win32\mupdf.sln'
    if (-not (Test-Path $sln)) { throw "solution not found: $sln" }

    Write-Host "[build] msbuild mutool (this takes several minutes)"
    msbuild $sln /m /p:Configuration=Release /p:Platform=x64 /t:mutool
    if ($LASTEXITCODE -ne 0) {
        Write-Host "[build] retry: building full solution"
        msbuild $sln /m /p:Configuration=Release /p:Platform=x64
        if ($LASTEXITCODE -ne 0) { throw "msbuild failed with exit code $LASTEXITCODE" }
    }

    $exe = Get-ChildItem -Path $srcDir.FullName -Recurse -Filter 'mutool.exe' |
        Where-Object { $_.FullName -match 'Release' } | Select-Object -First 1
    if (-not $exe) {
        $exe = Get-ChildItem -Path $srcDir.FullName -Recurse -Filter 'mutool.exe' | Select-Object -First 1
    }
    if (-not $exe) { throw "mutool.exe not found after build" }

    Copy-Item $exe.FullName (Join-Path $OUT_DIR 'mutool.exe') -Force
    Write-Host "[done] $OUT_DIR\mutool.exe"
    & (Join-Path $OUT_DIR 'mutool.exe') -v | Select-Object -First 1
}
finally {
    Remove-Item -Recurse -Force $WORK -ErrorAction SilentlyContinue
}
