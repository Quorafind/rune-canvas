use super::*;
use std::{sync::mpsc, time::Instant};

fn formula(source: &str) -> Embed {
    Embed::Latex {
        source: source.into(),
    }
}
fn chart(source: &str) -> Embed {
    Embed::Mermaid {
        source: source.into(),
    }
}

fn settle(diagrams: &mut Diagrams, jobs: &[(String, Embed)], wake: &mpsc::Receiver<()>) {
    let deadline = Instant::now() + Duration::from_secs(12);
    diagrams.update(jobs.to_vec());
    while diagrams.busy() {
        assert!(Instant::now() < deadline, "绘图后台任务没有在期限内完成");
        let _ = wake.recv_timeout(Duration::from_millis(25));
        diagrams.update(jobs.to_vec());
    }
}

#[test]
fn both_rune_renderers_publish_nonempty_mipmapped_textures() {
    let mut diagrams = Diagrams::default();
    let (tx, rx) = mpsc::channel();
    diagrams.set_waker(Arc::new(move || {
        let _ = tx.send(());
    }));
    let jobs = [
        ("equation".into(), formula(r"\frac{1}{2}+\sqrt{x}")),
        ("flow".into(), chart("flowchart LR\nA[读取] --> B[画布]")),
    ];
    settle(&mut diagrams, &jobs, &rx);
    for (key, spec) in &jobs {
        assert_eq!(diagrams.error(key), None, "{key}");
        assert!(diagrams.ready_for(key, spec));
    }
    for key in ["equation", "flow"] {
        let image = diagrams.slots[key].visible.as_ref().expect("首帧");
        let (w, h, rgba) = image.pixels().to_rgba().unwrap();
        assert!(w > 10 && h > 10 && rgba.as_chunks::<4>().0.iter().any(|p| p[3] > 0));
        assert!(image.mip_count() > 1);
        let _ = diagrams.view(key, 320., 160.);
    }
    assert!(!diagrams.update(jobs.to_vec()));

    let old = diagrams.slots["flow"].visible.as_ref().unwrap().id();
    let broken = [("flow".into(), chart("invalid chart"))];
    assert!(!diagrams.ready_for("flow", &broken[0].1));
    diagrams.update(broken.to_vec());
    assert!(diagrams.busy());
    assert!(!diagrams.ready_for("flow", &broken[0].1));
    assert_eq!(diagrams.slots["flow"].visible.as_ref().unwrap().id(), old);
    settle(&mut diagrams, &broken, &rx);
    assert!(diagrams.error("flow").is_some());
    assert!(!diagrams.ready_for("flow", &broken[0].1));
    assert_eq!(diagrams.slots["flow"].visible.as_ref().unwrap().id(), old);
    assert!(diagrams.update(vec![]));
    assert!(diagrams.slots.is_empty());
}

#[test]
fn superseded_answers_cannot_replace_the_latest_source() {
    let mut diagrams = Diagrams::default();
    let (_tx, rx) = mpsc::channel();
    diagrams.update(vec![("node".into(), chart("graph LR\nfirst --> second"))]);
    settle(&mut diagrams, &[("node".into(), formula(""))], &rx);
    assert!(diagrams.error("node").is_some());
    assert!(diagrams.slots["node"].visible.is_none());
}

#[test]
fn concurrent_equations_keep_their_own_source_and_accept_edits() {
    let mut diagrams = Diagrams::default();
    let (tx, rx) = mpsc::channel();
    diagrams.set_waker(Arc::new(move || {
        let _ = tx.send(());
    }));
    let mut jobs = [
        ("first".into(), formula("e^{i\\pi}+1=0")),
        ("second".into(), formula(r"\sum_{i=1}^{n} i")),
        ("third".into(), formula(r"\int_0^1 x\,dx")),
    ];
    settle(&mut diagrams, &jobs, &rx);
    for (key, spec) in &jobs {
        assert_eq!(diagrams.error(key), None, "{key}");
        assert!(diagrams.ready_for(key, spec));
    }
    let first_image = diagrams.slots["first"].visible.as_ref().unwrap().id();
    let second_image = diagrams.slots["second"].visible.as_ref().unwrap().id();
    assert_ne!(first_image, second_image);

    jobs[0].1 = formula(r"\notacommand{x}");
    settle(&mut diagrams, &jobs, &rx);
    assert!(diagrams.error("first").is_some());
    assert!(!diagrams.ready_for("first", &jobs[0].1));
    assert_eq!(
        diagrams.slots["first"].visible.as_ref().unwrap().id(),
        first_image
    );

    jobs[0].1 = jobs[1].1.clone();
    settle(&mut diagrams, &jobs, &rx);
    assert_eq!(diagrams.error("first"), None);
    assert!(diagrams.ready_for("first", &jobs[0].1));
    assert_eq!(
        diagrams.slots["first"].visible.as_ref().unwrap().id(),
        second_image
    );
}
