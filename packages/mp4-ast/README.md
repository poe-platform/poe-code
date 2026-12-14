# Media Container AST

Inspect and transform media containers through structured JavaScript data. Work with tracks, timing, metadata, frames, and streams as the foundation for media commands.

```mermaid
flowchart LR
    Input["Media container"] --> Work["Tracks, timing, and metadata"]
    Work --> Output["Inspection or transformed media"]
```

## Get started

Given MP4 bytes supplied by your application:

```ts
import { parseMp4, probeMp4 } from "@poe-code/mp4-ast";

declare const bytes: Uint8Array;
const document = parseMp4(bytes);
const metadata = probeMp4(bytes);
console.log(document, metadata);
```

Use retained-source probes when you need metadata without loading the full media payload.

## What you can do

| Task                                          | API                                                 |
| --------------------------------------------- | --------------------------------------------------- |
| Inspect MP4 boxes and tracks                  | `parseMp4Boxes`, `parseMp4`                         |
| Read media metadata                           | `probeMp4`                                          |
| Write an edited document                      | `serializeMp4`                                      |
| Combine or select media                       | `concatMp4`, `sliceMp4`, `muxMp4`                   |
| Inspect retained media without loading it all | `probeMp4Source`, `scanMp4Packets`, `scanMp4Frames` |
| Read other containers                         | Container plugins exported by the package           |

The package also provides codec configuration parsers, audio and video helpers,
subtitle readers, and adapters for containers such as Matroska, MPEG-TS, AVI,
AIFF, and Ogg. Container support and codec decoding are separate capabilities;
recognizing a container does not promise decoding of every stream inside it.

## Host-supplied media and resources

Callers provide bytes or retained read capabilities and own their lifetime,
resource limits, and cancellation. HLS and DASH readers use an explicit
`resolveResource(uri)` callback for local playlist resources; the parser does not
fetch them implicitly.

HLS supports MPEG-TS and fragmented MP4 media with initialization and byte-range
segments. Encrypted HLS and multi-variant or nested master playlists are
unsupported. DASH supports a static single Period and selects the first
representation per adaptation set; DASH byte-range segments are unsupported.
Missing resources produce errors.

This is a private workspace engine used by Safe Bash media commands.
