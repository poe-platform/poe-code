# Safe Playwright

Give browser commands a consistent session lifecycle even when your application changes browser hosts. Safe Playwright coordinates acquisition, actions, limits, and cleanup through an adapter supplied by the host.

Use it beneath an agent browser interface that needs to manage tabs and collect artifacts. The controller provides the shared behavior, while the adapter keeps the actual browser connection and authority in your application.

```mermaid
flowchart LR
    Need["Agent requests an action in a<br/>named browser session"] --> Work["Controller coordinates tabs,<br/>actions, and limits"]
    Work --> Result["Result and artifacts;<br/>session available for follow-up"]
```

## Get started

The host supplies a browser adapter; the controller does not acquire browser access implicitly.

```ts
import { createPlaywrightController } from "poe-code/safe-playwright";
import type { PlaywrightAdapter } from "poe-code/safe-playwright/adapter";

declare const adapter: PlaywrightAdapter;
const controller = createPlaywrightController({
  adapter,
  limits: { maxSessions: 2, actionTimeoutMs: 30_000 }
});
```

See the [controller contract](CONTRACT.md) for invocation and lifecycle operations.

## Configuration

`createPlaywrightController({ adapter, limits })` requires a host-owned `adapter`.
`createPlaywrightAdapter(sources)` accepts a map of `chromium`, `firefox` and
`webkit` sources. Each source supplies `acquireBrowser(options)` and optional
`headed` support; acquired resources supply a browser and `release()`.

Browser resources and action duration are unlimited by default. Each optional controller limit must be a positive safe integer and is retained on creation:

| Option                    |   Default |
| ------------------------- | --------: |
| `limits.maxSessions`      | Unlimited |
| `limits.actionTimeoutMs`  | Unlimited |
| `limits.maxTabs`          | Unlimited |
| `limits.maxSnapshotRefs`  | Unlimited |
| `limits.maxArtifactBytes` | Unlimited |

Explicit `Infinity` also disables each limit; `actionTimeoutMs: 0` disables the action timeout.

Snapshot bytes are unlimited by default. Set `limits.maxSnapshotBytes` to enforce an explicit UTF-8 output budget; a limit refusal leaves the healthy browser session usable.

`billing` is unsupported and rejected. Invocations provide `args`, `env`, `signal`,
`write(text)` and optional `writeArtifact(bytes, filename)` and `registerCleanup`.
Hosts can attach an existing lease with `restoreSession({ name, acquire, expiresAt, idleTimeoutMs })`
and inspect its selected page with `inspectSessions()`. `bindSessionPage({ name, context, page })`
returns a binding only for that exact live selected page. Its `run(async ({ signal, check }) => ...)`
serializes host work with session commands and rejects page or lease loss. Native dialogs yield
only the command queue, allowing `dialog-accept [text]` or `dialog-dismiss` to handle them.
Idle expiry pauses during queued work and gets a fresh deadline when the queue yields and
when the callback completes; abandoned modal work can still expire. `upload <filename>`
handles a yielded file chooser using the invocation’s injected `readArtifact(filename, maxBytes)`
reader, bounded by `limits.maxArtifactBytes`; it never reads host files implicitly.

Hosts must dispose the controller and retain responsibility for browser ownership.

## Environment variables

`PLAYWRIGHT_CLI_SESSION` selects the session from the invocation's exported
environment when `--session` or `-s` is absent. The default session is `default`.
The controller does not read the host environment.
