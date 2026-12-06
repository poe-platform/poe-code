mod integer;
pub use integer::{format_integer, parse_integer};
mod numeric;
mod multibyte;
pub use multibyte::quoted_number;
mod wide;
pub use wide::wide;
mod quote;
pub use quote::{QuoteStyle, quote};
#[cfg(all(target_arch = "wasm32", feature = "wasm"))]
mod wasm;

pub use numeric::{Formatted, format_float};
