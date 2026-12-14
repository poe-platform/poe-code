# ImageMagick commands

Create, resize, crop, combine, and inspect images in the virtual filesystem. Use ImageMagick-style commands to produce thumbnails, document graphics, and image comparisons.

```mermaid
flowchart LR
    Input["Images and image operations"] --> Command["ImageMagick commands"]
    Command --> Output["Edited images or image metadata"]
```

| Task               | Use                                         |
| ------------------ | ------------------------------------------- |
| Resize an image    | `magick /input.png -resize 50% /half.png`   |
| Inspect dimensions | `identify /input.png`                       |
| Create a canvas    | `magick -size 320x200 xc:white /canvas.png` |

## Use it in Safe Bash

With an existing Safe Bash `Shell`, register this plugin when the command is not already installed. File paths in the examples refer to that shell's virtual filesystem.

```ts
import { imagemagickCommands } from "@poe-platform/safe-bash/commands/imagemagick";

shell.use(imagemagickCommands());
const result = await shell.exec("magick /input.png -resize 50% /half.png");
console.log(result.exitCode, result.stdout);
```

## Behavior and limits

The plugin provides the supported `magick`, `convert`, `identify`, and related command profiles. Operations include geometry changes, compositing, drawing, color/alpha operations, and comparisons; accepted formats and operations depend on the engine's implemented profiles. It does not launch native ImageMagick or arbitrary delegates.

Use `magick a.png b.png -metric RMSE -compare -format "%[distortion]" info:` for numeric comparison. A successful pipeline comparison returns 0 even when images differ. SVG output represents rendered pixels, not preserved source vector paths. Unsupported delegate-dependent operations are not implied by familiar flag names; `-fft` warns and leaves images unchanged.

Configure byte, pixel, frame, and work limits for the images you accept. Retained conversions share one scratch page cache using SafeFS `defaultStorageCacheBytes`; input caches and integer-table entries add separate memory costs. Use external backing for large workloads: a memory filesystem still retains spilled pixels in RAM. Buffered operations have additional allocation ceilings, not a total-process memory guarantee. Earlier explicit writes can survive a later failure. Bundled reference images are copyright ImageMagick Studio LLC and include the ImageMagick License.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command composition.
