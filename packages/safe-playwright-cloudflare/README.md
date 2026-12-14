# Cloudflare Browser Automation

Run an agent's browser tasks in Cloudflare Browser Run from the same Safe Bash command interface. This adapter connects browsing, screenshots, uploads, and supported browser code to a browser session supplied by your Worker.

Use it when a hosted automation needs a browser without managing a local browser process. The Worker supplies the Browser Run binding, ownership key, and optional code loader; the adapter handles the session and artifact integration described below.

```mermaid
flowchart LR
    Need["Agent requests a browser action in Safe Bash"] --> Work["Worker adapter uses its Browser Run binding"]
    Work --> Result["Return page information,<br/>screenshots, or other<br/>artifacts"]
```

## Get started

```ts
import { createPlaywrightCli } from "@poe-platform/safe-bash/playwright";
import { createCloudflarePlaywrightAdapter } from "@poe-platform/safe-playwright-cloudflare";

const adapter = createCloudflarePlaywrightAdapter(
  env.BROWSER,
  undefined,
  { ownerId: authenticatedOwnerKey, loader: env.BROWSER_RUN_CODE_LOADER },
  { maxStorageBytes: 2 * 1024 * 1024 }
);
const cli = createPlaywrightCli({ adapter, limits: { maxSessions: 2, maxTabs: 8 } });
```

```ts
import {
  parseBrowserProfile,
  checkpointBrowserProfile,
  restoreBrowserProfile
} from "@poe-platform/safe-bash/playwright";

const limits = {}; // Optional: set maxBytes, maxTabs, or maxTraversalBytes.
const persistence = {
  async restore({ name, signal }) {
    const bytes = await hostProfiles.load(name, signal);
    if (!bytes) return;
    const profile = parseBrowserProfile(bytes, limits);
    // The host checks expiry and whether this profile is resumable.
    return restoreBrowserProfile({ adapter, profile, limits, name, signal });
  },
  async checkpoint(session, signal) {
    const bytes = await checkpointBrowserProfile(session, limits, signal);
    await hostProfiles.save(session.name, bytes, signal);
  },
  async delete(name, signal) {
    await hostProfiles.remove(name, signal);
  }
};
const persistentCli = createPlaywrightCli({ adapter, persistence });
```

## Usage notes

Provide a Browser Run binding and select the `workerd` export to run without
`nodejs_compat`, including binary uploads. Both export routes use the same
qualified portable provider.
The adapter requires Cloudflare Workers runtime APIs.
Install exactly `@cloudflare/playwright@1.3.6` for provider TypeScript declarations.
Supply a Worker Loader binding for `run-code`. The public
types target Worker projects using TypeScript's `Bundler` module resolution and
Cloudflare Workers types. `run-code` reports an unavailable binding if no loader
is supplied; other browser commands remain available.
Pass a function accepting `page`, for example
`playwright-cli run-code 'async (page) => { return await page.title(); }'`, or
bare statements such as `playwright-cli run-code 'await page.reload(); return await page.title();'`.
Both forms also work with `--filename`. Statements run inside an async function
with `page` available; use `return` to report a result. Syntax selection happens
before browser access, so runtime errors never retry a script.
Native page and context state transfers impose no default byte, page-count, or
init-script-count cap. Script registrations survive reconnection and user-code
errors; explicitly configured result and portable profile budgets still apply.
Compilation syntax errors retain their original detail and include this example;
corrected code can run in the same session.
Worker `run-code` imposes no default source, result, page, context, execution-time,
CPU, or subrequest ceiling. Limits supplied by the host still apply; individual
omitted limits stay unlimited. Results have no implicit JSON size, nesting,
container, entry, allocation, or parsing-time limits. A configured output byte
budget is checked before host parsing, and cancellation is checked before and
after parsing. Invalid JSON still fails syntax validation. Cloudflare's own
platform constraints continue to apply.

Browser cleanup and storage preparation have no local deadline by default.
The fourth argument accepts `resourceLimits: { releaseTimeoutMs: 5000,
storageTimeoutMs: 10000 }` to opt into deadlines; both accept `Infinity`.
Cloudflare's own session lifetime constraints still apply.
Owned browser release errors name failed cleanup phases and phases still pending
at an explicitly configured deadline. The aggregate retains the original errors; its
message contains only fixed phase names, without session IDs or protocol data.
Call release again after a failure to retry settled failed phases. Concurrent calls
share an attempt; completed cleanup is retained. A deadline does not prove pending
work stopped: retries continue waiting for it rather than replaying it. Successful
release is idempotent, and DELETE HTTP 404 counts as success because the owned
session is already absent. Other unsuccessful HTTP statuses remain errors.

An optional second argument supplies `loadState(session, signal)`. Explicit
`contextOptions.storageState`, including an empty state, overrides that callback.
The fourth argument optionally bounds storage restoration bytes; omitted limits
and explicit `Infinity` are unlimited. The bundled provider automatically supplies
its own memory-backed filesystem for trace capture. Leave `artifactFileSystem`
unset to use that filesystem; an override must access the same files written by
the provider and support retained FUSE reads (`open`, `read`, and `release`). Screenshots and PDFs
return provider bytes directly. Capture performs its file I/O through safe-fs.

Each bounded recording owns a fresh native recorder and temporary directory.
Restart and release drain admitted writes and remove only that recording's
files and stack sessions. Live call-stack snapshots use the admitted queue at
command checks instead of queuing a full rewrite for every call. Ordinary browser
traffic outside tracing has no cumulative quota. These limits bound retained
trace data, not total Worker memory: native response bodies and request metadata
can be materialized before trace admission, and serialization and compression
temporarily hold additional bounded copies. They do not establish an RSS ceiling.
The host must preserve the request-owned provider/filesystem lifetime through
production and capture; native `/tmp` is not cross-request storage.
Portable profile byte, tab, and traversal limits are independently optional and default to unlimited; `Infinity` is also accepted. Explicit positive finite limits remain enforced. Storage structure and provider limits still apply.

Large handle enumerations wait for explicitly configured private CDP transport
capacity. Queue and command-byte budgets are unlimited by default. Waiting time
counts toward configured command deadlines; queue exhaustion, timeouts, and
native cleanup errors remain visible failures.

Browser traffic, redirects, fetch/request APIs, WebSockets, and workers
remain enabled. Remote downloads report unsupported artifact retrieval through
the existing command result; CLI help is unchanged.
