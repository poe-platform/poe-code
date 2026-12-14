# Terminal PNG MCP

Let an MCP client turn terminal output into an image it can inspect or share. The rendering tool accepts ANSI text and returns a PNG with the terminal colors and layout, plus optional padding and window chrome.

Use it for a visual check of help text, a status table, or an agent's CLI output. The client can request the image directly instead of orchestrating a separate screenshot workflow.

```mermaid
flowchart LR
    Need["ANSI output from a command or report"] --> Work["Call the terminal image tool over MCP"]
    Work --> Result["Inspect or share the rendered PNG"]
```

## Usage

```json
{
  "mcpServers": {
    "terminal-png": {
      "command": "terminal-png-mcp"
    }
  }
}
```

## Tool: `render_terminal_png`

Renders ANSI terminal output as a PNG image.

| Input      | Type    | Required | Description                          |
| ---------- | ------- | -------- | ------------------------------------ |
| `ansiText` | string  | yes      | ANSI-formatted terminal output       |
| `padding`  | number  | no       | Padding in pixels around the content |
| `window`   | boolean | no       | Whether to render window chrome      |

Returns: PNG image content block.

## Configuration Options

Configuration is supplied through MCP tool arguments. There is no package-level config file.
