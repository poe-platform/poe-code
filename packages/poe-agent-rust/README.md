# Poe Agent Rust

Assemble a native-backed agent runtime from the model providers and tools your application already owns. This private implementation supplies plugin registration, tool selection, conversation records, and execution primitives around host callbacks.

Use it when deliberately adopting the Rust runtime to build resumable conversations or delegated tasks. Provider and callback identities stay with the host, while the runtime coordinates the supported conversation and tool lifecycle described below.

```mermaid
flowchart LR
    Need["Host supplies models, tools, and a task"] --> Work["Coordinate the conversation and tool intents"]
    Work --> Result["Retain or resume the resulting agent session"]
```

## What you can do

- Collect provider registrations and report name collisions with both contributors.
- Preserve provider/callback identity and opaque plugin options.
- Wrap support-check failures with the model, provider names and original cause.
- Validate tool names with an ASCII scanner, without a regular-expression engine.
- Register frozen tool snapshots and select model-visible tools by skill/namespace.
- Save/load conversation records with Rust role/content validation and injectable storage.
- Run immutable builders, stream events and acknowledge caller-controlled tool intents.
- Resume, navigate and fork conversations through memory or JSONL sessions.
- Delegate fresh or forked Poe tasks asynchronously; results wake the parent through follow-ups.

## Get started

```typescript
import { collectProviders, resolveProvider } from "@poe-code/poe-agent-rust";

const providers = collectProviders(plugins);
const provider = resolveProvider(providers, "openai/gpt-5");
const model = await provider.createModel("openai/gpt-5", context);
```

```typescript
import { createAgentSessionStore } from "@poe-code/poe-agent-rust";

const store = createAgentSessionStore();
await store.save(session);
const restored = await store.load(session.threadId);
```

## Usage notes

This private experimental package provides additive agent builders, session adapters and runtime foundations. Existing consumers retain `@poe-code/poe-agent`. Shipped declarations describe supported APIs and their structural contracts only. Native artifact checks currently cover macOS arm64; additional platforms and Python bindings remain pending. Small Node-to-Rust calls can be slower than the original TypeScript implementation.

Conversation records live under `~/.poe-code/sessions` by default. Set `homeDir` or inject a native `FuseFileSystem` as `fs` to choose storage. Injected cores remain owned by the caller; default host cores close after each operation, or on disposal for JSONL stores. Loaded records require version 1, conversation metadata and supported message/tool-result content. Missing records return `undefined`; unsafe thread paths, invalid messages and unsupported versions are rejected. Session files use the Rust parser's uncapped byte, nesting-depth and value-count defaults. Saving uses standard JavaScript serialization and keeps its hook/error behavior.

`ToolRegistry` registers tools, resolves names, lists all tools and selects active tools. Model tools are always visible; internal tools remain hidden; skill tools use exact names or dot/underscore namespace selectors. Invocations preserve synchronous results, promises, streaming generators and original failure causes. Registry copies share normalized snapshots within the same implementation. Like the original private-field registry, `copyFrom` does not accept registries from a different implementation.

`createResolvedAgentConfig` snapshots and freezes plugin configuration while
retaining callbacks. Tool input schemas receive independent recursive copies.
MCP server snapshots own argument/environment values. `resolvePluginSetupOrder`
normalizes both dependency aliases, rejects duplicate/unknown/self/cyclic
dependencies and keeps stable order. Its Rust planner uses iterative frames;
JavaScript getters are evaluated only when the corresponding plugin is visited.
The immutable builder uses these snapshots and the owned execution runtime.

`HookRegistry` runs all callbacks in registration order and returns the first
defined decision, including callbacks added during a run. Hook decisions support
blocking, argument rewrites, result patches, input transforms/handled responses,
event-specific skipping and abort disposal. Context factories preserve caller
references. Abort errors retain disposal causes; legacy rejection warns once.
Rust owns callback ordering and staged decision policy, while Node executes
callbacks, property effects and disposal. `copyFrom` accepts registries from the
same implementation, matching the original private-field restriction.

`createRunContext` supplies isolated tools, prompts, hooks, conversation/session
state, file awareness and child-run tracking. Disposal aborts the context and runs
cleanup callbacks in reverse order, logs failures and retries only failed callbacks.
Concurrent disposal calls share the ongoing attempt; successful disposal is
idempotent. Public collections retain their normal JavaScript mutation behavior.
Rust owns disposal ordering and failed-hook retirement. Successful callback
references are released after each completed attempt, including failed attempts.

`collectBranch`, `findHead` and `buildMessages` reconstruct session conversations,
including tool calls/results and compaction summaries. Branches keep original entry
references and use the latest duplicate ID. Parent properties are read only on the
selected branch. Rust owns identity lookup, traversal and staged entry-kind
classification; Node retains serialization and opaque message content. Repeated
branch IDs reject as cycles, protecting against unbounded traversal. This also
rejects a changing parent getter that deliberately revisits an ID before ending.

`runAcpCore({ prompt, runContext, host, model })` streams one agent run. It runs
lifecycle/iteration/tool hooks, compiles prompts, calls the model, awaits host
tool acknowledgements and records assistant/tool history. It preserves multimodal
results, reasoning and raw arguments in follow-up requests. Run limits, failed
model stops and cancellation produce one terminal error. Stop hooks precede
disposal; a failed disposal can retry on the error path. Rust owns FIFO queue
admission, terminal/stop/disposal state, iteration numbering and message layouts.
Node schedules asynchronous operations and performs callback, spread, serialization
and AbortSignal effects. This remains a hybrid runtime; small mocked runs are
currently slower than TypeScript.

File skill discovery, YAML parsing and catalog rendering use `@poe-code/agent-skill-config-rust`. The JavaScript adapter supplies asynchronous filesystem calls and connects the result to the prompt hook; it does not invoke the TypeScript skills implementation.
