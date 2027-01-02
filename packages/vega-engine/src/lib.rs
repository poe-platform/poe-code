pub mod context;
pub mod data;
pub(crate) mod data_label;
pub(crate) mod diagnostics;
pub mod engine;
pub mod events;
pub mod expression;
pub(crate) mod mutations;
pub mod palette;
pub mod prepare;
pub mod render;
pub(crate) mod render_path;
pub mod scale;
pub mod styles;
pub mod value;
#[cfg(target_arch = "wasm32")]
mod wasm;

pub struct Budget {
    remaining: usize,
    pub max_items: usize,
    pub(crate) graph: Option<std::rc::Rc<std::cell::RefCell<expression::transport::GraphTracker>>>,
}

impl Budget {
    pub fn new(max_operations: usize, max_items: usize) -> Self {
        Self {
            remaining: max_operations,
            max_items,
            graph: None,
        }
    }
    pub fn charge(&mut self, operations: usize) -> Result<(), String> {
        #[cfg(target_arch = "wasm32")]
        if operations >= 1024
            || self.remaining / 1024 != self.remaining.saturating_sub(operations) / 1024
        {
            if unsafe { wasm::check() } != 0 {
                return Err("Vega execution interrupted".into());
            }
        }
        self.remaining = self
            .remaining
            .checked_sub(operations)
            .ok_or("Vega operation limit exceeded")?;
        Ok(())
    }
    pub fn items(&self, count: usize) -> Result<(), String> {
        if count > self.max_items {
            Err("Vega item limit exceeded".into())
        } else {
            Ok(())
        }
    }
}
