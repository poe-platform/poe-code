# jpegtran

Rotate JPEGs 90° or 180° clockwise, or flip them horizontally, without decoding pixels or recompressing them. Quantized DCT coefficients are moved and sign-flipped. A 90° rotation transposes the quantization tables and sampling factors; 180° rotation and horizontal flipping retain them unchanged.

```ts
import { jpegtranCommands } from "@poe-platform/safe-bash/commands/jpegtran";

shell.use(jpegtranCommands());
await shell.exec("jpegtran -copy all -rotate 90 -trim -outfile upright.jpg source.jpg");
await shell.exec("jpegtran -copy all -flip horizontal -perfect -outfile mirrored.jpg source.jpg");
```

```mermaid
flowchart LR
    Input["513×347 JPEG"] --> Coefficients["Rotate DCT coefficients; trim bottom 11 source rows"]
    Coefficients --> Output["336×513 JPEG"]
```

| Option | Behavior |
| --- | --- |
| `-rotate 90`, `-rotate 180` | Clockwise coefficient rotation |
| `-flip horizontal` | Reverse block columns and horizontal coefficient signs; preserve image height |
| `-trim` | Remove incomplete source MCU edges: bottom for 90°, right for horizontal flip, both for 180°. For 90° images shorter than one MCU row, retain the image and transpose its coefficients without mirroring, as upstream jpegtran does |
| `-perfect` | Reject those incomplete edges instead of cropping; horizontal flips accept partial bottom edges |
| `-copy all` | Preserve every APP/COM segment, including full ICC and EXIF |
| `-copy none` | Remove optional APP/COM metadata; retain JFIF and Adobe color interpretation when present |
| `-outfile PATH` | Atomically publish to a virtual filesystem file |
| `-help`, `-version` | Display help or implementation version |

Supply `-copy all` or `-copy none`, one transform (`-rotate 90`, `-rotate 180` or `-flip horizontal`), one edge policy, an output path and an input file. The input must be an 8-bit Huffman JPEG: baseline with interleaved or separate component scans, or progressive with DC/AC spectral and successive-approximation scans. Grayscale input uses 1×1 sampling. Restart intervals are supported in each scan. Output is baseline JPEG. Arithmetic coding, other transforms and stdin/stdout image streams are rejected. Entropy encoding can change file size; no coefficient is requantized. The filesystem must support conditional atomic publication. Malformed input, exceeded limits and cancellation leave an existing destination intact.

**With `-copy all`, metadata is retained, not normalized.** As with native jpegtran, Orientation and the embedded thumbnail remain unchanged. Apply a separate metadata-only step to set Orientation=1 and remove or correctly rotate the thumbnail. Artist and ICC are retained byte for byte. Use `-copy none` to remove ICC, EXIF (including Orientation and thumbnails), comments and other optional APP data. JPEG decoding structures and JFIF/Adobe color interpretation are retained.

The standalone package exports `createJpegtranCommand`, `createJpegtranCommands`, `jpegtranCommands`, `JpegtranCommandsOptions` and `JpegtranLimits`. All factories accept `{ limits, replace }`.

Default limits are 32 MiB input, 64 MiB coefficient storage, 524,288 coefficient blocks and 64 MiB encoded output. Output assembly may temporarily retain two output-sized buffers; input, coefficient storage and metadata references remain live until completion. Work yields for cancellation every 64 MCUs in each scan and during output encoding. Scan-order validation bounds repeated refinement work. Limits are positive safe integers and can be lowered independently.
