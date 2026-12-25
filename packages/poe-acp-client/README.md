# Poe ACP Client

Build an agent interface that can show progress, request permissions, and continue a session through the Agent Client Protocol. Poe ACP Client manages the connection and turns session updates into events your application can consume.

Use it for a live coding UI or an integration with an ACP-speaking agent. You can react to messages and tool activity as they arrive instead of waiting for a final block of output, while the host retains control of file, terminal, and approval capabilities.

```mermaid
flowchart LR
    Need["Your UI sends a prompt to an ACP session"] --> Work["Receive messages, tools, and<br/>permission requests"]
    Work --> Result["Update the UI and keep the<br/>session for follow-up"]
```

## Usage

```ts
import { AcpClient, AcpTransport, parseSessionUpdate } from "@poe-code/poe-acp-client";

const update = parseSessionUpdate({
  sessionUpdate: "agent_message_chunk",
  content: { type: "text", text: "done" }
});
```

## API

- `AcpClient`: high-level ACP client.
- `AcpTransport`: process or injected transport wrapper.
- `JsonRpcMessageLayer`: request/response/notification message layer.
- JSON-RPC helpers: `parseJsonRpcMessage`, `serializeJsonRpcMessage`, and `createJsonRpcErrorResponse`.
- Session-update helpers: `parseSessionUpdate` and `formatSessionUpdate`.
- Stream helpers for messages, usage, tool-call summaries, and legacy event mapping.
- Run-report helpers: `generateRunReportFromSessionUpdateStream`, `formatRunReportSummary`, and `saveRunReport`.
- ACP protocol types and error-code helpers.

## Validation

ACP helpers validate protocol boundaries before forwarding data to callers:

- JSON-RPC request ids must be finite integer ids.
- Present JSON-RPC params must be an object or array. Malformed requests receive an error before handler dispatch; malformed notifications are ignored.
- Filesystem and terminal handler responses must match the declared ACP shapes.
- Prompt responses must use supported stop reasons: `completed`, `end_turn`, `cancelled`, or `max_tokens`.
- Run-report generation rejects blank run ids, malformed timestamps, invalid exit statuses, and impossible usage counters.

## Config Options

This package does not load a config file. Runtime behavior is controlled by
constructor and function options such as transport process options, injected
transport hooks, request handlers, filesystem handlers, terminal handlers, and
run-report save options.

## Environment Variables

This package does not read or expose environment variables.

For Workers without Node compatibility, import `AcpClient` from `@poe-code/poe-acp-client/client` and pass an injected `transport`. Process spawning remains a host capability. Install the public `@poe-platform/safe-fs` peer alongside this package; the Worker entrypoint shares its path helpers with your filesystem runtime.
