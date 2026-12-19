# 采样真实窗口的 CPU 提交时间。每次独立生成 4 个本地来源，不改示例或既有结果。
param(
    [string]$Executable = "$PSScriptRoot/../target/release/rune-canvas.exe",
    [ValidateRange(240, 5000)] [int]$Frames = 600
)
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
if (-not (Test-Path -LiteralPath $Executable -PathType Leaf)) {
    throw '请先执行 cargo build --release --locked --features rune/tooling'
}
$work = Join-Path $root ("target/trace-" + [guid]::NewGuid().ToString("N"))
$null = New-Item -ItemType Directory -Path $work
$nodes = foreach ($i in 0..3) {
    $file = "clip-$i.mp4"
    [IO.File]::Copy((Join-Path $root "examples/media/lake.mp4"), (Join-Path $work $file))
    [ordered]@{
        id = "clip-$i"
        type = "file"
        file = $file
        x = 512 * ($i % 2)
        y = 294 * [int][Math]::Floor($i / 2)
        width = 480
        height = 270
    }
}
$canvas = Join-Path $work 'four.canvas'
$trace = Join-Path $work 'four.jsonl'
@{ nodes = $nodes } | ConvertTo-Json -Depth 4 | Set-Content -Encoding utf8 -LiteralPath $canvas
& $Executable $canvas --native --trace $trace --frames $Frames --window-script (Join-Path $root 'examples/motion.json') | Out-Host
if ($LASTEXITCODE -ne 0) { throw "Rune 返回了错误码 $LASTEXITCODE" }

$log = @(Get-Content -LiteralPath $trace | ForEach-Object { ConvertFrom-Json -InputObject $_ })
$header = $log[0]
$samples = @($log | Where-Object { $null -ne $_.t })
if ($samples.Count -ne $Frames -or $header.timestamp -ne 'cpu-submit') {
    throw '原生 CPU 提交记录不完整'
}
$times = @(for ($i = 1; $i -lt $samples.Count; $i++) { $samples[$i].t - $samples[$i - 1].t }) | Sort-Object
$cpu = $samples | ForEach-Object { $_.quality.cpu_ms } | Sort-Object
$duration = $samples[-1].t - $samples[0].t
[pscustomobject]@{
    Window = "$($header.width) x $($header.height) @ $($header.scale)"
    DisplayHz = $header.hz
    Submissions = $samples.Count
    AverageHz = [Math]::Round(1000 * ($samples.Count - 1) / $duration, 2)
    CpuP95Ms = [Math]::Round($cpu[[Math]::Ceiling($cpu.Count * 0.95) - 1], 3)
    IntervalP95Ms = [Math]::Round($times[[Math]::Ceiling($times.Count * 0.95) - 1], 3)
    MaxIntervalMs = [Math]::Round($times[-1], 3)
    Over25Ms = @($times | Where-Object { $_ -gt 25.0 }).Count
    Trace = $trace
}
