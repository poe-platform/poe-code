# Tiny Stdio MCP Server

Give an MCP agent access to a useful function you already have. Tiny Stdio MCP Server adds input descriptions, validation, and structured results around JavaScript handlers, then serves them over the client's subprocess connection.

Use it for a local lookup, file operation, or application tool that should be discoverable by agents. Define the handler and its schema; the server takes care of the supported MCP exchange and content wrapping.

```mermaid
flowchart LR
    Need["An existing function and its inputs"] --> Work["Register a discoverable MCP tool"]
    Work --> Result["Agent calls it and receives<br/>text or richer content"]
```

## Install

```sh
npm install tiny-stdio-mcp-server
```

## Quick start

Tool concurrency, queued tool calls, active requests, and tool execution time are
unlimited unless the caller sets `maxConcurrentToolCalls`, `maxQueuedToolCalls`,
`maxActiveRequests`, or `toolCallTimeoutMs`. Numeric values opt into limits;
`maxQueuedToolCalls: 0` rejects calls that would need to wait for capacity.

```ts
import { createServer, defineSchema } from "tiny-stdio-mcp-server";

const schema = defineSchema({
  text: { type: "string", description: "Text to reverse" }
});

createServer({ name: "my-server", version: "1.0.0" })
  .tool("reverse", "Reverse a string", schema, ({ text }) => {
    return text.split("").reverse().join("");
  })
  .listen();
```

Run it:

```sh
node my-server.js
```

Any MCP client (Claude Code, Codex, etc.) can connect to it over stdio.

## Content helpers

Tool handlers can return rich content beyond plain text.

### Images

```ts
import { Image } from "tiny-stdio-mcp-server";

server.tool("screenshot", "Take a screenshot", schema, async () => {
  return Image.fromBase64(base64Data, "image/png");
  // or: await Image.fromUrl("https://example.com/image.png", { maxBytes: 2 * 1024 * 1024 })
  // or: Image.fromBytes(uint8Array)
});
```

Supported formats: PNG, JPEG, GIF, WebP.

### Audio

```ts
import { Audio } from "tiny-stdio-mcp-server";

server.tool("speak", "Text to speech", schema, async () => {
  return Audio.fromBase64(base64Data, "audio/mpeg");
  // or: await Audio.fromUrl("https://example.com/audio.mp3", { maxBytes: 2 * 1024 * 1024 })
  // or: Audio.fromBytes(uint8Array, "mp3")
});
```

Supported formats: MP3, WAV, OGG, M4A.

Remote helpers (`Image.fromUrl`, `Audio.fromUrl`, and `File.fromUrl`) cap downloads at
`DEFAULT_FROM_URL_MAX_BYTES` (5 MiB). Pass `{ maxBytes }` to set a positive integer byte limit per
call; responses that exceed the limit are rejected before being converted to content blocks.

### Files

```ts
import { File } from "tiny-stdio-mcp-server";

server.tool("export", "Export data", schema, async () => {
  return File.fromText(csvContent, "text/csv");
  // or: File.fromBytes(uint8Array, "application/pdf")
  // or: await File.fromUrl("https://example.com/report.pdf", { maxBytes: 2 * 1024 * 1024 })
});
```

### Mixed content

Return arrays to send multiple content blocks:

```ts
server.tool("analyze", "Analyze image", schema, async () => {
  const image = await Image.fromUrl(url);
  return [image, "Analysis complete: found 3 objects"];
});
```

## Protocol-only hosts

Import `createProtocolServer` and `defineSchema` from
`tiny-stdio-mcp-server/core` when your host supplies its own transport. This
entry point loads no Node stdio modules. Use `createMessageSession()` for an
isolated request lifecycle and close it when the transport completes. The
`handleMessage` context accepts `localContext` for host-owned state; tool
handlers receive it separately from client parameters and metadata. Use the
ordinary root `createServer` export for `listen()` or `connect()`; the core
entry point does not provide a stdio runtime.

## License

MIT
