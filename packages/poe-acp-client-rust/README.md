# Poe ACP Client Rust

Connect a native-backed application to an ACP agent and show what it is doing as the turn runs. These private Rust bindings manage session requests, prompt updates, protocol events, and run reports while the host supplies its interactions and capabilities.

Use them for a dashboard or integration that needs tools, permissions, and usage as structured events instead of terminal text. The owned subprocess has explicit disposal, and the current native compatibility limits are documented below.

```mermaid
flowchart LR
    Need["Application opens an ACP agent session"] --> Work["Send prompts and process streamed updates"]
    Work --> Result["Display tool activity and<br/>retain a run report"]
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
