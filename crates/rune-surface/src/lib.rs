//! Web 与嵌入式宿主的 Rune 透明绘图表面。
//! 坐标已经由宿主投影到 CSS 屏幕点，Rune 仅负责场景合成，不接管相机或输入事件。
#![forbid(unsafe_code)]

#[cfg(target_arch = "wasm32")]
mod bindings;
#[cfg(target_arch = "wasm32")]
mod gpu;
#[cfg(target_arch = "wasm32")]
pub use gpu::RuneGpu;

mod scene;
pub use scene::{surface_view, validate_frame};

use rune::{
    Env, Runtime,
    render::cpu_boot::{CpuPainter, Scene, Target},
};

#[derive(Default)]
struct Frame {
    zoom: f32,
    nodes: Vec<f32>,
    edges: Vec<f32>,
}

/// 单个画布的独立 Rune Runtime。保留 BGRA 绘制目标，允许 CpuPainter 复用未变化的图块。
pub struct Surface {
    runtime: Runtime<Frame>,
    painter: CpuPainter,
    size: (u32, u32),
    scale: f32,
    bgra: Vec<u8>,
    rgba: Vec<u8>,
}

impl Default for Surface {
    fn default() -> Self {
        Self::new()
    }
}

impl Surface {
    pub fn new() -> Self {
        // wasm-ld 没有原生平台的启动构造器。直接创建 Runtime 时必须先注册 Rune 绘制钩子。
        // 此调用只初始化框架，不启动应用、挂载 DOM 或监听事件。
        #[cfg(target_arch = "wasm32")]
        rune::ensure_el_hooks();
        let mut runtime = Runtime::new(
            Frame::default(),
            |frame, _| surface_view(frame.zoom, &frame.nodes, &frame.edges),
            (1., 1.),
            Env::new(false, 1.),
        );
        runtime.set_transparent(true);
        runtime.set_srgb_blend(true);
        Self {
            runtime,
            // 单线程软件绘制也适用于未启用 SharedArrayBuffer 的 WebAssembly 宿主。
            painter: CpuPainter::new(1),
            size: (0, 0),
            scale: 0.,
            bgra: Vec::new(),
            rgba: Vec::new(),
        }
    }

    /// 宽高以物理像素表示，scale 为设备像素比，zoom 为画布相机倍率。
    /// 返回紧密排列、第一行在顶部的非预乘 sRGB RGBA8。
    pub fn render(
        &mut self,
        width: u32,
        height: u32,
        scale: f32,
        zoom: f32,
        nodes: &[f32],
        edges: &[f32],
    ) -> Result<Vec<u8>, String> {
        self.render_rgba(width, height, scale, zoom, nodes, edges)
            .map(<[u8]>::to_vec)
    }

    /// 如宿主可在下一帧前消费数据，可直接借用内部 RGBA 缓冲。
    pub fn render_rgba(
        &mut self,
        width: u32,
        height: u32,
        scale: f32,
        zoom: f32,
        nodes: &[f32],
        edges: &[f32],
    ) -> Result<&[u8], String> {
        validate_frame(zoom, nodes, edges)?;
        if !scale.is_finite() || scale <= 0. || scale > 32. {
            return Err("设备像素比无效".into());
        }
        let viewport = (width as f32 / scale, height as f32 / scale);
        if width == 0
            || height == 0
            || width > 32768
            || height > 32768
            || u64::from(width) * u64::from(height) > 33_554_432
            || !viewport.0.is_finite()
            || !viewport.1.is_finite()
        {
            return Err("Rune 输出尺寸无效或超过 33,554,432 像素".into());
        }
        let resized = self.size != (width, height);
        let frame = &mut self.runtime.state;
        // 视频和文本可能独立刷新。同一份几何无需重新构建 Rune 树。
        if !resized
            && self.scale == scale
            && frame.zoom == zoom
            && frame.nodes == nodes
            && frame.edges == edges
        {
            return Ok(&self.rgba);
        }
        frame
            .nodes
            .try_reserve(nodes.len().saturating_sub(frame.nodes.len()))
            .map_err(|_| "无法分配 Rune 节点缓冲".to_owned())?;
        frame
            .edges
            .try_reserve(edges.len().saturating_sub(frame.edges.len()))
            .map_err(|_| "无法分配 Rune 连线缓冲".to_owned())?;
        if resized {
            let bytes = width as usize * height as usize * 4;
            for buf in [&mut self.bgra, &mut self.rgba] {
                buf.try_reserve_exact(bytes.saturating_sub(buf.len()))
                    .map_err(|_| "无法分配 Rune 绘图缓冲".to_owned())?;
            }
            self.bgra.resize(bytes, 0);
            self.rgba.resize(bytes, 0);
            self.painter.forget();
            self.size = (width, height);
        }

        // 合成失败时，下一次相同的输入仍需尝试绘制。
        self.scale = 0.;
        let rt = &mut self.runtime;
        rt.set_viewport(viewport, scale);
        rt.update(|frame, tx| {
            frame.nodes.clear();
            frame.nodes.extend_from_slice(nodes);
            frame.edges.clear();
            frame.edges.extend_from_slice(edges);
            frame.zoom = zoom;
            // 相机与拖拽已在宿主按时间插值，提交时不再引入第二层布局过渡。
            tx.instant();
        });
        rt.frame(0.);
        let scene = Scene::new(
            &rt.instances,
            &rt.text.atlas,
            &rt.images,
            self.size,
            rt.clear_color(),
        )
        .fade_stops(rt.fade_stops());
        let painted = self
            .painter
            .paint(&scene, &mut Target::new(&mut self.bgra, width, height))
            .map_err(|e| format!("Rune 软件合成失败，{e:?}"))?;
        if resized {
            convert_region(&self.bgra, &mut self.rgba, width, [0, 0, width, height]);
        } else {
            // rects 包含滚动搬移后的目标区域，不能只更新新光栅化的图块。
            for rect in painted.rects {
                convert_region(&self.bgra, &mut self.rgba, width, rect);
            }
        }
        self.scale = scale;
        Ok(&self.rgba)
    }
}

fn convert_region(src: &[u8], dst: &mut [u8], width: u32, [x0, y0, x1, y1]: [u32; 4]) {
    for y in y0..y1 {
        let start = (y * width + x0) as usize * 4;
        let end = (y * width + x1) as usize * 4;
        for (pixel, out) in src[start..end]
            .as_chunks::<4>()
            .0
            .iter()
            .zip(dst[start..end].as_chunks_mut::<4>().0)
        {
            let [b, g, r, a] = *pixel;
            *out = match a {
                0 => [0; 4],
                255 => [r, g, b, 255],
                _ => {
                    let alpha = u16::from(a);
                    let channel = |c| ((u16::from(c) * 255 + alpha / 2) / alpha).min(255) as u8;
                    [channel(r), channel(g), channel(b), a]
                }
            };
        }
    }
}

#[cfg(test)]
mod tests;
