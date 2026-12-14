# Poe Agent

Compose a coding agent from the capabilities your application needs. Add models, file tools, shell access, web tools, memory, skills, or MCP through plugins around a shared conversation runtime.

```mermaid
flowchart LR
    Input["Prompt and plugins"] --> Work["Agent conversation"]
    Work --> Output["Tool actions and answer"]
```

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

## API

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

## Environment Variables

This package reads:

- `POE_AUTH_BACKEND` — passed to `auth-store` when resolving stored Poe credentials

Notes:

- `apiKey` run options take precedence over stored credentials.
- If `apiKey` is omitted, the runtime falls back to the credentials stored by `poe-code login`.
- `@poe-code/poe-agent` does not read `POE_API_KEY` directly.
