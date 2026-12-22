# 只打包列出的产物，不将源码缓存、个人设置或本机路径加入成品。
param([string]$Executable = "$PSScriptRoot/../target/release/rune-canvas.exe", [switch]$Repack)
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$dist = Join-Path $root 'dist'
$windows = Join-Path $dist 'windows/Rune-Canvas'
if (-not (Test-Path -LiteralPath $Executable -PathType Leaf)) { throw '请先编译 Windows 发布版' }
$staging = Join-Path $root ("target/packages-" + [guid]::NewGuid().ToString("N"))
$null = New-Item -ItemType Directory -Path $staging
$archives = @('Rune-Canvas-Windows-x64', 'Rune-Canvas-Obsidian', 'Rune-Canvas-Morz', 'Rune-Canvas-Web')
foreach ($name in $archives) {
    $previous = Join-Path $dist "$name.zip"
    if ((Test-Path -LiteralPath $previous) -and -not $Repack) {
        throw "目标已存在，显式使用 -Repack 备份并重新发布 $name"
    }
}
$null = New-Item -ItemType Directory -Force -Path "$windows/examples/media"
Copy-Item -LiteralPath $Executable -Destination "$windows/rune-canvas.exe"
foreach ($asset in 'Studio.canvas','Interchange.excalidraw.md','Embeds.canvas','Embeds.excalidraw.md','Navigator.canvas','Arrange.canvas','分镜手记.md','media/lake.mp4','media/summit.png','media/pages.pdf') {
    if (Test-Path -LiteralPath "$windows/examples/$asset" -PathType Leaf) {
        $last = Join-Path $staging "examples/$asset"
        $null = New-Item -ItemType Directory -Force -Path (Split-Path -Parent $last)
        Copy-Item -LiteralPath "$windows/examples/$asset" -Destination $last
    }
    Copy-Item -LiteralPath "$root/examples/$asset" -Destination "$windows/examples/$asset"
}
Copy-Item -LiteralPath "$root/docs/THIRD-PARTY.txt" -Destination "$windows/THIRD-PARTY.txt"
Copy-Item -LiteralPath "$root/docs/THIRD-PARTY.txt" -Destination "$dist/web/THIRD-PARTY.txt"
Copy-Item -LiteralPath "$root/docs/THIRD-PARTY.txt" -Destination "$dist/obsidian/rune-canvas/THIRD-PARTY.txt"
Copy-Item -LiteralPath "$root/docs/THIRD-PARTY.txt" -Destination "$dist/morz/rune-canvas/THIRD-PARTY.txt"
Copy-Item -LiteralPath "$root/docs/windows.md" -Destination "$windows/使用说明.md"

Add-Type -AssemblyName System.IO.Compression.FileSystem
function Publish-CanvasArchive {
    param([string]$Folder, [string]$Name, [bool]$KeepRoot)
    $out = Join-Path $staging "$Name.zip"
    [IO.Compression.ZipFile]::CreateFromDirectory((Join-Path $dist $Folder), $out, [IO.Compression.CompressionLevel]::Optimal, $KeepRoot)
    $zip = [IO.Compression.ZipFile]::OpenRead($out)
    try { $zip.Entries | Select-Object FullName,Length } finally { $zip.Dispose() }
}
Publish-CanvasArchive 'windows/Rune-Canvas' 'Rune-Canvas-Windows-x64' $true
Publish-CanvasArchive 'obsidian/rune-canvas' 'Rune-Canvas-Obsidian' $true
Publish-CanvasArchive 'morz/rune-canvas' 'Rune-Canvas-Morz' $true
Publish-CanvasArchive 'web' 'Rune-Canvas-Web' $false
# 先构建全部成品再发布。替换成功时，旧版留在同一磁盘的本次暂存目录。
foreach ($name in $archives) {
    $file = Join-Path $dist "$name.zip"
    $next = Join-Path $staging "$name.zip"
    if ($Repack -and (Test-Path -LiteralPath $file)) {
        [IO.File]::Replace($next, $file, (Join-Path $staging "$name.previous.zip"))
    } else {
        [IO.File]::Copy($next, $file, $false)
    }
}
$archives | ForEach-Object { Get-FileHash -Algorithm SHA256 -LiteralPath (Join-Path $dist "$_.zip") } |
    ForEach-Object { $_.Hash.ToLowerInvariant() + '  ' + (Split-Path -Leaf $_.Path) } |
    Set-Content -LiteralPath "$dist/SHA256SUMS.txt" -Encoding ascii
Write-Output "暂存与上版备份目录 $staging"
