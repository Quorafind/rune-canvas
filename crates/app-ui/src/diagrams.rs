//! 公式和 Mermaid 只随源码重新排版。缩放、移动与编辑期间沿用上次成功的纹理。

mod render;

use std::{collections::HashMap, sync::Arc, time::Duration};

use exchange::Embed;
use rune::{Color, El, Image, ImageCache, Latest, SurfaceFit, TextStyle, Waker, el, text};

struct Slot {
    source: Option<Embed>,
    work: Latest<Result<Image, String>>,
    building: bool,
    staging: Option<Image>,
    visible: Option<Image>,
    error: Option<String>,
    active: bool,
}

impl Slot {
    fn new(wake: Waker) -> Self {
        Self {
            source: None,
            work: Latest::new(wake).debounce(Duration::from_millis(32)),
            building: false,
            staging: None,
            visible: None,
            error: None,
            active: false,
        }
    }

    fn busy(&self) -> bool {
        self.building || self.staging.is_some()
    }

    fn update(&mut self, source: Embed, cache: &Arc<ImageCache>) -> bool {
        self.active = true;
        let changed = self.source.as_ref() != Some(&source);
        if changed {
            self.error = None;
            self.staging = None;
            self.building = true;
            self.source = Some(source.clone());
            let cache = Arc::clone(cache);
            // Latest 自动取消未开始的旧任务，已经开始的旧任务也不能替换新纹理。
            self.work
                .request(source, move |source| render::image(source, &cache));
        }
        if self.building && !self.work.is_pending() {
            self.building = false;
            match self.work.take() {
                Some(Ok(image)) => self.staging = Some(image),
                Some(Err(reason)) => self.error = Some(reason),
                None => self.error = Some("绘图任务未完成".into()),
            }
            if self.error.is_some() {
                return true;
            }
        }
        // Rune 的解码池异步生成 mip，未就绪的 Image 不允许替换已有画面。
        if self.staging.as_ref().is_some_and(Image::is_ready)
            && let Some(image) = self.staging.take()
        {
            if let Some(error) = image.error() {
                self.error = Some(format!("绘图纹理生成失败，{error}"));
            } else {
                self.visible = Some(image);
            }
            return true;
        }
        changed
    }
}

pub struct Diagrams {
    slots: HashMap<String, Slot>,
    wake: Waker,
    images: Arc<ImageCache>,
    // 可见公式共享 Rune 的字体和沙箱缓存。最后一个公式离场时允许 Rune 释放缓存。
    math: Option<rune_kit_core::math::Client>,
}

impl Default for Diagrams {
    fn default() -> Self {
        let wake: Waker = Arc::new(|| {});
        Self {
            slots: HashMap::new(),
            images: Arc::new(ImageCache::new(wake.clone())),
            wake,
            math: None,
        }
    }
}

impl Diagrams {
    pub fn set_waker(&mut self, wake: Waker) {
        self.images = Arc::new(ImageCache::new(wake.clone()));
        for slot in self.slots.values() {
            slot.work.set_waker(wake.clone());
        }
        self.wake = wake;
    }

    /// 接收当前需要展示的完整列表，key 由宿主提供。PDF 由独立的页面引擎处理。
    pub fn update(&mut self, jobs: Vec<(String, Embed)>) -> bool {
        for slot in self.slots.values_mut() {
            slot.active = false;
        }
        let mut changed = false;
        let mut has_math = false;
        for (key, embed) in jobs {
            match &embed {
                Embed::Latex { .. } => {
                    has_math = true;
                    self.math.get_or_insert_with(Default::default);
                }
                Embed::Mermaid { .. } => {}
                Embed::Pdf { .. } => continue,
            }
            let slot = self
                .slots
                .entry(key)
                .or_insert_with(|| Slot::new(self.wake.clone()));
            changed |= slot.update(embed, &self.images);
        }
        if !has_math {
            self.math = None;
        }
        let before = self.slots.len();
        self.slots.retain(|_, slot| slot.active);
        changed || before != self.slots.len()
    }

    pub fn busy(&self) -> bool {
        self.slots.values().any(Slot::busy)
    }

    /// 提交前核对最新源码和新纹理，防止误将编辑中保留的旧图当作本次成功结果。
    pub fn ready_for(&self, key: &str, spec: &Embed) -> bool {
        self.slots.get(key).is_some_and(|slot| {
            slot.source.as_ref() == Some(spec)
                && !slot.busy()
                && slot.error.is_none()
                && slot.visible.is_some()
        })
    }

    pub fn error(&self, key: &str) -> Option<&str> {
        self.slots.get(key)?.error.as_deref()
    }

    pub fn view(&self, key: &str, w: f32, h: f32) -> El {
        let root = el().size(w, h).clip_soft(0.0).center();
        let Some(slot) = self.slots.get(key) else {
            return root;
        };
        if let Some(image) = &slot.visible {
            return root.pixels_fit(image.pixels(), SurfaceFit::Fit);
        }
        let source = match &slot.source {
            Some(Embed::Latex { source } | Embed::Mermaid { source }) => source,
            _ => return root,
        };
        // 上限约束首帧的同步文字布局，完整源码保留在编辑器模型中。
        let preview = &source[..source.floor_char_boundary(512)];
        let content = match &slot.error {
            Some(reason) => format!("{}\n{preview}", &reason[..reason.floor_char_boundary(200)]),
            None => preview.to_owned(),
        };
        root.child(
            text(content)
                .w_full()
                .wrap()
                .font(TextStyle::new((h / 6.).clamp(8., 14.), 450.))
                .color(Color::srgb(if slot.error.is_some() {
                    0xa74637
                } else {
                    0x344541
                })),
        )
    }
}

#[cfg(test)]
mod tests;
