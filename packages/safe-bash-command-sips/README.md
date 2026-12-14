# sips

Inspect, resize, crop, rotate, and convert images with familiar sips syntax. Work directly on virtual files when preparing thumbnails, previews, and document assets.

```mermaid
flowchart LR
    Input["Image files"] --> Command["sips"]
    Command --> Output["Image properties or transformed images"]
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

This plugin registers `sips` only; use the ImageMagick plugin for `identify`. Large operations use caller-backed scratch storage. Configure cumulative input and output limits for image workloads.

Input and output cover the supported PNG, JPEG, WebP, TIFF, GIF, BMP, Netpbm and SVG operations. Property queries can avoid unrelated pixel data. Mutations need a filesystem with the required staging and identity guarantees; unsupported publication capabilities are reported explicitly.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command registration.
