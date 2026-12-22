# 只读核对发布 ZIP、清单、展开目录及可选的插件安装目录。
param([string]$InstalledPlugin)
$ErrorActionPreference = "Stop"
Add-Type -AssemblyName System.IO.Compression.FileSystem
$root = Split-Path -Parent $PSScriptRoot
$dist = Join-Path $root 'dist'
$targets = @{
    "Rune-Canvas-Windows-x64.zip" = @("windows", "Rune-Canvas")
    "Rune-Canvas-Obsidian.zip" = @("obsidian", "rune-canvas")
    "Rune-Canvas-Morz.zip" = @("morz", "rune-canvas")
    "Rune-Canvas-Web.zip" = @("web", "")
}
$hashes = @{}
foreach ($row in Get-Content -LiteralPath "$dist/SHA256SUMS.txt") {
    if ($row -notmatch '^([a-f0-9]{64})  ([^/\\]+\.zip)$') { throw "校验清单格式无效" }
    if ($hashes.ContainsKey($Matches[2])) { throw "校验清单有重复条目" }
    $hashes.Add($Matches[2], $Matches[1])
}
if ($hashes.Count -ne $targets.Count) { throw "包数量不符" }
foreach ($key in $targets.Keys) {
    $file = Join-Path $dist $key
    if ((Get-FileHash -LiteralPath $file).Hash -ne $hashes[$key]) { throw "$key 校验值不一致" }
    $parent = Join-Path $dist $targets[$key][0]
    $folder = Join-Path $parent $targets[$key][1]
    $pending = @{}
    foreach ($source in Get-ChildItem -LiteralPath $folder -File -Recurse) {
        $rel = $source.FullName.Substring($parent.Length + 1).Replace('\','/')
        $pending.Add($rel, (Get-FileHash -LiteralPath $source.FullName).Hash)
    }
    $zip = [IO.Compression.ZipFile]::OpenRead($file)
    $sha = [Security.Cryptography.SHA256]::Create()
    try {
        foreach ($entry in $zip.Entries) {
            $name = $entry.FullName.Replace('\','/')
            if (!$pending.ContainsKey($name)) { throw "意外的包内路径 $name" }
            $stream = $entry.Open()
            try { $digest = [BitConverter]::ToString($sha.ComputeHash($stream)).Replace('-', '') }
            finally { $stream.Dispose() }
            if ($digest -ne $pending[$name]) { throw "$name 与展开目录不同" }
            if ($InstalledPlugin -and $targets[$key][0] -eq "obsidian") {
                $installed = Join-Path $InstalledPlugin $entry.Name
                if ((Get-FileHash -LiteralPath $installed).Hash -ne $digest) { throw "已安装的 $name 版本不同" }
            }
            $pending.Remove($name)
        }
        if ($pending.Count -ne 0) { throw "包内缺文件 $($pending.Keys)" }
        Write-Output "$key 校验通过，共 $($zip.Entries.Count) 个文件"
    } finally {
        $zip.Dispose()
        $sha.Dispose()
    }
}
