mod conversion;
mod format;
mod input;
mod integer;
mod numeric;
mod selection;
#[cfg(all(target_arch = "wasm32", feature = "wasm"))]
mod wasm;

pub use conversion::{RenderError, Rendered, decimal, render};
pub use format::{Format, FormatError, parse_format};
pub use input::{DecimalError, DecimalInput, Suffix, SuffixError, parse_decimal, parse_suffix};
pub use integer::{header_count, padding_width};
pub use selection::{FieldError, field_ranges, unit_size};

pub use numeric::{
    Binary, Rounding, add, binary, compare, decimal_rounded, divide, fixed, general, multiply,
    negate, power, round,
};
