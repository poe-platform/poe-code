# Terminal Text

Display untrusted text in terminal fields without allowing hidden control sequences to change the screen. Keep ordinary Unicode readable and make control characters visible.

```mermaid
flowchart LR
    Input["Untrusted text"] --> Work["Escape control characters"]
    Work --> Output["Visible terminal-safe text"]
```

## Get started

```ts
import { escapeTerminalText } from "@poe-code/terminal-text";

escapeTerminalText("Résumé 日本語"); // ordinary Unicode is unchanged
```
