# Identify media from bytes

Choose a content handler using file signatures and MIME types. This engine recognizes common image, audio, video, archive, document, and text formats, with filename extensions as a fallback.

```mermaid
flowchart LR
    A["Filename and leading bytes"]
    B["Signature detection and fallback"]
    C["MIME type and acceptance decision"]
    A --> B --> C
```

| API                                | Purpose                                         |
| ---------------------------------- | ----------------------------------------------- |
| `sniffMimeType(path, bytes)`       | Identify a content type                         |
| `acceptsMimeType(types, mimeType)` | Match exact types or families such as `image/*` |

## Use it

Within a workspace that provides the engine:

```ts
import { sniffMimeType, acceptsMimeType } from "safe-bash-mime-engine";

const type = sniffMimeType("report.pdf", new TextEncoder().encode("%PDF-1.7"));
console.log(type); // application/pdf
console.log(acceptsMimeType(["application/pdf"], type)); // true
```

## Behavior and limits

Sniffing classifies supplied bytes; it does not validate a whole file or establish that the content is safe to render. Provide enough header bytes for the relevant format. Unknown content can resolve to `application/octet-stream`.

See [file](../safe-bash-command-file/README.md) for command-line inspection.
