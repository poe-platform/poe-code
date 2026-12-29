# Toolcraft

Make the same tool available to people in a terminal, agents over MCP, and application code through a typed SDK. Toolcraft builds all three interfaces from one command definition, so adding a parameter does not mean updating three separate adapters.

Use it when an internal script has become useful enough to share across workflows. Keep the handler you want to run, describe its inputs and result, and let each caller use the interface that fits their task.

| What you need                                 | What Toolcraft saves you                                    |
| --------------------------------------------- | ----------------------------------------------------------- |
| A terminal command and an agent tool          | Rewriting the same operation for CLI and MCP callers        |
| Inputs that stay consistent across interfaces | Maintaining separate parameter schemas and validation rules |
| A tool your application can call directly     | Spawning your own CLI and parsing its output                |
| Discoverable commands                         | Writing separate argument help and tool descriptions        |

```mermaid
flowchart LR
    Definition["One handler and input schema"] --> CLI["People: terminal commands and help"]
    Definition --> MCP["Agents: discover and call tools over MCP"]
    Definition --> SDK["Applications: typed in-process calls"]
```

## Install

```sh
npm install toolcraft
```

`toolcraft-schema` is a dependency and its `S` builders are re-exported from `toolcraft`. Requires Node.js >= 18.18.

## Hello world

```ts
// src/commands/greet.ts
import { defineCommand, S } from "toolcraft";

export const greet = defineCommand({
  name: "greet",
  description: "Say hello",
  params: S.Object({
    name: S.String({ description: "Who to greet" }),
    loud: S.Optional(S.Boolean({ default: false }))
  }),
  result: S.Object({
    message: S.String()
  }),
  handler: async ({ params }) => {
    const message = `Hello, ${params.name}`;
    return { message: params.loud ? message.toUpperCase() : message };
  }
});
```

```ts
// src/root.ts
import { defineGroup } from "toolcraft";
import { greet } from "./commands/greet.js";

export const root = defineGroup({
  name: "mytool",
  children: [greet]
});
```

```ts
#!/usr/bin/env node
// src/bin.ts
import { runCLI } from "toolcraft/cli";
import { root } from "./root.js";

await runCLI(root, { version: "0.1.0" });
```

```sh
mytool greet --name world
mytool greet --name world --loud
mytool greet --help
```

Pass `controls: { output: true }` to `runCLI` to let callers select a result format with `--output json`.

## One binary, three runtimes

Most consumers ship one bin and dispatch on the first argv:

```ts
#!/usr/bin/env node
// src/bin.ts
import { runCLI } from "toolcraft/cli";
import { runMCP } from "toolcraft/mcp";
import { root } from "./root.js";

const mode = process.argv[2];

if (mode === "mcp") {
  await runMCP(root, { name: "mytool", version: "0.1.0" });
} else {
  await runCLI(root, { version: "0.1.0" });
}
```

```sh
mytool greet --name world      # CLI
mytool mcp                     # MCP stdio server (Claude Desktop, etc.)
```

The SDK is a separate import for in-process callers — your library code, tests, other packages:

```ts
import { createSDK } from "toolcraft/sdk";
import { root } from "mytool/root";

const sdk = createSDK(root);
const { message } = await sdk.greet({ name: "world", loud: true });
```

The same `root` flows into all three. No duplication.

For a hosted MCP, use `createHTTPMCPServer` from `toolcraft/http`. Pass server `instructions` and command `_meta` such as `openai/fileParams` without writing transport adapters. `requestServices(context)` and `requestFs(context)` resolve authenticated services and filesystems per request. Key application state by the verified `context.auth.subject` when it should survive HTTP reconnects. A configured `requestFs` never falls back to disk. Application code owns state limits and disposal. Additional `requestHandler` routes run after hosted OAuth routes and must enforce their own authorization.

`hostedOAuth` from `toolcraft/http/hosted-oauth` uses stateless HTTP by default. Set `advanced: { stateful: true }` for session-scoped notifications. Application state can persist across requests with either transport mode. `SQLiteHostedOAuthStorage` from `toolcraft/http/sqlite` provides durable OAuth records, encrypted provider credentials, serialized credential updates and stable signing keys for one Node 22.13+ process. Supply a persistent `filename` and a 32-byte `key` from your secret store, retain that key across restarts, and call `close()` on shutdown. It is not shared storage for multiple processes.

## Secrets

Declare env-backed secrets on a command or group. Toolcraft reads `process.env` at command-run time and passes the values to the handler:

```ts
const deploy = defineCommand({
  name: "deploy",
  params: S.Object({ service: S.String() }),
  secrets: {
    apiKey: { env: "DEPLOY_API_KEY", description: "Required for /deploy endpoint" },
    debugToken: { env: "DEPLOY_DEBUG", optional: true }
  },
  handler: async ({ params, secrets }) => {
    // secrets.apiKey: string
    // secrets.debugToken: string | undefined
  }
});
```

Required secrets that aren't set produce a `UserError` with the env var name and description before the handler runs. Declaring `secrets` on a group cascades them down — a group-level `apiKey` is visible inside every descendant handler with full type inference.

## Preconditions (`requires`)

```ts
defineCommand({
  // ...
  requires: {
    auth: true, // fails if POE_API_KEY (or runner-specified env) is missing
    apiVersion: ">=1.2.0", // fails if runner reports older apiVersion
    check: async (ctx) => ({
      // arbitrary async gate
      ok: ctx.fs.exists("READY") === true,
      message: "READY marker missing, refusing to run"
    })
  }
});
```

Runners pass `{ apiVersion }` to `runCLI` / `runMCP` / `createSDK` to populate the `apiVersion` check. Group-level `requires.check` runs before the child's; both must pass.

## Use a library inside Safe Bash

Install `toolcraft`, `@poe-platform/safe-bash` and `@poe-platform/safe-fs` in the application that owns the shell. Toolcraft and Poe use the same SafeFS provider and public types.

```ts
import { createMemoryFuseFileSystem } from "@poe-platform/safe-fs/core";
import { Shell } from "@poe-platform/safe-bash";
import { toolcraftCommands, toolcraftDefaults } from "toolcraft/safe-bash";

const shell = new Shell({ fs: createMemoryFuseFileSystem(), env: {} });
shell.use(toolcraftCommands(myToolcraftLibrary));
const result = await shell.exec("tools list-users --limit 10 --output json");
await shell.dispose();
```

Each root name, its kebab-case spelling and aliases become virtual commands. Nested groups, command aliases,
default commands, positional arguments, schema defaults, scalar/enum/array/object/
record/union inputs and CLI scope filtering reuse Toolcraft's CLI parser. Hidden
commands are excluded from this surface. Standalone CLI behavior remains unchanged.
No CLI subprocess or per-tool adapter is needed.

Handlers use disk by default, or an injected `HandlerFs`. Text `readFile` is unchanged and `writeFile` accepts text or bytes. Optional `readBytes`, `mkdir`, and `rm` capabilities support binary files and directories in disk and safe-bash adapters. Check a capability before using it with a custom text-only adapter. The shell bridge uses the invocation's virtual filesystem and cwd, without mounting the host disk.

Configure services or declared parameter defaults once for the library:

```ts
shell.use(
  toolcraftCommands(myToolcraftLibrary, {
    services: { baseUrl: "https://api.example.com", api: existingApiClient },
    defaults: toolcraftDefaults(myToolcraftLibrary, {
      "users/list_users": { limit: 25 }
    }),
    version: "1.0.0"
  })
);
```

The `toolcraftDefaults` helper infers declaration paths and parameter types from
`defineGroup`/`defineCommand` metadata; keep child arrays as tuples (`as const`) for
precise inference. Runtime defaults also accept a record. Paths use original
names, separated by `/`, relative to a single root; arrays of roots require the
root name prefix. Aliases share the same defaults. Unknown paths/parameters and
invalid values fail at registration. Schema defaults come first, then plugin
defaults, then explicit argv (including false, zero, empty strings and null).
Arrays and objects replace the lower-priority value as a whole. Defaults are
snapshotted, and resolved parameters are validated before requirements and approvals.
Service objects retain their client identities and cannot override runtime fields.

`createToolcraftCommandExecutor(library, options).execute(argv, invocation)` is the
same public execution contract without plugin registration. A single-root executor
accepts arguments after the root command; a multiple-root executor expects the root
name/alias as its first token. `ToolcraftInvocation` supplies async byte sinks,
stdin, cancellation, native FUSE filesystem/cwd, explicit environment, services and
optional authorized fetch/human-in-loop capabilities. The result is `{ exitCode }`.
Help/version/results use stdout; errors and diagnostics use stderr. Both sinks are
awaited, and streaming commands wait for writes before consuming the next event.
Cancellation preserves the abort reason and closes the active iterator. A sink
failure propagates to the shell, including its output budget failures. The plugin
never sets host exit status, installs host signal listeners or prompts host stdin.
`confirm` commands require explicit `--yes`; wire approval policy with the optional
`humanInLoop` runtime. `controls` configures existing output formats and log controls.

## Errors

Throw `UserError` for expected, user-facing failures. The CLI prints the message without a stack trace and sets exit code 1; MCP and SDK surface the message as the error body. Usage mistakes include a pointer to the relevant command help. Any other thrown error is treated as unexpected and shows a trimmed stack with `--debug`; use `--debug=raw` to include framework and runtime frames.

HTTP-style errors with request/response context print the request, status, and a concise summary by default. The summary extracts common fields such as error code, message, request id, retry-after, hints, and field errors when they are present, then falls back to a response-body snippet. `--verbose` or `--debug` prints headers and the full request/response bodies, with authorization headers redacted.

Enable structured error reports with `errorReports: true`, `errorReports: { dir }`, or `TOOLCRAFT_ERROR_REPORTS=1`. Reports are written under `.toolcraft/errors` by default, include argv, parsed params, resolved secret presence, structured error fields, stack/cause chains, and HTTP transcripts, and redact declared secrets plus parameter names that look sensitive.
