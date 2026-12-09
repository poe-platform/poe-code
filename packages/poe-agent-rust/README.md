# Poe Agent Rust

Build agents and reusable conversation sessions with an independent Rust core and no npm runtime dependencies. Providers register through plugins; matching runs in order and stops at the first supported model.

`geminiPlugin({ apiKey, baseUrl, reasoningEffort: "high" })` connects this Rust runtime to Gemini's native API. Its fetch-based provider is shared with `@poe-code/poe-agent`, preserving tool-call signatures, images and thinking-token usage. Use the `gemini` plugin name in configuration and set `baseUrl` to route through a proxy.

- Collect provider registrations and report name collisions with both contributors.
- Preserve provider/callback identity and opaque plugin options.
- Wrap support-check failures with the model, provider names and original cause.
- Validate tool names with an ASCII scanner, without a regular-expression engine.
- Register frozen tool snapshots and select model-visible tools by skill/namespace.
- Save/load conversation records with Rust role/content validation and injectable storage.
- Run immutable builders, stream events and acknowledge caller-controlled tool intents.
- Resume, navigate and fork conversations through memory or JSONL sessions.
- Delegate fresh or forked Poe tasks asynchronously; results wake the parent through follow-ups.

```typescript
import { collectProviders, resolveProvider } from "@poe-code/poe-agent-rust";

const providers = collectProviders(plugins);
const provider = resolveProvider(providers, "openai/gpt-5");
const model = await provider.createModel("openai/gpt-5", context);
```

This private experimental package provides additive agent builders, session adapters and runtime foundations. Existing consumers retain `@poe-code/poe-agent`. Shipped declarations describe supported APIs and their structural contracts only. Native artifact checks currently cover macOS arm64; additional platforms and Python bindings remain pending. Small Node-to-Rust calls can be slower than the original TypeScript implementation.

```typescript
import { createAgentSessionStore } from "@poe-code/poe-agent-rust";

const store = createAgentSessionStore();
await store.save(session);
const restored = await store.load(session.threadId);
```

Conversation records live under `~/.poe-code/sessions` by default. Set `homeDir` or inject a native `FuseFileSystem` as `fs` to choose storage. Injected cores remain owned by the caller; default host cores close after each operation, or on disposal for JSONL stores. Loaded records require version 1, conversation metadata and supported message/tool-result content. Missing records return `undefined`; unsafe thread paths, invalid messages and unsupported versions are rejected. Session files use the Rust parser's uncapped byte, nesting-depth and value-count defaults. Saving uses standard JavaScript serialization and keeps its hook/error behavior.

Use `createMemorySessionStore(id)` for isolated entry snapshots, or `await createJsonlSessionStore(id, directory, { fs })` for ordered persistent history. Replay preserves valid records and ignores an incomplete final JSON line; malformed complete lines and invalid entries report context. A failed append also rejects subsequent writes, replay and disposal. Memory-store disposal releases entries and permits reuse. JSONL records and memory snapshots use the same uncapped parser defaults; deeply nested valid final records are preserved with or without a trailing newline.

`ToolRegistry` registers tools, resolves names, lists all tools and selects active tools. Model tools are always visible; internal tools remain hidden; skill tools use exact names or dot/underscore namespace selectors. Invocations preserve synchronous results, promises, streaming generators and original failure causes. Registry copies share normalized snapshots within the same implementation. Like the original private-field registry, `copyFrom` does not accept registries from a different implementation.

`createResolvedAgentConfig` snapshots and freezes plugin configuration while
retaining callbacks. Tool input schemas receive independent recursive copies.
MCP server snapshots own argument/environment values. `resolvePluginSetupOrder`
normalizes both dependency aliases, rejects duplicate/unknown/self/cyclic
dependencies and keeps stable order. Its Rust planner uses iterative frames;
JavaScript getters are evaluated only when the corresponding plugin is visited.
The immutable builder uses these snapshots and the owned execution runtime.

`runPluginSetup(plugins, context)` registers tools, prompt transforms and hooks
before each plugin's setup callback, then waits for queued MCP discovery. Completed
plugins dispose in reverse order. Setup, discovery and disposal failures retain
their causes, including multiple concurrent failures.

`PluginApiImpl` adds and looks up tools and discovers stdio MCP servers. Discovered
tools use server namespaces and retain multimodal content, tool signals and
structured errors. Discovery rejects repeated cursors and continuations beyond
128 pages. The Rust MCP client and OAuth implementation are embedded in the same
addon, with no npm runtime dependencies. Node supplies subprocesses, streams and
plugin callbacks. The public builder and session adapters use the same owned discovery path.

`createFileAwarenessTracker(cwd)` records normalized file reads and writes in
ordered, deduplicated Rust sets. Snapshots return independent JavaScript Sets.
`recordToolFileAwareness` recognizes `read_file`, `write_file` and `edit`,
ignoring missing/blank paths and other tools without changing their arguments.

`HookRegistry` runs all callbacks in registration order and returns the first
defined decision, including callbacks added during a run. Hook decisions support
blocking, argument rewrites, result patches, input transforms/handled responses,
event-specific skipping and abort disposal. Context factories preserve caller
references. Abort errors retain disposal causes; legacy rejection warns once.
Rust owns callback ordering and staged decision policy, while Node executes
callbacks, property effects and disposal. `copyFrom` accepts registries from the
same implementation, matching the original private-field restriction.

`PromptRegistry` compiles sequential prompt transforms while retaining opaque
metadata, extension properties and callbacks. The supplied user prompt is restored
after every transform. Registrations made during compilation are included; copies
share callbacks within the same implementation. Rust owns live callback ordering
and Node retains callback execution and object spread effects.

`createRunContext` supplies isolated tools, prompts, hooks, conversation/session
state, file awareness and child-run tracking. Disposal aborts the context and runs
cleanup callbacks in reverse order, logs failures and retries only failed callbacks.
Concurrent disposal calls share the ongoing attempt; successful disposal is
idempotent. Public collections retain their normal JavaScript mutation behavior.
Rust owns disposal ordering and failed-hook retirement. Successful callback
references are released after each completed attempt, including failed attempts.

Structured tool-result helpers preserve text, image and error parts, array identity,
and host serialization/fallback behavior. Rust validates fields in observable
short-circuit order, including changing/inherited getters, and formats image
labels without changing UTF-16. Sparse arrays follow JavaScript array traversal.
These small binding calls remain slower than TypeScript in current benchmarks.

`collectBranch`, `findHead` and `buildMessages` reconstruct session conversations,
including tool calls/results and compaction summaries. Branches keep original entry
references and use the latest duplicate ID. Parent properties are read only on the
selected branch. Rust owns identity lookup, traversal and staged entry-kind
classification; Node retains serialization and opaque message content. Repeated
branch IDs reject as cycles, protecting against unbounded traversal. This also
rejects a changing parent getter that deliberately revisits an ID before ending.

`mapAcpEventToSessionUpdates(event)` builds ACP replay updates in Rust while
preserving opaque tool payloads. `createTranscriptWriter({ logPath, fs })` appends
one JSON line per update, creates the directory once and rejects symlink paths.
Serialization hooks and filesystem failures preserve their original causes; a
failed append or serialization permits a later write. Closing has no persistent
file handle to release and permits subsequent writes.

The runtime's model-stream collector assembles text, signed thinking, opaque
reasoning payloads and interleaved tool calls in Rust. It keeps exact raw argument
strings, emits an early intent once valid JSON arrives and preserves final usage
and stop snapshots. Superseded snapshots and parsed early-intent payloads release
their GC roots during collection. Node supplies async iteration, JSON parsing and
callbacks. The execution loop uses this collector; current per-event napi benchmarks are
slower than the TypeScript collector.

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

`AgentHost` executes plugin tools, forwards progress/text yields and dispatches
notification hooks. Forks copy tools, prompts and hooks into isolated child contexts
while tracking child runs and linking parent cancellation. `spawn(prompt)` consumes
an injected ACP client, collects text chunks and disposes the client after success
or failure. Spawn cancellation is independent of the parent, matching the original.
Rust owns invocation close admission, fork numbering, event layouts and UTF16 spawn
output. Node owns generators, clients and callbacks. Pass `createSpawnSession` in
the constructor; process/in-memory spawn factories are still being implemented.

Built-in `mcpPlugin`, `policyPlugin`, `maxIterationsPlugin`, `scratchpadPlugin`,
`skillsPlugin` and `spawnPlugin` support plugin-based runs. Policy stores the mode
at session start, checks tool metadata and calls optional tool validators. Scratchpad
notes and normalized skill definitions live in Rust, preserving UTF16 keys/values.
Skills guidance lists active definitions, tags and available tool names while Node
preserves custom iterators, getters and metadata. Spawn arguments use shared Rust
scalar validation; Node executes the injected spawn callback. Built-in configuration specs are available through `builtinPluginRegistry`.

File skills use the shared Codex-style Markdown catalog inside `<skills_instructions>`, with `## Skills`, `### Available skills`, `- name: description (file: path)` rows, and `### How to use skills` guidance. Names, descriptions and locations refresh before each request; instruction bodies and explicit-only skills stay out of the system prompt. Invalid metadata appears as diagnostics without removing valid skills. The base prompt and the choice of shell or file tools are preserved.

File skill discovery, YAML parsing and catalog rendering use `@poe-code/agent-skill-config-rust`. The JavaScript adapter supplies asynchronous filesystem calls and connects the result to the prompt hook; it does not invoke the TypeScript skills implementation.

`skillsPlugin({ directories: [".agents/skills"] })` loads user skills from `.agents/skills/<name>/SKILL.md` and system skills from `.agents/skills/.system/<name>/SKILL.md` through the agent filesystem. Each configured root is searched together with its `.system` subdirectory. Distinct skills with the same name remain visible with their own paths, matching Codex. Missing directories are skipped, repeated file paths are listed once, and symbolic-link roots or skill files are rejected. File discovery stays disabled when `directories` is omitted.

`memoryPlugin` finds the nearest project `AGENTS.md` and user memory file, expands
trusted `@` file imports and caches the load per plugin. It rejects import cycles,
escaping paths and symlinked files. Rust scans UTF16 lines/import paths and owns the
active import set; Node performs injected filesystem and canonical-path checks.

`compactionPlugin` summarizes old context after the configured threshold, preserves
ordinary system messages and recent turns, and runs pre/post compaction hooks.
Rust chooses kept/dropped entries, formats summaries and renders sorted file
awareness; Node retains summarizer callbacks and observable history mutation.
`auditLogPlugin` writes Rust-assembled JSONL tool/compaction records through injected
storage. `systemPromptPlugin` prepends the bundled prompt and `environmentPlugin`
adds working-directory and Node details. Resource loading, timestamps, serialization
and prompt spreads use Node semantics. Compaction is slower in current benchmarks.

`filesPlugin({ cwd, allowedPaths })` adds `read_file`, `edit_file`, `list_files`,
`grep` and `glob`. Reads support exact line windows and image results; edits create,
overwrite or replace text through atomic temporary files. Allowed paths and symlink
checks apply before access. Rust owns UTF16 line slicing, exact replacement/counting,
image classification and glob matching; Node retains filesystem operations, sorting,
argument effects and cancellation. Glob matching supports hidden files, globstars,
classes, POSIX classes, braces/ranges and extended groups without `fast-glob`.
Directory matches are batched into one native call. Traversal detects symlink cycles;
patterns exceeding 16,384 units, 64 nesting levels or 10,000 range alternatives reject.
`grep` requires the `rg` executable or an injected `searchContent` function.

`openaiChatCompletionsPlugin({ apiKey, baseUrl })` provides streamed text and tool
calls with verbatim tool names, image messages, reasoning fields and usage counters.
Credentials resolve from the explicit key, `POE_API_KEY`, the own credential store,
then `OPENAI_API_KEY`. The default endpoint is `https://api.poe.com/v1`.
Node fetch and Rust SSE framing/retry policy replace the SDK runtime dependency.
Rust assembles tools and maps usage/stops in batches per network read; Node preserves
request objects and exact argument-parse diagnostics. Retained tool state is limited
to 8,388,608 UTF16 units and 4,096 tool identities/indices; error bodies to 1 MiB.
The official SDK is only a development reference. The transport alone is faster in
mocked benchmarks; the full Chat provider currently fails its speed gate.

`openaiResponsesPlugin({ apiKey, baseUrl, reasoningEffort, reasoningSummary })`
adds Responses models with streamed text, tools, reasoning summaries and opaque
encrypted reasoning payloads. It uses the same owned transport and credential
precedence. Rust maintains tool aliases/arguments and maps usage and terminal
states; Node serializes messages and preserves argument-parse diagnostics. Agent
collection retries streamed `server_error` and `rate_limit_exceeded` failures within
`maxRetries` (default 2), sharing the budget with HTTP retries. Each attempt uses a
fresh collector; failed calls never execute or enter conversation history. Cancellation
interrupts retry backoff. `model.attempt.start` and `model.attempt.failed` delimit
partial events; reported usage from failed attempts is emitted once with its attempt
number, separately from successful-response usage. Include
defaults to `reasoning.encrypted_content`. Tool/alias state has the same retained
UTF16 and identity bounds; terminal output is limited to 4,096 items. Valid streams
match the official SDK in mocked comparisons and are faster in the current scoped
benchmark. Full SDK snapshot validation for malformed event ordering, universal
performance gains and complete agent-runtime compatibility remain unverified.


`shellPlugin({ cwd, allowedPaths })` adds `run_command`, `read_background` and
`kill_background`. Foreground calls stream notifications and support cancellation
and timeouts; background calls return handles that can be read, killed or disposed.
Each output stream keeps its latest 131,072 UTF16 units and reports omitted text.
Rust owns quote/operator scanning, read/edit command policy, timeout validation and
bounded output buffers. Native buffers report allocations and retirement to Node's
garbage collector. Node owns subprocesses, process-group termination, filesystem
checks and notification callbacks. Policy parsing is limited to 1,048,576 UTF16 units;
this policy check is not a general shell sandbox. Common policy cases are faster in
the current scoped benchmark; arbitrary shell syntax and all-platform process
behavior remain outside the verified coverage.


`webPlugin()` adds `search_web` and `fetch_url`. Searches flatten the first five
nonempty answers; URL fetches normalize public-host checks, enforce a 200,000 UTF16
unit body limit and return 20,000-unit pages. HTML becomes Markdown with headings,
links, lists, emphasis, images, quotes, code and named/numeric entities through the
owned Rust parser. Node retains URL parsing and fetch, and cancels pending body
readers on abort while releasing their locks/listeners. Inject `fetch` or `searchWeb`
for custom transports. HTML nesting is limited to 128 levels and individual rendered
nodes to 8,388,608 units; full HTML5 tree repair remains unimplemented. The structural
fixtures match the original converter and pass the current scoped speed check;
arbitrary malformed HTML and universal memory/performance advantages remain
unverified. The bundled named-entity data comes from Python's standard library and
includes its source license; Python bindings remain pending.


`resolvePluginsFromConfig([{ name: "shell", options: { cwd: "/project" } }])`
creates plugins in configuration order from the nine frozen built-in specs. Parsing
requires own names, preserves opaque options and reports indexed errors and
suggestions. Rust tracks duplicate names and calculates UTF16 edit distances with
linear auxiliary memory; Node executes factories and locale-sensitive tie sorting.
The current benchmark is faster for long unknown names and slower for ordinary
small configurations. Existing consumers and defaults remain unchanged.


```typescript
import { agent, openaiResponsesPlugin } from "@poe-code/poe-agent-rust";

const builder = agent().model("openai/gpt-5").use(openaiResponsesPlugin());
const result = await builder.run("Explain this project", { cwd: "/project" });
```

`agent()` creates immutable builders with `model`, `use`, `tools`, `mcp`, `run`,
`stream` and `acp`. Inject `acpModel` for custom providers. ACP sessions expose
caller acknowledgements; duplicate/unknown acknowledgements reject and abort
retires pending callbacks. Rust owns pending intent identity and insertion order;
Node retains callback/results, provider creation, transcript I/O and run effects.
Pending acknowledgements are limited to 4,096 intents and 1,048,576 aggregate UTF16
identity units. Small injected-model tool runs are slower than the TypeScript
reference in the current complete-builder benchmark.

`await createAgentSession({ model, plugins, persist })` creates reusable sessions
with history, tree snapshots, navigation and forks. Input controls match TypeScript: `sendMessage(text, { mode: "interrupt" | "follow-up" | "queue" })`, with queue as the default. `cancel()` stops active and queued messages. Providers receive an abort signal; cancellation also drops the stream and ignores late output. Without `plugins` or
`pluginsConfig`, the default Responses, Chat, system-prompt, files, shell and web
plugins are owned implementations. Omit `persist` for in-memory history or supply
`{ directory }` for JSONL persistence. Child sessions use the embedded owned ACP
client; `createProcessSpawnSession` supports external ACP executables and
`createInMemorySpawnSession` supports an injected session factory. The in-memory
transport rejects work after disposal, retires late session creations, awaits
notification callbacks and reports cleanup failures through its closed result.
These lifecycle protections are stronger than the current original adapter.
Wider process/platform and performance acceptance remain incomplete.


`gitContextPlugin(cwd)` adds current Git status and the last five commits to the
system prompt, preserving other prompt fields. Failed commands contribute empty
sections. It uses the owned Rust subprocess runner in the same addon; Rust joins
coerced sections with exact UTF16 and an 8,388,608-unit output bound. The public
package now exposes every runtime export from the original agent, and its public
function signatures pass bidirectional reference checks. This export checkpoint
does not complete wider dependency, platform or performance acceptance.
