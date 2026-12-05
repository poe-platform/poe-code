pub mod bzip2;

#[cfg(all(target_arch = "wasm32", feature = "wasm"))]
mod wasm;
