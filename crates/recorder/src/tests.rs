use super::*;
use rune::{Env, FakeMicrophone, MicPermission, Runtime, el};
use std::{
    fs, thread,
    time::{Duration, Instant},
};

fn runtime() -> Runtime<()> {
    let mut rt = Runtime::new((), |_, _| el(), (80., 60.), Env::new(false, 1.));
    rt.frame(0.);
    rt
}

fn scratch() -> tempfile::TempDir {
    tempfile::tempdir_in(env!("CARGO_MANIFEST_DIR")).unwrap()
}

fn start(audio: &mut Audio, dir: &Path, mic: FakeMicrophone) {
    audio.start_with(dir, move |rec| rec.fake(mic)).unwrap();
    let deadline = Instant::now() + Duration::from_secs(4);
    while audio.phase() != Phase::Recording {
        assert_eq!(audio.poll(), None);
        assert!(Instant::now() < deadline, "启动录音超时");
        thread::sleep(Duration::from_millis(2));
    }
}

fn result(audio: &mut Audio) -> Result<Clip, String> {
    let deadline = Instant::now() + Duration::from_secs(4);
    loop {
        if let Some(res) = audio.poll() {
            return res;
        }
        assert!(Instant::now() < deadline, "等待录音完成超时");
        thread::sleep(Duration::from_millis(2));
    }
}

#[test]
fn fake_microphone_writes_real_pcm_excluding_pause() {
    let dir = scratch();
    let mut rt = runtime();
    let mut audio = Audio::default();
    start(&mut audio, dir.path(), FakeMicrophone::sine(440., 0.4));
    assert!(
        audio
            .start_with(dir.path(), |rec| rec.fake(FakeMicrophone::silence()))
            .is_err()
    );
    rt.frame(0.25);
    assert_eq!(audio.poll(), None);
    assert!(audio.level() > 0.2);
    assert!(audio.waveform().last().unwrap() > &0.);
    let waveform = audio.waveform().to_vec();
    audio.poll();
    assert_eq!(audio.waveform(), &waveform);
    audio.toggle_pause();
    assert_eq!(audio.phase(), Phase::Paused);
    rt.frame(0.5);
    audio.poll();
    assert_eq!(audio.level(), 0.);
    assert!((audio.elapsed() - 0.25).abs() < 0.001);
    audio.toggle_pause();
    rt.frame(0.25);
    audio.stop();
    assert_eq!(audio.phase(), Phase::Stopping);
    let clip = result(&mut audio).unwrap();
    assert!(!audio.active());
    assert!(is_audio(&clip.path));
    assert!((clip.duration - 0.5).abs() < 0.001);
    let wav = fs::read(&clip.path).unwrap();
    assert_eq!(&wav[0..4], b"RIFF");
    assert_eq!(&wav[8..12], b"WAVE");
    assert_eq!(wav.len(), 44 + 48000);
    assert!(wav[44..].iter().any(|b| *b != 0));
}

#[test]
fn interrupted_input_keeps_completed_part_and_new_names_do_not_collide() {
    let mut rt = runtime();
    let dir = scratch();
    let mut audio = Audio::default();
    let mut paths = Vec::new();
    for _ in 0..2 {
        start(
            &mut audio,
            dir.path(),
            FakeMicrophone::sine(220., 0.5).unplug_after(0.25),
        );
        rt.frame(0.75);
        let done = result(&mut audio).unwrap();
        assert_eq!(done.duration, 0.25);
        paths.push(done.path);
    }
    assert_ne!(paths[0], paths[1]);
    assert!(paths.iter().all(|p| p.is_file()));
}

#[test]
fn denied_microphone_never_leaves_placeholder_files() {
    let dir = scratch();
    let mut audio = Audio::default();
    audio
        .start_with(dir.path(), |r| {
            r.fake(FakeMicrophone::silence().permission(MicPermission::Denied))
        })
        .unwrap();
    assert!(result(&mut audio).unwrap_err().contains("麦克风"));
    assert_eq!(audio.phase(), Phase::Idle);
    assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 0);
    assert!(audio.poll().is_none());
}

#[test]
fn local_audio_only() {
    assert!(is_audio(Path::new("voice.WAV")));
    assert!(is_audio(Path::new("录音.flac")));
    assert!(!is_audio(Path::new("clip.mp4")));
    assert!(!is_audio(Path::new("a.wav.tmp")));
    let mut audio = Audio::default();
    audio.toggle_playback(Path::new("https://example.org/test.wav"));
    assert!(!audio.busy());
    assert!(
        audio
            .start_with(Path::new("relative"), |rec| rec
                .fake(FakeMicrophone::silence()))
            .is_err()
    );
}

#[cfg(any(windows, target_os = "macos"))]
#[test]
fn silent_headless_player_seeks_and_resumes() {
    let dir = scratch();
    let mut rt = runtime();
    let mut audio = Audio::default();
    start(&mut audio, dir.path(), FakeMicrophone::sine(440., 0.6));
    rt.frame(1.);
    audio.stop();
    let wav = result(&mut audio).unwrap().path;
    audio.seek_fraction(&wav, 0.25);
    rt.frame(0.);
    audio.poll();
    assert!(audio.is_playing(&wav));
    let (at, total) = audio.playback(&wav).unwrap();
    assert!((at - 0.25).abs() < 0.01);
    assert!((total.unwrap() - 1.).abs() < 0.01);
    audio.toggle_playback(&wav);
    assert!(!audio.is_playing(&wav));
    audio.seek(0.4);
    rt.frame(0.1);
    assert!((audio.playback(&wav).unwrap().0 - 0.4).abs() < 0.01);
    audio.toggle_playback(&wav);
    assert!(audio.is_playing(&wav));
    audio.stop_playback();
    assert_eq!(audio.playback(&wav), None);
}
