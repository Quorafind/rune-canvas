//! 已连接的 DOM 画布各自拥有 Rune 表面，同一页面的实例共用 Rune 事件循环。
use std::{
    cell::{Cell, RefCell},
    rc::Rc,
};

use rune::{AppHandle, AppSpec, CpuFirst, IslandHandle};
use wasm_bindgen::prelude::*;
use web_sys::HtmlCanvasElement;

use crate::{Frame, surface_view, validate_frame};

#[derive(Default)]
struct Pending {
    frame: Frame,
    queued: bool,
}

struct State {
    frame: Frame,
    received: bool,
    pending: Rc<RefCell<Pending>>,
}

/// 每个实例只管理传入的画布。由宿主在视图卸载时调用 wasm-bindgen 生成的 free()。
#[wasm_bindgen]
pub struct RuneGpu {
    app: AppHandle<State>,
    island: IslandHandle,
    pending: Rc<RefCell<Pending>>,
    drawn: Rc<Cell<bool>>,
    failure: Rc<RefCell<Option<String>>>,
}

#[wasm_bindgen]
impl RuneGpu {
    #[wasm_bindgen(constructor)]
    pub fn new(canvas: HtmlCanvasElement) -> Result<RuneGpu, JsValue> {
        if !canvas.is_connected() {
            return Err(JsValue::from_str("请先将 Rune 画布挂载到页面"));
        }
        // 此层只绘图。避开 click_through_empty 的动态命中监听，输入始终由宿主处理。
        canvas.style().set_property("pointer-events", "none")?;
        canvas.set_attribute("tabindex", "-1")?;
        canvas.set_attribute("aria-hidden", "true")?;
        canvas.set_attribute("inert", "")?;
        // 初始大小为 CSS 逻辑点。Rune 的 ResizeObserver 和 DPR 监听负责后续物理像素尺寸。
        let size = (
            canvas.client_width().max(1) as f32,
            canvas.client_height().max(1) as f32,
        );
        let pending = Rc::new(RefCell::new(Pending::default()));
        let drawn = Rc::new(Cell::new(false));
        let failure = Rc::new(RefCell::new(None));
        let painted = drawn.clone();
        let failed = failure.clone();
        let app = AppSpec::without_init("Rune Canvas", size, |state: &State, _| {
            let frame = &state.frame;
            surface_view(frame.zoom, &frame.nodes, &frame.edges)
        })
        .with_state(State {
            frame: Frame {
                zoom: 1.,
                ..Frame::default()
            },
            received: false,
            pending: pending.clone(),
        })
        .cpu_first(CpuFirst::Off)
        .transparent(true)
        .preserve_host_focus(true)
        .on_frame_drawn(move |rt| {
            // is_mounted 早于异步 GPU 初始化，首帧实际绘制后才能替换宿主的后备层。
            if rt.state.received || !rt.state.pending.borrow().queued {
                painted.set(true);
            }
        })
        .on_gpu_fallback(move |error| {
            *failed.borrow_mut() = Some(error.reason().to_owned());
        });
        let (app, island) =
            rune::web::mount_canvas(canvas, app).map_err(|error| JsValue::from_str(&error))?;
        Ok(Self {
            app,
            island,
            pending,
            drawn,
            failure,
        })
    }

    pub fn update(&self, zoom: f32, nodes: &[f32], edges: &[f32]) -> Result<(), JsValue> {
        if let Some(error) = self.failure.borrow().as_deref() {
            return Err(JsValue::from_str(error));
        }
        if let Some(error) = self.island.mount_error() {
            return Err(JsValue::from_str(&error));
        }
        validate_frame(zoom, nodes, edges).map_err(|error| JsValue::from_str(&error))?;
        // 同一帧内的多次提交只唤醒一次。复用前后台两个几何缓冲，避免排队积累旧视图。
        let mut pending = self.pending.borrow_mut();
        let frame = &mut pending.frame;
        frame
            .nodes
            .try_reserve(nodes.len().saturating_sub(frame.nodes.len()))
            .map_err(|_| JsValue::from_str("无法分配 Rune 节点缓冲"))?;
        frame
            .edges
            .try_reserve(edges.len().saturating_sub(frame.edges.len()))
            .map_err(|_| JsValue::from_str("无法分配 Rune 连线缓冲"))?;
        frame.zoom = zoom;
        frame.nodes.clear();
        frame.nodes.extend_from_slice(nodes);
        frame.edges.clear();
        frame.edges.extend_from_slice(edges);
        if !pending.queued {
            pending.queued = true;
            drop(pending);
            self.app.update(|state, tx| {
                let mut pending = state.pending.borrow_mut();
                std::mem::swap(&mut state.frame, &mut pending.frame);
                state.received = true;
                pending.queued = false;
                tx.instant();
            });
        }
        Ok(())
    }

    pub fn ready(&self) -> bool {
        self.drawn.get() && self.island.is_mounted() && self.failure.borrow().is_none()
    }
}

impl Drop for RuneGpu {
    fn drop(&mut self) {
        self.island.unmount();
    }
}
