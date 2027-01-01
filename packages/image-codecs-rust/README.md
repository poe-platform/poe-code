# Image codecs for Rust

Decode PNG, JPEG, GIF and BMP from bytes without filesystem or network access.
The default build uses only first-party Rust code, including bounded DEFLATE
inflation. Every decoder takes a memory limit and has a cooperative async API.

```rust
let image = image_codecs_rust::png::decode_srgb(png_bytes, 8_000_000)?;
// image.width, image.height and image.pixels contain the decoded RGBA image.
```

| Format | Support |
| --- | --- |
| PNG | Palette, transparency, 16-bit samples, Adam7 and sRGB/gamma conversion |
| JPEG | Baseline and progressive scans, subsampling and orientation metadata |
| GIF | Palette, interlace, transparency, first frame and animation visitors |
| BMP | Indexed/direct colors, bitfields, alpha and RLE8 |

Use `image::orient_async` to apply EXIF orientation. The optional `native-zlib`
feature retains the existing zlib backend for consumers that already use it;
it is disabled in the SVG/Vega dependency tree.
