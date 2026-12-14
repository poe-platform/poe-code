# Poe ACP Client

Connect to Agent Client Protocol sessions and consume their updates. Use the transport, client, event parsers, and report utilities to build an agent integration.

```mermaid
flowchart LR
    Input["ACP agent connection"] --> Work["Session and prompt"]
    Work --> Output["Messages, tools, and run report"]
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
