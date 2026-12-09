# @poe-code/poe-agent

Composable agent runtime for Poe-backed coding agents.

The runtime is plugin-first: files, shell, web, MCP, memory, policy, compaction, scratchpad, skills, and spawn are all regular plugins. The core stays focused on orchestration.

## Quick start

```ts
import {
  agent,
  compactionPlugin,
  filesPlugin,
  memoryPlugin,
  policyPlugin,
  shellPlugin,
  systemPromptPlugin,
  webPlugin
} from "@poe-code/poe-agent";

const result = await agent()
  .model("<model-id>")
  .use(systemPromptPlugin())
  .use(memoryPlugin({ cwd: process.cwd() }))
  .use(filesPlugin({ cwd: process.cwd() }))
  .use(shellPlugin({ cwd: process.cwd() }))
  .use(webPlugin())
  .use(policyPlugin({ mode: "edit" }))
  .use(compactionPlugin({ keepLastTurns: 3 }))
  .run("Fix the failing test", {
    apiKey: "<poe-api-key>",
    cwd: process.cwd()
  });

console.log(result.output);
```

The package can run in Cloudflare Workers without `nodejs_compat` when you supply a SafeFS provider and an agent model or provider. File tools, skill discovery, memory prompts, session persistence, and transcripts use the supplied provider. Host shell commands, stdio MCP transports, and local credential lookup remain host capabilities; pass an API key explicitly in Workers.

## Runtime requirements

- `grep` in a default host-backed `filesPlugin()` uses `rg` (ripgrep) on `PATH`. With an agent filesystem, it uses safe-bash’s bounded search over that provider.
- `fetch_url`, `search_web`, and Poe model calls need network access.
- `createAgentSession()` only supports stdio MCP servers.

## Public API

### `agent(options?)`

Configure filesystem access once with `agent({ fs, cwd, homeDir })`. `fs` accepts a native safe-fs `FuseFileSystem`; setup receives `api.fs`, `api.cwd`, `api.homeDir`, `api.signal`, and `api.runtime`. Tools receive the same services through `ctx.runtime`; prompt transforms and hooks receive an optional second runtime argument, and disposal receives it as its argument. These capabilities stay outside prompt metadata and transcripts.

```ts
const bot = agent({ fs: workspaceFs, cwd: "/workspace", homeDir: "/home/agent" })
  .use(memoryPlugin())
  .use(filesPlugin());
```

File reads, edits, glob, grep, memory imports, audit logs, run transcripts, and session persistence use this view. Forks and internal children inherit it; disposing an agent leaves the caller-owned provider usable. Custom filesystem paths use the provider's POSIX namespace, with `/` as the default cwd and home. Omitting `fs` opens a native host filesystem for each run and closes it after plugin disposal.

Per-plugin filesystem overrides accept a native `FuseFileSystem`. An explicitly configured agent rejects a different core; supplying the same core is accepted. Injected cores remain owned by the caller. Default host storage is closed after each plugin operation; persistent session stores close it on disposal. Atomic edits use exclusive staging and rename; failed staging is removed only when the filesystem supplies an owned cleanup receipt. Host shell commands and Git context fail explicitly with custom filesystems. External MCP servers require `trustedHost: true` on each granted server; their host access is separate from the filesystem capability. Built-in OpenAI providers require an explicit `apiKey` with custom filesystems so they cannot read host credential storage. Applications can use safe-bash with `runtime.fs` for virtual shell commands; filesystem injection does not sandbox trusted JavaScript plugins or imports.

Returns a fluent builder:

- `.model(model)`
- `.use(plugin)`
- `.mcp(...configs)`
- `.acp(prompt, options?)`
- `.run(prompt, options?)`
- `.stream(prompt, options?)`

### `createAgentSession(options?)`

Compatibility wrapper that builds a session with:

- `openaiResponsesPlugin()`
- `openaiChatCompletionsPlugin()`
- `systemPromptPlugin()`
- `filesPlugin()`
- `shellPlugin()`
- `webPlugin()`

Use the builder API when you need memory, policy, compaction, skills, scratchpad, audit logging, or custom plugins.

`geminiPlugin({ apiKey, baseUrl, reasoningEffort: "high" })` uses Gemini's native API, including tool calls, images and signed conversation history. The default URL is `https://generativelanguage.googleapis.com/v1beta`; set `baseUrl` for a proxy. Host runs can use `GEMINI_API_KEY` or `GOOGLE_API_KEY`; custom filesystems require an explicit key. Configured agents use the `gemini` plugin name. Transient HTTP rejections retry up to twice, respecting `Retry-After` and cancellation.

## Run options

`agent().acp(...)`, `.run(...)`, and `.stream(...)` accept:

- `signal?: AbortSignal`
- `resume?: Pick<RunResult, "messages">`
- `skills?: string[]`
- `activeSkills?: string[]` — legacy alias for `skills`
- `maxIterations?: number`
- `acpModel?: AcpModel`
- `apiKey?: string`
- `baseUrl?: string`
- `fetch?: typeof fetch`
- `cwd?: string`
- `baseSystemPrompt?: string`
- `createSpawnSession?: AgentHostOptions["createSpawnSession"]`
- `onPromptSubmitted?: (prompt: string) => void | Promise<void>` — internal lifecycle callback used by session adapters after prompt hooks run

## `createAgentSession()` options

- `model?: string` — required in practice
- `apiKey?: string`
- `cwd?: string`
- `allowedPaths?: string[]`
- `pluginsConfig?: Array<{ name: string; options?: unknown }>`
- `mcpServers?: Record<string, McpServerDefinition>`
- `baseUrl?: string`
- `fetch?: typeof fetch`
- `maxToolCallIterations?: number`
- `resume?: { messages: ChatMessage[] }`
- `persist?: { directory: string }` — opt-in JSONL session-entry persistence

`createAgentSession()` returns an `AgentSession`:

- `id: string`
- `sendMessage(prompt, options?)`
- `delegate(prompt, { fork?: boolean }): Promise<string>`
- `whenIdle(): Promise<void>`
- `cancel(): Promise<void>`
- `getHistory(): ChatMessage[]`
- `tree(): SessionEntry[]`
- `fork(fromEntryId): Promise<AgentSession>`
- `navigateTo(entryId): Promise<void>`
- `dispose(): Promise<void>`

`sendMessage` accepts `mode: "queue"` (default), `"follow-up"`, or `"interrupt"`. Queue waits for the whole turn; follow-up enters after inference or after the running tool batch finishes, and skips tools if the batch has not started; interrupt aborts the active work and runs the replacement before queued turns. Follow-ups resolve with the active turn’s final answer. `cancel()` stops the active turn, cancels owned delegates, and rejects queued messages. `delegate` uses the same async delivery for host callers. Normal turn completion leaves delegates running; `cancel()` and `dispose()` stop them. `whenIdle()` lets a host keep its process alive through nested delegates and their automatic follow-ups; automatic inference failures reject it. `onSessionUpdate` on session creation receives automatic turns. A queued message’s `signal` can remove that message; once it joins an active turn, aborting it cancels that turn. Calls proposed together execute concurrently, publish results independently, and all finish before the next inference. Ordinary tool errors do not cancel sibling calls. Providers and tools receive the abort signal; providers may simply close their stream. The runtime stops waiting and discards late output even if a provider ignores cancellation.

ACP sessions expose `followUp(prompt)` (false once the turn is finishing) and `cancel()`.

Completed runtime message history is available through `session.getHistory()`. Structured entry history is available through `session.tree()`. By default, SDK sessions stay in memory only; pass `persist.directory` to append entries to `<directory>/<session.id>.jsonl`.

The `poe-agent` CLI has a separate `--resume-thread-id` flow backed by `createAgentSessionStore()` JSON files under `~/.poe-code/sessions`. That CLI resume store is distinct from the SDK `persist.directory` JSONL tree store. It borrows an injected native `FuseFileSystem`; without one, each load or save opens and closes host storage.

`McpServerDefinition` supports both `stdio` and `http` at the type level, but `createAgentSession()` currently accepts only `stdio` definitions.

`pluginsConfig` resolves plugin names from the built-in registry. Supported names are:

- `openai-responses`
- `openai-chat-completions`
- `gemini`
- `system-prompt`
- `files`
- `shell`
- `web`
- `memory`
- `compaction`
- `policy`

Example:

```ts
await createAgentSession({
  model: "<model-id>",
  pluginsConfig: [
    { name: "system-prompt" },
    { name: "files", options: { allowedPaths: ["src"] } },
    { name: "memory" },
    { name: "policy", options: { mode: "read" } }
  ]
});
```

If `pluginsConfig` is omitted, `createAgentSession()` keeps the default bundle (`openai-responses`, `openai-chat-completions`, `system-prompt`, `files`, `shell`, `web`).

`mcpServers` stays separate from `pluginsConfig`; MCP servers still use the dedicated `mcpServers` option.

## Validation and tool safety

- `.run()`, `.stream()`, `.acp()`, and `AgentSession.sendMessage()` reject blank prompts before a model call starts.
- `maxIterations` and `maxToolCallIterations` must be positive safe integers.
- File and shell plugins reject empty `allowedPaths` entries during construction.
- Read-mode shell policy rejects write-capable `sed`, `awk`, and `git diff` output options while allowing read-only Git commands with directory global options.
- The fetch URL parser rejects non-HTTP(S) schemes and known non-public hostnames or address literals, including localhost and private-network addresses. This hostname check is not a claim of DNS or network isolation.
- Session stores reject malformed session ids and malformed JSONL entries with file/line context.
- Plugin tool schemas reject inherited-only or malformed argument properties before tool execution.

## Hook decisions

Most hooks return `"skip"`, `"abort"`, or `undefined`.

Tool and prompt hooks have richer typed decisions:

```ts
const plugin = {
  name: "redactor",
  hooks: {
    userPromptSubmit(ctx) {
      if (ctx.prompt.includes("secret")) {
        return { action: "transform", prompt: ctx.prompt.replace("secret", "[redacted]") };
      }
    },
    preToolUse(ctx) {
      const args = ctx.args as { path?: string };
      if (ctx.tool === "read_file" && args.path === "private.txt") {
        return { block: true, reason: "private.txt is not readable in this mode" };
      }
      if (ctx.tool === "read_file" && args.path === "alias.txt") {
        return { rewrite: { args: { path: "README.md" } } };
      }
    },
    postToolUse(ctx) {
      if (ctx.tool === "read_file") {
        return { replace: { content: String(ctx.result).replaceAll("token", "[redacted]") } };
      }
    }
  }
};
```

`userPromptSubmit` may also return `{ action: "handled", response }` to complete the turn without calling the model. Legacy `{ reject: string }` from `preToolUse` is still accepted for one migration window and is mapped to `{ block: true, reason }` with a warning.

## Built-in plugins

### `auditLogPlugin(logPath)`

Appends a JSON line after each tool call.

### `compactionPlugin(options?)`

Options:

- `threshold?: number`
- `contextWindow?: number`
- `keepLastTurns?: number`
- `summarise?(messages, awareness?): string | Promise<string>`

Defaults: `contextWindow` 200000, `threshold` 80% of `contextWindow`, `keepLastTurns` 3. When the estimated token count crosses the threshold, older context is summarized into a system message. The plugin also triggers `preCompaction` and `postCompaction` hooks. File-awareness is preserved through compaction via `readFiles` and `modifiedFiles` sets on iteration and compaction hook contexts; two-argument custom summarizers receive the same awareness snapshot.

### `environmentPlugin(cwd)`

Adds working-directory and Node-version context to the system prompt.

### `filesPlugin(options?)`

Options:

- `cwd?: string`
- `allowedPaths?: string[]`
- `fs?`
- `searchContent?`
- `globFiles?`

Tools:

- `read_file({ path, offset?, limit? })` — line-based pagination; returns an image `ToolResult` for supported image files
- `edit_file({ command, path, ... })`
  - `command: "str_replace"` supports `old_str`, `new_str`, `replace_all?`
  - `command: "create"` supports `file_text` and fails if the file exists
  - `command: "overwrite"` supports `file_text` and rewrites the full file
- `list_files({ path? })`
- `grep({ pattern, path?, glob?, output_mode?, line_numbers?, ignore_case? })`
- `glob({ pattern, path? })` — sorted by most recently modified first

### `gitContextPlugin(cwd)`

Adds `git status --short` and the last 5 commits to the system prompt.

### `maxIterationsPlugin(limit)`

Aborts the run after the configured iteration count.

### `mcpPlugin(config)`

Registers an MCP server through the normal plugin pipeline.

Config fields:

- `name: string`
- `command: string`
- `args?: string[]`
- `env?: Record<string, string>`
- `timeout?: number`
- `visibility?: "model" | "skill"`

### `memoryPlugin(options?)`

Options:

- `cwd?: string`
- `homeDir?: string`
- `fs?`

Loads memory from:

1. the nearest `AGENTS.md` found by walking up from `cwd`
2. `$HOME/.config/poe-code/AGENTS.md`

`AGENTS.md` supports `@relative/path.md` imports.

### `policyPlugin({ mode })`

Options:

- `mode: "read" | "edit" | "yolo" | (() => "read" | "edit" | "yolo")`

Policy is enforced from per-tool metadata instead of a central tool-name switch.

### `scratchpadPlugin()`

In-memory note storage:

- `write_note({ key, value })`
- `read_note({ key })`

### `shellPlugin(options?)`

Options:

- `cwd?: string`
- `allowedPaths?: string[]`
- `runCommand?`

Tools:

- `run_command({ command, cwd?, timeout?, run_in_background? })`
  - default timeout: 120 seconds
  - max timeout: 600 seconds
  - foreground runs honor `AbortSignal`
  - long-running stdout/stderr can emit `notification` hook events
- `read_background({ handle })`
- `kill_background({ handle })`

### `skillsPlugin(options)`

Options:

- `definitions?: Record<string, string[] | { tools?: string[]; tags?: string[] }>`
- `directories?: string[]` — catalog user skills at `<root>/<name>/SKILL.md` and system skills at `<root>/.system/<name>/SKILL.md` from the shared filesystem.
- `skills?: string[] | (() => string[] | undefined)`
- `toolRegistry?`

Adds active-skill guidance and metadata to the prompt. `skillsPlugin({ directories: ["/.poe-code/skills"] })` loads a catalog through `runtime.fs` and directs the agent to read each full skill before using it. It is also exported from `poe-code/agent`.

For the shared agents layout, use `skillsPlugin({ directories: [".agents/skills"] })`; both `.agents/skills/<name>/SKILL.md` and `.agents/skills/.system/<name>/SKILL.md` are loaded. Relative roots resolve against the agent's working directory. Each configured root is searched together with its `.system` subdirectory. Like Codex, distinct skills with the same name remain visible with their own paths. Missing directories are skipped, repeated file paths are listed once, and symbolic-link roots or skill files are rejected. Omitting `directories` keeps file discovery disabled.

File catalogs use Codex-style Markdown inside `<skills_instructions>`: `## Skills`, `### Available skills`, rows such as `- report: Prepare reports. (file: /skills/report/SKILL.md)`, and `### How to use skills` guidance. Names, descriptions and locations refresh before each model request, including after edits and resume. Instruction bodies stay out of the system prompt. `disable-model-invocation: true` hides a skill from the catalog while leaving its file available for an explicit request. Invalid metadata produces catalog diagnostics; valid skills remain available. Files without frontmatter retain their directory names. Catalogs preserve the base system prompt and work with ordinary shell or file tools; no shell implementation is required.

### `spawnPlugin()`

Adds async-only `spawn({ task })` and `fork({ task })`. Both return `{ id, status: "running" }` immediately. Spawn starts fresh; fork copies the current history. Completion or failure arrives as a follow-up and wakes an idle parent. No polling or wait tool is needed.

### `systemPromptPlugin()`

Prepends the bundled `SYSTEM_PROMPT.md` once.

### `webPlugin(options?)`

Options:

- `searchWeb?`
- `fetch?`

Tools:

- `search_web({ query })`
- `fetch_url({ url, offset? })` — HTTP GET only; HTML is converted to markdown and paginated in 20,000-character pages

## Hooks

`AgentPlugin` supports:

- `sessionStart`
- `userPromptSubmit`
- `preIteration`
- `postIteration`
- `preToolUse`
- `postToolUse`
- `preCompaction`
- `postCompaction`
- `notification`
- `stop`

Most hooks return `"skip"`, `"abort"`, or `undefined`. `preToolUse`, `postToolUse`, and `userPromptSubmit` use the richer contracts described in [Hook decisions](#hook-decisions). Legacy `{ reject: string }` is accepted only from `preToolUse` during the migration window.

## Tool results

Tools can return either a string or structured `ToolResult` parts:

- `{ type: "text", text }`
- `{ type: "image", mimeType, data }`
- `{ type: "error", code, message, retriable }`

This lets tools return screenshots/images and structured failures instead of only plain text.

## Configuration Options

Runtime behavior is configured through builder methods, run options, `createAgentSession()` options, and plugin options documented above. The package does not read a package-level config file; callers decide model, credentials, cwd, MCP servers, plugins, persistence, and policy at construction time.

## Environment Variables

This package reads:

- `POE_AUTH_BACKEND` — passed to `auth-store` when resolving stored Poe credentials

Notes:

- `apiKey` run options take precedence over stored credentials.
- If `apiKey` is omitted, the runtime falls back to the credentials stored by `poe-code login`.
- `@poe-code/poe-agent` does not read `POE_API_KEY` directly.
