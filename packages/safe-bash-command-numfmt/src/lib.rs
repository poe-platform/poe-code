mod conversion;
mod numeric;
mod selection;
#[cfg(all(target_arch = "wasm32", feature = "wasm"))]
mod wasm;

pub use conversion::{RenderError, Rendered, decimal, render};
pub use selection::{FieldError, field_ranges, unit_size};

pub use numeric::{
    Binary, Rounding, add, binary, compare, decimal_rounded, divide, fixed, general, multiply,
    negate, power, round,
};
