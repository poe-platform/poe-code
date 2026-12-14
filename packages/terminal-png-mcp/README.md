# Terminal PNG MCP

Give an MCP client a tool for turning ANSI terminal output into a PNG image. Capture styled output with optional padding and terminal window chrome.

```mermaid
flowchart LR
    Input["ANSI text in MCP request"] --> Work["Terminal renderer"]
    Work --> Output["PNG image content"]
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
