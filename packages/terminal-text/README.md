# Terminal Text

Print filenames, task titles, and other supplied text without letting hidden terminal controls rewrite the display. Terminal Text makes control characters visible while keeping ordinary Unicode readable.

Use it before placing untrusted values into a terminal field or status line. Readers see the value being reported instead of a screen modified by escape sequences embedded in that value.

```mermaid
flowchart LR
    Need["Filename or task title<br/>supplied by another source"] --> Work["Make terminal control characters visible"]
    Work --> Result["Display a readable field<br/>without interpreting controls"]
```

## Get started

```ts
import { escapeTerminalText } from "@poe-code/terminal-text";

escapeTerminalText("Résumé 日本語"); // ordinary Unicode is unchanged
```
