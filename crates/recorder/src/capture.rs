use std::{
    path::Path,
    sync::mpsc::{self, Receiver, Sender, TryRecvError},
    thread,
};

use rune::{Recorder, RecorderState, Waker};

use crate::Clip;

pub(super) enum Event {
    Opened(Recorder),
    Saved(Result<Clip, String>),
}

pub(super) struct Capture {
    pub events: Receiver<Event>,
    pub stop: Sender<()>,
    pub mic: Option<Recorder>,
}

impl Capture {
    pub fn begin(
        dir: &Path,
        wake: Waker,
        configure: impl FnOnce(Recorder) -> Recorder + Send + 'static,
    ) -> Result<Self, String> {
        if !dir.is_absolute() || !local(dir) {
            return Err("录音需要本地画布目录".into());
        }
        let dir = dir.to_owned();
        let (send, events) = mpsc::channel();
        let (stop, commands) = mpsc::channel();
        thread::Builder::new()
            .name("canvas-recording".into())
            .spawn(move || {
                let result = record(&dir, &commands, &send, &wake, configure);
                if send.send(Event::Saved(result)).is_ok() {
                    wake();
                }
            })
            .map_err(|e| format!("无法创建录音线程，{e}"))?;
        Ok(Self {
            events,
            stop,
            mic: None,
        })
    }
}

pub(super) fn local(path: &Path) -> bool {
    #[cfg(windows)]
    {
        use std::path::{Component, Prefix};
        matches!(path.components().next(), Some(Component::Prefix(p)) if matches!(p.kind(), Prefix::Disk(_) | Prefix::VerbatimDisk(_)))
    }
    #[cfg(not(windows))]
    {
        !path.as_os_str().as_encoded_bytes().starts_with(b"//")
    }
}

/// 只交给 Rune 独占新建的文件路径。原生 WASAPI、AVAudioRecorder 等后端自带采集写入线程。
/// 这里独立承接路径保留、可能等待设备的 stop 和文件提交，避免阻塞 UI。
fn record(
    dir: &Path,
    stop: &Receiver<()>,
    events: &Sender<Event>,
    wake: &Waker,
    configure: impl FnOnce(Recorder) -> Recorder,
) -> Result<Clip, String> {
    let pending = tempfile::Builder::new()
        .prefix("录音-")
        .rand_bytes(10)
        .suffix(".wav")
        .tempfile_in(dir)
        .map_err(|e| format!("无法在画布目录创建录音，{e}"))?
        .into_temp_path();
    if !matches!(stop.try_recv(), Err(TryRecvError::Empty)) {
        return Err("设备就绪前已停止录音".into());
    }
    let mic = configure(Recorder::to_file(pending.to_path_buf()));
    mic.set_waker(wake.clone());
    mic.start();
    if let RecorderState::Failed(error) = mic.state() {
        return Err(format!("无法启动麦克风，{error}"));
    }
    if events.send(Event::Opened(mic.clone())).is_ok() {
        wake();
        // 上层意外退出时发送端随之关闭，也会结束采集。
        let _ = stop.recv();
    }
    let recording = mic.stop().map_err(|e| format!("录音未完成，{e}"))?;
    if recording.duration <= 0. || !recording.duration.is_finite() {
        return Err("没有采集到声音样本".into());
    }
    let path = pending.keep().map_err(|e| format!("无法提交录音，{e}"))?;
    Ok(Clip {
        path,
        duration: recording.duration,
    })
}
