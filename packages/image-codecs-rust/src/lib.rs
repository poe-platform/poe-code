//! Image decoders using caller-owned bytes, bounded pixels and no host access.
pub mod bmp;
pub mod gif;
pub mod image;
pub mod image_header;
#[cfg(feature = "native-zlib")]
pub mod inflate;
#[cfg(not(feature = "native-zlib"))]
#[path = "inflate_pure.rs"]
pub mod inflate;
pub mod jpeg;
pub mod png;
