use std::path::{Path, PathBuf};

use crate::{Audio, capture::local};
use rune::{MediaSource, Player, PlayerState, Waker};

pub fn is_audio(path: &Path) -> bool {
    path.extension().is_some_and(|ext| {
        [
            "wav", "mp3", "aac", "m4a", "flac", "aif", "aiff", "ogg", "oga", "opus", "weba",
        ]
        .iter()
        .any(|name| ext.eq_ignore_ascii_case(name))
    })
}

pub(super) struct Playback {
    path: PathBuf,
    pub player: Player,
    pub pending: Option<f64>,
    playing: bool,
}

fn player_path(path: &Path) -> PathBuf {
    #[cfg(windows)]
    if let Some(plain) = path.to_str().and_then(|s| s.strip_prefix(r"\\?\")) {
        return PathBuf::from(plain);
    }
    path.to_owned()
}

impl Playback {
    fn new(path: &Path, wake: Waker) -> Self {
        // 只能从已经校验的本地附件打开，不把字符串解析成 URL。
        let player = Player::audio(MediaSource::File(player_path(path)));
        player.set_waker(wake);
        player.play();
        Self {
            path: path.to_owned(),
            player,
            pending: None,
            playing: true,
        }
    }

    pub fn update(&mut self) -> Result<bool, String> {
        let state = self.player.state();
        if let PlayerState::Failed(error) = state {
            return Err(format!("无法播放音频，{error}"));
        }
        let playing = self.player.is_playing();
        let mut changed = playing != self.playing;
        self.playing = playing;
        if let Some(ratio) = self.pending {
            if let Some(total) = self.player.duration() {
                self.player.seek(total * ratio);
                self.pending = None;
                changed = true;
            } else if !matches!(state, PlayerState::Loading) {
                self.pending = None;
            }
        }
        Ok(changed)
    }
}

impl Audio {
    pub fn toggle_playback(&mut self, path: &Path) {
        if !is_audio(path) || !path.is_absolute() || !local(path) {
            return;
        }
        if let Some(clip) = &self.playback
            && clip.path == path
        {
            if clip.player.is_playing() {
                clip.player.pause();
            } else {
                clip.player.play();
            }
            return;
        }
        self.stop_playback();
        self.playback = Some(Playback::new(path, self.wake.clone()));
    }

    pub fn stop_playback(&mut self) {
        if let Some(clip) = self.playback.take() {
            clip.player.pause();
            self.redraw = true;
        }
    }

    pub fn playback(&self, path: &Path) -> Option<(f64, Option<f64>)> {
        let clip = self.playback.as_ref().filter(|clip| clip.path == path)?;
        Some((clip.player.time(), clip.player.duration()))
    }

    pub fn is_playing(&self, path: &Path) -> bool {
        self.playback
            .as_ref()
            .is_some_and(|clip| clip.path == path && clip.player.is_playing())
    }

    pub fn seek(&mut self, seconds: f64) {
        if let Some(clip) = &mut self.playback
            && seconds.is_finite()
        {
            clip.pending = None;
            clip.player.seek(seconds.max(0.));
        }
    }

    /// 从进度条直接打开附件时，总时长可能尚未到达；读取元数据后再应用最后一次定位。
    pub fn seek_fraction(&mut self, path: &Path, fraction: f64) {
        if !fraction.is_finite() {
            return;
        }
        if self.playback.as_ref().is_none_or(|clip| clip.path != path) {
            self.toggle_playback(path);
        }
        let Some(clip) = self.playback.as_mut().filter(|clip| clip.path == path) else {
            return;
        };
        let ratio = fraction.clamp(0., 1.);
        if let Some(total) = clip.player.duration() {
            clip.pending = None;
            clip.player.seek(total * ratio);
        } else {
            clip.pending = Some(ratio);
        }
    }
}
