# Poe ACP Client Rust

Connect to Agent Client Protocol sessions and consume their updates. Use the transport, client, event parsers, and report utilities to build an agent integration. This private Rust implementation exposes native bindings; its supported surface and host requirements are described below.

```mermaid
flowchart LR
    Input["ACP agent connection"] --> Work["Session and prompt in Rust"]
    Work --> Output["Messages, tools, and run report"]
```

## What you can do

- Initialize, authenticate, create or load sessions, and stream prompt updates.
- Handle permissions, files, terminals, and extension methods.
- Parse ACP messages, summarize tool calls and usage, and save redacted run reports.
- Dispose owned subprocesses with bounded stderr and escalating shutdown.

## Get started

```typescript
import { AcpClient } from "@poe-code/poe-acp-client-rust";

const client = new AcpClient({ command: "my-acp-agent", autoApprove: true });
try {
  await client.initialize();
  const { sessionId } = await client.newSession(process.cwd(), []);
  const turn = client.prompt(sessionId, [{ type: "text", text: "Explain this project" }]);
  for await (const notification of turn) {
    console.log(notification.params.update);
  }
  console.log(await turn.response);
} finally {
  await client.dispose();
}
```

## Usage notes

Structural notification accessors are rejected without invocation. Opaque tool payloads and metadata stay in the host, so streamed updates preserve object identity without requiring those payloads to be JSON serializable. Incoming frames are limited to 8 Mi UTF-16 units; stderr retains the last 65,536 units. Prompt queues retain unread updates until consumed, matching the original client, and are not bounded by a configured queue limit.

This package is private and experimental. Existing consumers continue to use the original implementation. Current native artifact checks cover macOS arm64; other platform artifacts, Python bindings and broad performance acceptance remain pending. Rust does not guarantee faster execution or lower memory use at the Node boundary.
