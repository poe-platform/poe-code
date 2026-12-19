# sips

Prepare image assets to fit their next use. `sips` inspects dimensions and applies supported resize, crop, rotation, and conversion operations, so a workflow can produce thumbnails or document images without opening an image editor.

Run the same transformation against virtual files that earlier steps already created or downloaded.

```mermaid
flowchart LR
    Need["Images needing a delivery size or format"] --> Action["sips: inspect and transform"]
    Action --> Result["Assets ready for a preview or document"]
```

| Task                  | Command                                         |
| --------------------- | ----------------------------------------------- |
| Read dimensions       | `sips -g pixelWidth -g pixelHeight photo.png`   |
| Resize proportionally | `sips -Z 800 photo.png --out preview.png`       |
| Convert to JPEG       | `sips -s format jpeg photo.png --out photo.jpg` |

## Use in Safe Bash

Add the plugin to an existing shell. File operands refer to files already present in that shell’s filesystem:

```ts
import { sipsCommands } from "@poe-platform/safe-bash/commands/sips";

shell.use(sipsCommands());
const result = await shell.exec("sips -g pixelWidth -g pixelHeight photo.png");
console.log(result.stdout);
```

## Behavior and limits

This plugin registers `sips` only; use the ImageMagick plugin for `identify`. Large operations use caller-backed scratch storage. Configure cumulative input and output limits for image workloads. Mutations admit working storage through the caller’s shared `memoryBudget` before allocating it. This includes page caches, overlapping codec and transform buffers, and retained compatibility buffers; reservations retire after publication or on failure or cancellation. Codec workspace admission is conservative and grows with input bytes and image dimensions. Existing filesystem contents, filesystem backing storage, and caller-owned output sinks remain the caller’s responsibility. The filesystem SDK accepts the same owner through `SipsFileInput.memoryBudget`.

Input and output cover the supported PNG, JPEG, WebP, TIFF, GIF, BMP, Netpbm and SVG operations. Centered crops and padding preserve 16-bit PNG samples, including half-pixel interpolation when a dimension changes by an odd number. HEIC, HEIF and AVIF conversions decode and encode compressed pixels; use `sips -s format png photo.heic --out photo.png` to convert a photo. `--formats` lists writable formats. Legacy output names `jp2`, `pict`, `qtif`, `psd`, `sgi` and `tga` are rejected, as they are by macOS 15.7.7 sips. Property queries can avoid unrelated pixel data. Use `-g all` for dimensions, independent horizontal/vertical DPI, JPEG quality or TIFF compression, and available creation, software, description, copyright, camera, artist and embedded ICC profile names. `-g allxml` returns these properties as a plist; `--helpProperties` lists the query keys. Mutations need a filesystem with the required staging and identity guarantees; unsupported publication capabilities are reported explicitly.

`--debug` writes image format, dimensions, and operation diagnostics to stderr without modifying images on its own. `--man` prints a roff manual for this portable command.

JavaScript/Canvas execution (`-j`, `--js`) and Finder icons (`-i`, `--addIcon`) are unsupported. They return a nonzero status and an explicit diagnostic before reading scripts or changing images.

Metadata edits use standard EXIF/TIFF tags in PNG, JPEG, TIFF and WebP. `make`, `model`, `artist`, `description` and `copyright` can be set or deleted; horizontal and vertical DPI are independent. GIF supports description comments; other GIF metadata edits and unsupported formats return an error. Read-only and unknown properties cannot be changed. Metadata-only edits preserve compressed pixels. PNG DPI queries reflect the format's integer pixels-per-meter precision; deleting a DPI axis restores its 72-DPI default.

ICC color management is unsupported: matching, embedding, extracting, verifying or repairing profiles, editing profile tags, setting or deleting the `profile` property, and color-management cleanup or optimization return a nonzero status with an explicit diagnostic. These requests leave images and profile destinations unchanged.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command registration.
