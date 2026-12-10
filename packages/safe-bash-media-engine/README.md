# media-cli

JavaScript frontends for FFmpeg, ffprobe and ImageMagick, with explicit bindings
to remote native execution. This workspace is private and is not a separately
published npm package. The public poe-code facades support the shell adapter
and portable engine; server APIs are available only under Node conditions.

```ts
import { createMemoryFuseFileSystem } from "@poe-platform/safe-fs/core";
import { Shell } from 'poe-code/safe-bash';
import { createRemoteMediaCommands } from 'poe-code/safe-bash/commands/media';

const shell = new Shell({ fs: createMemoryFuseFileSystem(), env: {} });
shell.use(createRemoteMediaCommands(remoteSettings));
try {
  const result = await shell.exec('ffprobe -version');
  console.log(result.stdout);
} finally {
  await shell.dispose();
}
```

`remoteSettings` must identify an authenticated HTTPS service, pinned native build
and admitted namespace. The host owns native isolation and filesystem mediation;
connecting an HTTP transport alone does not make shell files available remotely.
No virtual command starts a local native process as a fallback.

## Exports

Root package routes are `poe-code/media`, `poe-code/media/server` and
`poe-code/safe-bash/commands/media`. Workspace development uses these equivalents:

- `safe-bash-media-engine`: portable parsers, shims, dependency resolver,
  streaming engine and canonical filesystem composition.
- `@poe-platform/safe-bash/commands/media`: explicit shell plugin and remote commands.
- `@poe-platform/safe-bash/commands/media/settings`: configuration capture without transport startup.
- `safe-bash-media-engine/server`: Node-only media deployment and explicit service
  bootstrap. Importing it does not start a listener or native process.

ImageMagick discovery accepts a `readStream(path)` callback for borrowed byte
chunks. It takes precedence over the optional buffering `read(path)` convenience
callback. Streaming token predictions are bounded (64 KiB and 4,096 tokens per
input); complete native list/script expansion remains authoritative when the
prediction budget is reached. Comments and whitespace are discarded incrementally.

Discovery is advisory. Original argv and native executables remain authoritative
for diagnostics, media processing, late dependencies and partial effects.
`DependencyResolver` accepts already observed content; it does not read stdin,
open input files or fetch network resources.

## Configuration

`createRemoteMediaCommands` takes these settings:

| Option | Default / requirement | Purpose |
| --- | --- | --- |
| `service` | Required | Authenticated HTTPS origin |
| `authToken` | Required | Explicit credential; never placed in native argv |
| `buildDigest` | Required | Pinned native build identity |
| `resource` | Required | Namespace binding: `namespaceId`, `logicalRoot`, `rights`, `grantId`, `profile` |
| `replace` | `false` | Deliberately replace colliding registered commands |
| `limits` | Service ceilings | Narrow native job, handle, argv, transfer, replay and callback bounds |
| `provider` | Omitted | Explicit `module` with optional `options`; exports `createMediaProvider(settings)` |
| `fetch` | `globalThis.fetch` | Inject authenticated transport |
| `descriptors` | `[]` | Explicit admitted native descriptor mappings |
| `grants` | `[]` | Host-issued resource rights and bounds |
| `stdin` | Stream | Explicit native stdin binding |
| `onControl` | Omitted | Host handler `(control, context, remote)` for resource callbacks and additional channels; `remote.respond(result)` answers the delivered callback with invocation-owned transport |
| `onOutputChannel` | Omitted | Bind a remotely opened writable channel to a borrowed host sink |
| `onProgress` | Omitted | Awaited upload/download byte events outside native output |
| `signalStatus` | Omitted | Host shell projection of confirmed signal-only termination |

The provider returns `fetch`, optional `execute(request)` and optional `dispose()`.
An injected executor receives the invocation's scoped filesystem, byte arguments,
exported environment, streams, descriptors, signal and cleanup registrar.

`mediaCommands` accepts either `engine.execute(request)` or explicit `ffmpeg` and/or
`imageMagick` bindings, plus optional `replace`. Bindings declare the pinned `build`,
`grammarRevision`, `argv: 'bytes'`, `lateAccess: 'complete'`, `effects: 'live'` and
`run(invocation)`. ImageMagick additionally accepts `discoveryContext(context)`.
Those declarations require a qualified host implementation; they do not prove it.

`createMediaEngine` requires `bind(request)`, which returns invocation binding
metadata and an executor. Optional `maxArgvBytes` (including one NUL terminator
per argument), `maxArgumentBytes` and `maxPathBytes` default to `Infinity`.
`createCanonicalMediaFilesystem` accepts the generic
remote-execution `JobBindingOptions` and requires `retainOutput(object)`.
The host supplies a native `FuseFileSystem`; `retainOutput` receives its retained
`ino`, `fh`, and attributes and must acquire an independently owned read handle.
The host must supply authenticated access and complete
native mediation; copied workspaces do not provide live canonical effects.

Resolver options are `cwd`, optional `budgets` (`nodes`, `bytes`, `depth`, `symlinks`),
optional `link`, `accessible`, `exists`, `directory` and `policy`. Metadata callbacks supply
advisory observations. Protocol policy is explicit and cannot authorize native I/O.
Each discovery budget defaults independently to `Infinity`. Explicit limits must
be positive safe integers or `Infinity`; finite limits retain the admitted graph
prefix and report exhaustion. Engine limits use the same accepted values and
reject over-budget invocations before binding. Native hosts and negotiated remote
services still enforce their own limits.
Public TypeScript declarations and the versioned remote-execution schemas describe
the nested resource, descriptor, grant, process and filesystem fields.

The SDK `runBash` and CLI `poe-code bash` share configuration and execution.
SDK `dryRun: true` and CLI `--dry-run` skip execution, file mutations, stdin reads
and remote connections. Supply media settings through `--media-config <json>` or
the explicit `--media-*` options; place native argv after `--`.

## Server

`createMediaDeployment` requires `build`, `executables`, `inventory` and `server`.
Optional `maxExecutableBytes` and `maxAssetBytes` default to `Infinity` and accept
positive safe integers. The server options are documented in
[remote-execution](../remote-execution/README.md). The build receipt pins executable,
library, inventory, resource and policy/config identities before service startup.
Optional injected asset storage provides `open`, `type` and `readlink`.

The executable `server/start.mjs` accepts one absolute operator-module path whose
`configuration` export contains `deployment` and `service`. TLS, authentication,
storage, admission ledger and isolation driver are operator inputs. Build emitted
workspaces before building the Dockerfile's explicit `service` target. The default
Dockerfile target runs disposable native integration tests.

## Environment

Product libraries read no ambient environment variables for credentials,
configuration or provider discovery. Native child environment is explicit
invocation data. `REMOTE_MEDIA_IMAGE_DIGEST` belongs only to the opt-in container
qualification runner and records the tested image identity.

Explicit qualification routes also use these variables:

| Variable | Purpose |
| --- | --- |
| `DOCKER_CONTEXT` | Standard Docker CLI context inherited by `test:container`; otherwise Docker uses its configured context |
| `MEDIA_NETWORK_ORACLE=1` | Enable the native network oracle in `test:native` |
| `MEDIA_ORDERING_DOCKER_CONTEXT` | Required context for the separate selected-ordering native configuration |
| `MEDIA_ORDERING_IMAGE` | Selected base image for ordering comparisons |
| `MEDIA_ORDERING_DELEGATE_IMAGE` | Selected delegate image for ordering comparisons |
| `MEDIA_ORDERING_DIFFERENTIAL_OUTPUT` | Required path for retaining the selected-ordering comparison report |

The selected-ordering route uses `vitest.selected-native.config.ts` and requires
the recorded admission/image evidence. Missing runtime inputs do not count as
passing cases. These variables do not configure the public media commands.

## Validation and limits

Use `npm run test:unit --workspace=safe-bash-media-engine` and the workspace `lint`
command for fast checks. `test:public-consumer`, `test:worker-imports`, `test:native`
and `test:container` qualify their respective consumers or explicit native runs.

The container pins the October 2026 month-end FFmpeg build. Upstream retains
month-end builds for two years (daily builds last only 14 days); refresh this pin
before October 2028 and repeat container qualification. Builds use the exact
archive URL, length and SHA-256 plus both executable hashes, never `latest`.
The on-demand **Qualify native media container** GitHub workflow runs the maintained
container route and retains its disposable inventory in the job log. It does not
admit a production image.

Unit tests do not establish deployed provider compatibility. Complete native
filesystem/process behavior, production images and each cloud provider require
their own qualification. Partial effects survive failure; uncertain outcomes
require inspection rather than automatic command replay.

### Verify deployment assets with a virtual filesystem

`safe-bash-media-engine/verification` builds deterministic inventory receipts and
verifies pinned asset digests in Workers without Node compatibility or `Buffer`.
Pass a `@poe-code/safe-fs` filesystem with streaming reads explicitly:

```ts
import { verifyMediaExecutableAssets } from 'safe-bash-media-engine/verification';

await verifyMediaExecutableAssets({
  fs,
  executablePaths: { ffmpeg: '/assets/ffmpeg' },
  expectedExecutableDigests: { ffmpeg: pinnedSha256 },
  maxExecutableBytes: 64 * 1024 * 1024,
});
```

`verifyMediaDeploymentAssets` also accepts `fs` and verifies file types and
symlink targets. Existing streaming `open`/`assets` adapters remain supported;
verification never implicitly reads the host filesystem. The Node-only service
entry point supplies its host filesystem and remains separate from Worker code.
Executable and deployment verification byte limits, and `createMediaBuildReceipt`
options `maxFiles` and `maxRecordBytes`, each default to `Infinity`. Explicit
positive safe integers enable finite bounds. Digests, file types, symlink targets
and inventory identities are verified with either finite or unlimited bounds.
