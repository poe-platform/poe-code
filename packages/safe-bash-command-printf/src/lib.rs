mod integer;
pub use integer::{format_integer, parse_integer};
mod numeric;
#[cfg(all(target_arch = "wasm32", feature = "wasm"))]
mod wasm;

pub use numeric::{Formatted, format_float};
