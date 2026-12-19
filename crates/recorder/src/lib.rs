//! Rune 原生麦克风与本地音频的非阻塞控制层。
//! 构造 Audio 不申请设备权限。只有调用 start 后才会请求麦克风。
#![forbid(unsafe_code)]

mod capture;
mod playback;
#[cfg(test)]
mod tests;

use std::{
    path::{Path, PathBuf},
    sync::{Arc, mpsc::TryRecvError},
};

use capture::{Capture, Event};
use playback::Playback;
pub use playback::is_audio;
use rune::{Recorder, RecorderState, Waker};

#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
pub enum Phase {
    #[default]
    Idle,
    Starting,
    Recording,
    Paused,
    Stopping,
}

#[derive(Clone, Debug, PartialEq)]
pub struct Clip {
    /// 已经结束写入、可交给画布附件管理器的本地 WAV 绝对路径。
    pub path: PathBuf,
    pub duration: f64,
}

const BARS: usize = 40;

pub struct Audio {
    wake: Waker,
    capture: Option<Capture>,
    phase: Phase,
    seconds: f64,
    level: f32,
    bars: [f32; BARS],
    sampled_at: f64,
    playback: Option<Playback>,
    redraw: bool,
}

impl Default for Audio {
    fn default() -> Self {
        Self {
            wake: Arc::new(|| {}),
            capture: None,
            phase: Phase::Idle,
            seconds: 0.,
            level: 0.,
            bars: [0.; BARS],
            sampled_at: 0.,
            playback: None,
            redraw: false,
        }
    }
}

impl Audio {
    /// 由 Rune 的 setup 设置。电平和进度另由窗口每隔约 33ms 轮询。
    pub fn set_waker(&mut self, wake: Waker) {
        if let Some(mic) = self.capture.as_ref().and_then(|job| job.mic.as_ref()) {
            mic.set_waker(wake.clone());
        }
        if let Some(clip) = &self.playback {
            clip.player.set_waker(wake.clone());
        }
        self.wake = wake;
    }

    /// 目录应来自当前画布的受信任工作目录，设备和权限错误在 poll 中报告。
    pub fn start(&mut self, dir: &Path) -> Result<(), String> {
        self.start_with(dir, std::convert::identity)
    }

    fn start_with(
        &mut self,
        dir: &Path,
        configure: impl FnOnce(Recorder) -> Recorder + Send + 'static,
    ) -> Result<(), String> {
        if self.active() {
            return Err("上一段录音尚未结束".into());
        }
        let job = Capture::begin(dir, self.wake.clone(), configure)?;
        if let Some(playback) = &self.playback {
            playback.player.pause();
        }
        self.capture = Some(job);
        self.seconds = 0.;
        self.level = 0.;
        self.sampled_at = 0.;
        self.bars.fill(0.);
        self.phase = Phase::Starting;
        Ok(())
    }

    pub fn toggle_pause(&mut self) {
        let Some(mic) = self.capture.as_ref().and_then(|job| job.mic.as_ref()) else {
            return;
        };
        self.phase = match self.phase {
            Phase::Recording => {
                mic.pause();
                self.seconds = mic.elapsed();
                self.level = 0.;
                Phase::Paused
            }
            Phase::Paused => {
                mic.resume();
                Phase::Recording
            }
            _ => return,
        };
    }

    /// 即时返回，等待 poll 返回可用文件后再写入 file 节点。
    pub fn stop(&mut self) {
        if let Some(job) = &self.capture
            && self.phase != Phase::Stopping
        {
            // 在有虚拟时钟的调用线程同步最后的采样时间。
            if let Some(mic) = &job.mic {
                self.seconds = mic.elapsed();
            }
            self.phase = Phase::Stopping;
            self.level = 0.;
            let _ = job.stop.send(());
        }
    }

    pub fn phase(&self) -> Phase {
        self.phase
    }
    pub fn active(&self) -> bool {
        self.capture.is_some()
    }
    pub fn elapsed(&self) -> f64 {
        self.seconds
    }
    pub fn level(&self) -> f32 {
        self.level
    }
    pub fn waveform(&self) -> &[f32] {
        &self.bars
    }

    /// 含传输结束时最后一次重绘，避免画面停在播放中状态。
    pub fn busy(&self) -> bool {
        self.active()
            || self.redraw
            || self.playback.as_ref().is_some_and(|p| {
                p.player.is_playing() || p.player.is_seeking() || p.pending.is_some()
            })
    }

    /// 不等待设备、编码器或文件系统。录音和播放错误只报告一次。
    pub fn poll(&mut self) -> Option<Result<Clip, String>> {
        self.redraw = false;
        if let Some(clip) = &mut self.playback {
            match clip.update() {
                Ok(changed) => self.redraw = changed,
                Err(error) => {
                    self.playback = None;
                    self.redraw = true;
                    return Some(Err(error));
                }
            }
        }
        let job = self.capture.as_mut()?;
        match job.events.try_recv() {
            Ok(Event::Opened(mic)) => job.mic = Some(mic),
            Ok(Event::Saved(result)) => return Some(self.finished(result)),
            Err(TryRecvError::Disconnected) => {
                return Some(self.finished(Err("录音线程提前结束".into())));
            }
            Err(TryRecvError::Empty) => {}
        }
        if self.phase == Phase::Stopping {
            return None;
        }
        let mic = job.mic.as_ref()?;
        match mic.state() {
            RecorderState::Recording => {
                self.phase = Phase::Recording;
                self.seconds = mic.elapsed();
                self.level = mic.level().meter();
                // 按录制时长更新波形，相同帧内反复 poll 不会重复追加采样。
                if self.seconds - self.sampled_at >= 1. / 30. {
                    self.bars.rotate_left(1);
                    self.bars[BARS - 1] = self.level;
                    self.sampled_at = self.seconds;
                }
            }
            RecorderState::Paused => self.phase = Phase::Paused,
            // 输入断开后 Rune 保留已经采集的片段，走与手动停止相同的提交路径。
            RecorderState::Interrupted(_) | RecorderState::Failed(_) => self.stop(),
            _ => {}
        }
        None
    }

    fn finished(&mut self, result: Result<Clip, String>) -> Result<Clip, String> {
        if let Ok(clip) = &result {
            self.seconds = clip.duration;
        }
        self.capture = None;
        self.phase = Phase::Idle;
        self.level = 0.;
        self.redraw = true;
        result
    }
}
