# Terminal PNG

Share terminal output with its formatting intact. Terminal PNG turns ANSI text into an image using bundled fonts, preserving colors and layout so a command example is readable outside the terminal where it ran.

Use it for documentation, a visual review, or a report that needs to show an actual CLI result. Render a saved transcript directly and choose whether to include padding or terminal window chrome.

```mermaid
flowchart LR
    Need["Command output worth showing to someone"] --> Work["Render text, colors, and terminal layout"]
    Work --> Result["Share a readable PNG in docs or a review"]
```

## API

```ts
import { renderTerminalPng } from "terminal-png";

await renderTerminalPng(ansiText, {
  output: "example.png",
  window: true,
  padding: 20
});
```

## CLI

```sh
terminal-png <input.ansi> -o <output.png> [--window] [--padding 20]
```

## Configuration Options

- `output`: path to the output PNG file
- `window`: include terminal window chrome
- `padding`: non-negative integer padding around the rendered terminal content

The ANSI parser supports common SGR styling, cursor positioning and movement, save/restore cursor,
erase-in-line/display, tabs, double-width characters, and combining marks. Parsed terminal state is
bounded to 1000 rows by 1000 columns to avoid unbounded renders from hostile control sequences.
