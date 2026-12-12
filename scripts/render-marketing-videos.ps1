param(
    [string]$Ffmpeg = ".\marketing\tools\ffmpeg-9.1-full_build\bin\ffmpeg.exe",
    [string]$Edge = "C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe"
)

$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $PSScriptRoot
$outputDir = Join-Path $root "marketing"
$tempDir = Join-Path $outputDir ".render"
$sceneHtml = (Join-Path $outputDir "publicite-scenes.html") -replace "\\","/"

New-Item -ItemType Directory -Force -Path $outputDir, $tempDir | Out-Null

if (-not (Test-Path $Ffmpeg)) { throw "FFmpeg introuvable: $Ffmpeg" }
if (-not (Test-Path $Edge)) { throw "Edge introuvable: $Edge" }

$formats = @(
    @{ Name="tiktok"; Width=1080; Height=1920 },
    @{ Name="youtube"; Width=1920; Height=1080 },
    @{ Name="facebook"; Width=1080; Height=1080 }
)

foreach ($format in $formats) {
    $segments = @()
    for ($scene = 1; $scene -le 3; $scene++) {
        $png = Join-Path $tempDir "$($format.Name)-$scene.png"
        $uri = "file:///$($sceneHtml -replace '\\','/')?format=$($format.Name)&scene=$scene"
        $profile = Join-Path $tempDir "edge-$($format.Name)-$scene"
        & $Edge '--headless','--disable-gpu','--hide-scrollbars',"--force-device-scale-factor=1","--window-size=$($format.Width),$($format.Height)","--user-data-dir=$profile","--screenshot=$png",$uri
        if (-not (Test-Path $png)) { throw "Capture introuvable: $png" }

        $segment = Join-Path $tempDir "$($format.Name)-$scene.mp4"
        $segments += $segment
        & $Ffmpeg '-y','-loop','1','-i',$png,'-t','5','-r','30','-an','-c:v','libx264','-pix_fmt','yuv420p','-movflags','+faststart',$segment
        if ($LASTEXITCODE -ne 0) { throw "Échec du rendu du segment $segment" }
    }

    $listFile = Join-Path $tempDir "$($format.Name)-list.txt"
    $segments | ForEach-Object { "file '$($_ -replace "\\","/")'" } | Set-Content -Encoding ascii $listFile
    $output = Join-Path $outputDir "publicite-$($format.Name)-15s.mp4"
    & $Ffmpeg '-y','-f','concat','-safe','0','-i',$listFile,'-c:v','libx264','-pix_fmt','yuv420p','-r','30','-movflags','+faststart',$output
    if ($LASTEXITCODE -ne 0) { throw "Échec du rendu $output" }
}
