use crate::Surface;
use wasm_bindgen::prelude::*;

#[wasm_bindgen]
pub struct RuneCpu(Surface);

#[wasm_bindgen]
impl RuneCpu {
    #[wasm_bindgen(constructor)]
    pub fn new() -> Self {
        Self(Surface::new())
    }

    pub fn render(
        &mut self,
        width: u32,
        height: u32,
        scale: f32,
        zoom: f32,
        nodes: &[f32],
        edges: &[f32],
    ) -> Result<Vec<u8>, String> {
        self.0.render(width, height, scale, zoom, nodes, edges)
    }
}

impl Default for RuneCpu {
    fn default() -> Self {
        Self::new()
    }
}
