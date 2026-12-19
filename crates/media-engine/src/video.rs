//! 本地 FFmpeg 兼容通路。显式限制容器与输入协议，不执行 shell，
//! 原始 RGBA8 通过管道交给 Rune。硬件加速可用性由 FFmpeg 驱动探测决定。

use crate::Frame;
use crate::engine::Job;
use std::io::Read;
use std::path::Path;
use std::process::{Child, Command, Stdio};
use std::sync::Arc;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::thread;
use std::time::{Duration, Instant};

const INPUTS: [&str; 4] = [
    "-protocol_whitelist",
    "file",
    "-format_whitelist",
    "mov,mp4,m4a,3gp,3g2,mj2,matroska,webm,avi,mpeg,mpegts",
];
const STALL: Duration = Duration::from_secs(10);

#[derive(Debug)]
pub(super) struct Info {
    width: u32,
    height: u32,
    fps: f64,
    duration: Option<f64>,
}

impl Info {
    fn parse(metadata: &str) -> Result<Self, String> {
        let field = |key: &str| {
            metadata.lines().find_map(|line| {
                let (name, value) = line.split_once('=')?;
                (name == key).then_some(value)
            })
        };
        let dimension = |key| {
            field(key)
                .and_then(|n| n.parse::<u32>().ok())
                .filter(|&n| (1..=16384).contains(&n))
                .ok_or_else(|| "视频尺寸无效或超限".to_string())
        };
        let (mut width, mut height) = (dimension("width")?, dimension("height")?);
        if u64::from(width) * u64::from(height) > 8192 * 4320 {
            return Err("视频像素数超限".into());
        }
        if let Some(angle) = field("rotation").and_then(|v| v.parse::<i32>().ok())
            && angle.rem_euclid(180) == 90
        {
            std::mem::swap(&mut width, &mut height);
        }
        let fps = field("avg_frame_rate")
            .and_then(|v| v.split_once('/'))
            .and_then(|(n, d)| Some(n.parse::<f64>().ok()? / d.parse::<f64>().ok()?))
            .filter(|&v| v.is_finite() && v >= 1.0)
            .unwrap_or(30.0);
        let duration = field("duration")
            .and_then(|v| v.parse::<f64>().ok())
            .filter(|&v| v.is_finite() && v > 0.0);
        Ok(Self {
            width,
            height,
            fps,
            duration,
        })
    }

    fn fit(&self, limit: u32) -> (u32, u32) {
        let side = self.width.max(self.height);
        let scale = |n: u32| ((n * limit.min(side) + side / 2) / side).max(1);
        (scale(self.width), scale(self.height))
    }

    fn position(&self, seconds: f64) -> f64 {
        self.duration.map_or(seconds, |d| seconds.rem_euclid(d))
    }
}

fn command(name: &str) -> Command {
    let mut cmd = Command::new(name);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    }
    cmd.args(["-v", "error", "-max_alloc", "268435456"])
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    cmd
}

fn stop(child: &mut Child) {
    let _ = child.kill();
    let _ = child.wait();
}

fn probe(job: &Job, path: &Path) -> Result<Info, String> {
    let mut child = command("ffprobe")
        .args(INPUTS)
        .args([
            "-select_streams",
            "V:0",
            "-show_entries",
            "stream=width,height,avg_frame_rate:stream_side_data=rotation:format=duration",
            "-of",
            "default=noprint_wrappers=1",
            "-i",
        ])
        .arg(path)
        .spawn()
        .map_err(|e| format!("无法启动 ffprobe，{e}"))?;
    let start = Instant::now();
    loop {
        if job.cancelled() || start.elapsed() > STALL {
            stop(&mut child);
            return Err("视频信息读取超时或已取消".into());
        }
        match child.try_wait() {
            Ok(None) => thread::sleep(Duration::from_millis(10)),
            Ok(Some(status)) if status.success() => break,
            _ => {
                stop(&mut child);
                return Err("无法读取本地视频轨道".into());
            }
        }
    }
    let mut metadata = String::new();
    child
        .stdout
        .take()
        .expect("ffprobe 标准输出已设为管道")
        .take(4096)
        .read_to_string(&mut metadata)
        .map_err(|e| e.to_string())?;
    Info::parse(&metadata)
}

pub fn stream(job: &Arc<Job>, path: &Path) -> Result<(), String> {
    if job.info.get().is_none() {
        let _ = job.info.set(probe(job, path)?);
    }
    let info = job.info.get().expect("已取得视频信息");
    let (width, height) = info.fit(job.profile.side);
    let fps = info.fps.min(f64::from(job.profile.fps));
    let start = info.position(job.start);
    let mut cmd = command("ffmpeg");
    cmd.args([
        "-nostdin",
        "-stream_loop",
        "-1",
        "-re",
        "-hwaccel",
        "auto",
        "-threads",
        "2",
        "-filter_threads",
        "1",
    ])
    .args(INPUTS);
    if start > 0.0 && info.duration.is_some() {
        cmd.args(["-ss", &format!("{start:.6}")]);
    }
    let filter = format!("fps={fps:.6},scale={width}:{height}:flags=fast_bilinear");
    cmd.arg("-i").arg(path).args([
        "-map", "0:V:0", "-an", "-sn", "-dn", "-vf", &filter, "-threads", "1", "-pix_fmt", "rgba",
        "-f", "rawvideo", "pipe:1",
    ]);
    let mut child = cmd.spawn().map_err(|e| format!("无法启动 ffmpeg，{e}"))?;
    let mut stdout = child.stdout.take().expect("ffmpeg 标准输出已设为管道");
    let progress = AtomicUsize::new(0);
    thread::scope(|scope| {
        let reader = scope.spawn(|| {
            let mut index = 0;
            let mut recycled = None;
            while !job.cancelled() {
                let mut rgba = recycled
                    .take()
                    .unwrap_or_else(|| vec![0; (width * height * 4) as usize]);
                stdout
                    .read_exact(&mut rgba)
                    .map_err(|e| format!("视频解码中断，{e}"))?;
                let position = info.position(start + index as f64 / fps);
                recycled = job.publish(
                    Frame {
                        path: job.path.clone(),
                        width,
                        height,
                        rgba,
                    },
                    Some(position),
                );
                index += 1;
                progress.store(index, Ordering::Relaxed);
                if job.profile.sliced && index >= fps.ceil() as usize {
                    break;
                }
            }
            Ok(())
        });
        // 读管道可能阻塞。单独监视取消和卡死的进程，避免阻塞 UI 或孤儿进程。
        let mut count = 0;
        let mut advanced = Instant::now();
        while !reader.is_finished() && !job.cancelled() && advanced.elapsed() <= STALL {
            thread::sleep(Duration::from_millis(40));
            let next = progress.load(Ordering::Relaxed);
            if next != count {
                count = next;
                advanced = Instant::now();
            }
        }
        stop(&mut child);
        reader.join().map_err(|_| "视频解码线程异常".to_string())?
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{Demand, MediaEngine};

    #[test]
    fn video_rotation_and_duration_are_respected() {
        let info = Info::parse(
            "width=1920\nheight=1080\nrotation=-90\navg_frame_rate=24000/1001\nduration=2.5",
        )
        .unwrap();
        assert_eq!(info.fit(1024), (576, 1024));
        assert_eq!(info.position(3.5), 1.0);
        assert!(Info::parse("width=0\nheight=32").is_err());
    }

    fn generate_clip(path: &Path) {
        assert!(
            command("ffmpeg")
                .args([
                    "-f",
                    "lavfi",
                    "-i",
                    "testsrc=duration=2:size=96x64:rate=24",
                    "-c:v",
                    "mpeg4",
                    "-pix_fmt",
                    "yuv420p"
                ])
                .arg(path)
                .status()
                .unwrap()
                .success()
        );
    }

    #[test]
    #[ignore = "需要本地 FFmpeg 和 FFprobe"]
    fn two_live_streams() {
        let dir = tempfile::tempdir().unwrap();
        let paths = ["a.mp4", "b.mp4"].map(|name| dir.path().join(name));
        generate_clip(&paths[0]);
        std::fs::copy(&paths[0], &paths[1]).unwrap();
        let mut engine = MediaEngine::new();
        engine.update(
            paths
                .iter()
                .map(|path| Demand::new(path, 96, 64).start_at(0.5)),
        );
        let deadline = Instant::now() + Duration::from_secs(18);
        let mut counts = [0; 2];
        while counts.iter().any(|count| *count < 2) {
            while let Some(frame) = engine.try_recv() {
                let index = paths.iter().position(|p| *p == frame.path).unwrap();
                assert_eq!(frame.rgba.len(), 96 * 64 * 4);
                assert!(frame.rgba.iter().any(|&v| v != 0));
                counts[index] += 1;
            }
            for path in &paths {
                assert_eq!(engine.error(path), None);
            }
            assert!(Instant::now() < deadline, "收帧超时，{counts:?}");
            thread::sleep(Duration::from_millis(8));
        }
        for path in &paths {
            assert!(engine.position(path).unwrap() > 0.5);
        }
        engine.update([]);
        assert!(!engine.is_busy());
    }

    #[test]
    #[ignore = "需要本地 FFmpeg 和 FFprobe"]
    fn more_streams_than_workers_eventually_present_every_source() {
        let dir = tempfile::tempdir().unwrap();
        let original = dir.path().join("original.mp4");
        generate_clip(&original);
        let paths: Vec<_> = (0..7)
            .map(|index| {
                let path = dir.path().join(format!("视频 {index}.mp4"));
                std::fs::copy(&original, &path).unwrap();
                path.canonicalize().unwrap()
            })
            .collect();
        let mut engine = MediaEngine::new();
        engine.update(paths.iter().map(|path| Demand::new(path, 36, 24)));
        let deadline = Instant::now() + Duration::from_secs(20);
        let mut seen = std::collections::HashSet::new();
        while seen.len() < paths.len() {
            while let Some(frame) = engine.try_recv() {
                assert!(frame.width <= 64 && frame.height <= 64);
                seen.insert(frame.path);
            }
            for path in &paths {
                assert_eq!(engine.error(path), None);
            }
            assert!(
                Instant::now() < deadline,
                "只有 {} 路视频解码成功",
                seen.len()
            );
            thread::sleep(Duration::from_millis(8));
        }
        engine.update([]);
    }
}
