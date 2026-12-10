# safe-bash-command-mcp

For the `mcp` management command, import `mcpCommands`, `createMcpCommands`,
or `createMcpCommand` from `@poe-platform/safe-bash/commands/mcp` in Node, browsers, or Workers.
All accept optional `McpCommandsOptions`, including `servers` and `replace` for
the plugin. Empty options construct the command without connecting to a server.
The existing `createRemoteMcpManagementCommand(servers, options)` API remains available.


Workers and browser bundlers select a remote-only entry for
`@poe-platform/safe-bash/mcp`: discovery, commands, argument parsing and resource
access. Supply authenticated `fetch` or `oauth: { provider }` owned by your host.
Configuration and command management are portable. Desktop OAuth persistence and
loopback login require Node; portable credential import/reset use explicit host hooks.
Workers need no `nodejs_compat`, Node streams, Buffer or process globals.

Install `@poe-platform/safe-bash` and import this SDK from
`@poe-platform/safe-bash/mcp`.

Turn remote MCP tools into safe-bash commands using the repository's MCP client.
Supply known schemas to skip network discovery, or leave `tools` absent to fetch
every page automatically. Streamable HTTP and legacy HTTP/SSE endpoints are
handled by `tiny-mcp-client`. Discovery tries legacy SSE automatically only when
HTTP connection setup returns 404 or 405. Set `transport: "http"` or `"sse"`
to pin a transport. Set `protocolVersion` to `"2025-03-26"`, `"2025-06-18"`,
`"2025-11-25"` or `"2026-07-28"` to pin a protocol. Legacy pins skip modern
discovery and require the server's selected revision to match. Automatic legacy
negotiation accepts these supported legacy revisions and uses the selected
revision in later HTTP requests. A modern pin rejects unsupported discovery or its deadline
without downgrading to legacy initialization or automatic SSE. Unsupported pins
fail preflight, including when schemas are supplied. Local process servers are
not supported.

```ts
import { resolveRemoteMcpSchemas } from "@poe-platform/safe-bash/mcp";

const schemas = await resolveRemoteMcpSchemas([
  { name: "catalog", url: "https://catalog.example/mcp" },
  { name: "known", url: "https://known.example/mcp", tools: knownTools }
], { signal: controller.signal });
```

An explicitly empty `tools: []` is authoritative and never connects. Returned
schemas are independent copies and retain tool descriptions, annotations,
input/output schemas and other metadata. Discovered snapshots also include
server identity, capabilities and instructions.
Discovery captures server fields, headers, supplied tools and option handles
before waiting; registry resolution captures every entry before its first
connection. Declared registry identity, transport/version pins, instructions and
credential handles survive nonenumerable SDK fields, including direct resource
connections. Declared discovery policies and host fetch, cache, warning, input
handler and signal handles survive nonenumerable SDK options through commands,
resources, authentication, artifacts and management operations. Function handles
retain their identity; hosts bind methods that require a receiver. Later caller edits cannot rename results, change request headers,
replace the chosen signal, or append servers to the in-progress registry.
Malformed static headers fail before network requests without reflecting their
values in SDK diagnostics. Native OAuth metadata binding mismatches and exhausted
authorization server discovery retain complete SDK diagnostics; CLI output
reports the safe failure phase and available numeric HTTP status.
Repeated case-insensitive Bearer challenge parameters fail before OAuth recovery
without reflecting their values, including identical repeats.
Aborting the original signal still cancels discovery. Registry snapshots also
capture OAuth client/grant/browser/persistence configuration and the chosen
provider/store handles before discovery or command invocation. Custom provider
objects, selected stores/callbacks/AbortSignals, environment values and caches
remain live host dependencies. Supplied-schema generation performs no credential
binding, store construction or network requests.
Supply `instructions` on a registry entry to keep known server guidance without
discovery. Explicit instructions take precedence over discovered guidance.

Generated commands accept `onToolStart(invocation)` and
`onToolProgress(progress, invocation)`. Start runs after argument validation and
connection setup, immediately before the tool call; it is not proof that the
provider received the request. Help, schema inspection and invalid arguments
never report a tool start. Each invocation has an independent `invocationId`,
`serverName`, `toolName` and lifetime `signal`, without arguments, headers or
credentials. Progress carries the provider's numeric `progress`, optional
`total` and optional `message`; treat the message as untrusted provider text.
Progress tokens are created and correlated by the bundled client.

Callbacks may return promises; notifications apply backpressure while a callback
is pending. Supply `maxProgressEvents` and `maxProgressMessageBytes` for finite
host limits (both default to `Infinity`), alongside request and response limits.
Exceeding a limit or rejecting a callback cancels the invocation and returns an
error. A rejected start callback prevents dispatch; failure during progress may
leave a remote write's outcome unknown. No callback failure retries the call.
Cancellation interrupts pending callbacks, and the invocation signal expires
on completion. These hooks are also available through artifact plugin
`commands` options in Node, browsers and Workers.

| SDK function | Purpose |
| --- | --- |
| `fetchRemoteMcpSchema(server, options)` | Resolve one server's tool schemas |
| `accessRemoteMcpResources(server, request, options)` | List a resource/template page or read complete remote contents |
| `callRemoteMcpTool(server, params, options)` | Call a known tool without discovery and close its connection |
| `resolveRemoteMcpSchemas(servers, options)` | Preflight a registry and resolve it in order |
| `compileToolArguments(tool, options)` | Compile validated argument parsing and deterministic flag metadata |
| `createRemoteMcpCommands(servers, options)` | Generate safe-bash command definitions |
| `remoteMcpCommands(servers, options)` | Generate a plugin that registers those commands |
| `initRemoteMcpConfiguration(servers, options)` | Create versioned configuration and empty credential templates |
| `parseRemoteMcpConfiguration(value, options)` | Validate and copy configuration from JSON text or an object |
| `bindRemoteMcpConfiguration(value, options)` | Resolve environment references into runtime server credentials |
| `createRemoteMcpManagementCommand(servers, options)` | Create safe-bash configuration, auth, import, reset and artifact commands |
| `authenticateRemoteMcpServer(server, options)` | Establish access explicitly without listing or calling tools |
| `importRemoteMcpAuthentication(server, payload, options)` | Atomically persist raw OAuth tokens with their original app |
| `resetRemoteMcpAuthentication(server, options)` | Retire a named OAuth grant and recover corrupt credential records |
| `generateRemoteMcpArtifact(configuration, options)` | Discover absent schemas and emit reproducible JSON/ESM data |
| `parseRemoteMcpArtifact(value, options)` | Validate artifact size, digest and configuration/schema agreement |
| `remoteMcpArtifactPlugin(artifact, options)` | Bind credentials and register artifact commands without rediscovery |

`callRemoteMcpTool(server, { name, arguments }, options)` accepts the same host
transport, cancellation and response limits as discovery, plus `maxInputBytes`.
`requestTimeoutMs` bounds the whole call including connection setup. It returns
the protocol result, including `isError`, without discovering or validating
provider-specific tool schemas. Use generated commands when schema validation is
needed. Pin `transport: "http"` and supply static `headers` for an operation that
must neither fall back to SSE nor perform OAuth recovery.

Use `headers` or the client's `oauth` options for credentials. A web host can set
`oauth.browser.redirectUri` to its registered HTTPS callback and supply
`oauth.browser.waitForCallback({ authorizationUrl, redirectUri, signal })` returning
the full callback URL. The client validates redirect, state and issuer and performs
PKCE code exchange; the host owns navigation and callback routing. CLI-only callers
continue to use HTTP loopback callbacks. URLs must use
HTTP or HTTPS without embedded credentials or fragments.
Fragment rejection includes trailing empty `#`; percent-escaped hashes in paths
and queries remain literal URL data. Discovery supports
injected `fetch`, OAuth discovery caches, warning callbacks and cancellation.
Set `maxPages`, `maxTools`, `maxResponseBytes` and `requestTimeoutMs` to bound
discovery. Page, tool and byte budgets default to `Infinity`; request deadlines default to
`Infinity`. SDK budgets and CLI timeout/`--max-*` options accept explicit `Infinity`. The byte limit does not accumulate across
the lifetime of a receive stream; keepalive comments and separate events remain
usable. SDK `requestTimeoutMs: Infinity` disables the request deadline while retaining caller cancellation.
For generated tool commands, `requestTimeoutMs` applies separately to each RPC and
each lifecycle callback, with or without observers. Connection setup does not consume
the tool RPC budget. Use the command context signal to bound the whole invocation.
Finite request deadlines must not exceed 2,147,483,647 ms;
larger values fail before setup because Node would reduce them to a 1 ms timer.
Cyclic cursors and duplicate tools fail explicitly;
connections close on success, failure and cancellation. Network, authentication,
rate-limit and server errors retain their original cause. If automatic SSE
fallback also fails, the error retains both failures.

Each operation owns its HTTP/SSE connection; canceling one operation leaves
parallel operations connected. Calls do not share a persistent MCP transport
session. Keep long-running jobs and their state on the remote server, and use
job identifiers or resources to retrieve their results in later calls.

For HTTP stack compatibility, pass the host's `HttpTransportFetch` through
`options.fetch`. For example, a host can supply an HTTP/1.1 implementation or
use separate connection pools for long-lived SSE and ordinary requests. The
same implementation handles native MCP requests and OAuth network operations.
Provide it again through `commands.fetch` when loading an artifact; runtime
functions are host dependencies and are not serialized into generated files.

Remote form and URL input requests decline immediately by default. Use
`onWarning` to observe the hint, or supply `onElicitationRequest(params, context)`
to handle them through your host. The context includes `server.name`,
`server.url` and the native cancellation signal. The host owns prompts, consent
and accepted form values; the library never opens an input URL or a terminal.
The same hook works in command options and artifact `commands` options and must
be supplied again when recreating a host. Invalid requests/responses fail before
a continuation is sent, and canceled hooks cannot resume the remote operation.

Compile a discovered or supplied tool to parse CLI arguments with its complete
JSON Schema:

```ts
import { compileToolArguments } from "@poe-platform/safe-bash/mcp";

const parser = compileToolArguments(schemas[0].tools[0]);
console.log(parser.parameters); // Exact field names, flags, descriptions and schemas
const args = parser.parse(["--query", "005930"]);
```

Compiled parsers retain the original tool identity and schemas after caller mutation.

Schema-declared strings retain their exact values, including numeric IDs and
timestamps. Numbers, booleans, null, nested objects, unions and typed arrays are
validated before a call. Use `--flag value`, `--flag=value`, `field=value`,
`field:value`, or `field:=<json>` for an explicitly typed JSON value. Flags are
stable across schema key order and remain distinct when names collide with each
other or with `raw`, `yes`, `help` and `schema`.

Array values accept JSON arrays, repeated flags and JSON item sequences such as
`{"x":1,"y":2},{"x":3,"y":4}`. Bare string elements remain literal, including
commas; use a JSON array or repeat the flag for multiple string elements.
`--raw <json>` accepts a complete object and validates required fields after
parsing. Raw input cannot be mixed with named arguments. Defaults apply only
with `--yes` or the SDK's `{ yes: true }`; explicit falsey values are preserved.
The SDK opt-in also survives nonenumerable options. Artifact recreation retains
that opt-in and declared input/output ceilings before credential callbacks run.
Argument parsing defaults to unlimited input bytes (`maxInputBytes: Infinity`). JSON
numbers that would become non-finite or silently round integer literals fail.
Internal and external references use the schema compiler; supply external
documents through its `registry` option. Flags also include fields declared in
conditional branches and draft-7 schema dependencies; the complete schema
enforces their conditional requirements before connecting.

Register a generated plugin on your shell:

```ts
import { createMemoryFuseFileSystem } from "@poe-platform/safe-fs/core";
import { Shell } from "@poe-platform/safe-bash";
import { remoteMcpCommands } from "@poe-platform/safe-bash/mcp";

const shell = new Shell({ fs: createMemoryFuseFileSystem() });
shell.use(await remoteMcpCommands([
  { name: "catalog", url: "https://catalog.example/mcp", tools: knownTools }
]));
try {
  const result = await shell.exec("catalog search_items --query '005930'");
  console.log(result.stdout);
} finally {
  await shell.dispose();
}
```

Each server name becomes a command; exact tool names become subcommands.
`catalog --help` lists tools, and `catalog search_items --help` shows arguments.
`catalog search_items --schema` prints the complete selected tool metadata as
JSON, including input/output schemas and annotations, without invoking it.
Help uses supplied or discovered schemas without connecting again. Tool and
server help retain multiline server instructions with terminal
control characters escaped. Artifact loading preserves archived instructions.
For tool names beginning with a dash, use `catalog -- '--tool' [arguments]`.
Place execution settings before the tool name:
`catalog --timeout-ms 1000 --max-response-bytes=4194304 search_items --query example`.
`--timeout-ms` selects `requestTimeoutMs` for each native request, including
connection setup; `--max-response-bytes` selects the HTTP response budget.
Both retain configured host ceilings.
`--max-input-bytes` and `--max-output-bytes` can tighten the corresponding host
ceilings. All four accept positive integers, separated or with `=`; byte limits
also accept `Infinity`. Repeated settings fail before connecting. Flags after the tool name belong to its schema;
for example a tool field named `timeoutMs` keeps its own `--timeout-ms` flag.
Execution settings also work before `--` when selecting a literal tool name.
Use inline flags such as `--query=--help` for literal values beginning with
`--`. `--raw -` and `--raw=-` read a bounded UTF-8 JSON object from virtual
stdin, supporting shell input redirection and pipelines.
For a large or multiline payload, use `catalog search_items --raw - < /input.json`
with a complete JSON object in the virtual filesystem. Named string values
beginning with `@` remain literal.

Stdout contains the complete MCP result as one JSON value, including all content
blocks, structured output and metadata. Tool failures and invalid structured
output return exit code 1; invalid arguments return 2 before connecting. Protocol
and transport errors produce JSON diagnostics on stderr with codes, data and
HTTP status when available. HTTP errors also retain `rpcMethod` when the native
client identifies a handshake or request phase. Output writes are awaited and
cancellation closes owned requests. Set `maxOutputBytes` to bound command output
(default `Infinity`).
Hosts can supply `transformToolResult(result, { serverName, toolName, signal })`
to save image, audio or embedded-resource bytes in their own filesystem and
return a result containing file references before JSON serialization. The hook
receives the SDK's parsed `RemoteMcpToolResult`, including partial tool errors;
retain source links, structured content and metadata when replacing blocks.
The original provider result determines schema validation and the exit status;
the transformed output still obeys `maxOutputBytes`. Hook failures return a
fixed diagnostic without retrying the remote call. Cancellation discards late
results; host file work must honor the supplied signal and own its cleanup.
This host callback is also supported in `remoteMcpArtifactPlugin`'s `commands`
options and is never serialized into an artifact.
Output schemas and external schema registrations are captured during generation.
Registration checks all command conflicts before registering any of them.
Keep an agent's command surface small by passing only its selected server entries
and tool schemas. The supplied registry is authoritative; other servers and
tools are not registered. Use a distinct `auth.persistenceNamespace` per agent
when credentials also need isolation.
Save the full response with `catalog search_items --query example > /response.json`.
Redirection writes to the shell's virtual filesystem and preserves the response.

Use the management command to access resources without tool discovery:
`mcp resource catalog` lists one resource page,
`mcp resource catalog --templates` lists URI templates, and
`mcp resource catalog file:///remote/README.md > /resource.json` reads contents.
Resource URIs are sent to the remote MCP server; they do not read host files.
Results preserve text, base64 blobs, metadata and `nextCursor` as JSON. Pass
`--cursor <nextCursor>` to request another listing page. `mcp resource --help`
explains the formats; `resources.binding` and `resources.fetch` select explicit
runtime credentials and a host transport adapter, with the usual headless policy.
Management captures resource transport policies and host handles before credential
factories run; selected input ceilings reject oversized requests before credential
binding. Resource operations capture OAuth configuration before connecting, retaining the
selected credentials and provider through negotiated HTTP/SSE fallback.
The SDK accepts `{ operation: "list" | "templates", cursor?: string }` or
`{ operation: "read", uri: string }`. `maxInputBytes` bounds its request JSON
(default `Infinity`); `requestTimeoutMs` bounds the complete resource operation.
Management `--timeout-ms <milliseconds>` can tighten that SDK/host setting
(default unlimited), including initialization and the resource request.
`--max-input-bytes <bytes>` can tighten the resource request limit, and
`--max-response-bytes <bytes>` can tighten the native transport response limit
(default `Infinity`). Both accept positive integers, separated or with `=`. The
host's management input limit also applies. Oversized request JSON fails before
credential binding; response failures return nonzero status and no result JSON.

Prepare credential configuration without reading secrets or connecting:

```ts
import { initRemoteMcpConfiguration, createRemoteMcpManagementCommand } from "@poe-platform/safe-bash/mcp";

const servers = [{
  name: "catalog", url: "https://catalog.example/mcp",
  auth: {
    type: "oauth" as const, clientMode: "static" as const,
    env: { clientId: "GOOGLE_APP_ID", clientSecret: "GOOGLE_APP_SECRET" },
    scope: "read offline_access", redirectUri: "http://localhost:39119/callback"
  }
}];
const { configuration, envTemplate } = initRemoteMcpConfiguration(servers);
const management = createRemoteMcpManagementCommand(servers);
// Register management with your shell's CommandRegistry.
```

`mcp init` prints `{ configuration, envTemplate }` as JSON. Use
`mcp init --format config` or `mcp init --format env` for separate outputs that
can be redirected to files. `mcp init --help` explains the available formats.
OAuth requires an explicit `clientMode: "static"` or `"dynamic"`. Set optional
public `auth.clientName` to retain the application's display name in configuration
and artifacts; native dynamic registration sends it as `client_name`.
Templates
include client ID/secret, scope, redirect URL, access/refresh tokens and expiry
in Unix epoch milliseconds. Every template value is empty; public scope and
redirect defaults remain in configuration. Bearer tokens and arbitrary headers
also use explicit `{ env: "VARIABLE_NAME" }` references. Reference names are
plain variable names; configuration does not interpolate `${VAR}` or
`${env:VAR}` strings. Literal credentials
and unknown configuration fields are rejected. Supplied schemas remain
authoritative, including an empty tool list.

Bind configuration explicitly when preparing runtime commands:

```ts
import { bindRemoteMcpConfiguration, createRemoteMcpCommands } from "@poe-platform/safe-bash/mcp";

const runtimeServers = bindRemoteMcpConfiguration(configuration, {
  env: environmentSnapshot,
  oauth: { allowInteractive: false }
});
const commands = await createRemoteMcpCommands(runtimeServers);
```

Binding reads only own data properties of the supplied environment; it never
falls back to `process.env`. Required missing variables fail before provider
setup, and empty optional values use public fallbacks or remain absent. Values
for every explicit registry reference are captured before host clocks run,
independently from later environment changes. Credential inputs
have an unlimited combined byte budget by default (`maxCredentialBytes`); shared references count
once. Binding captures declared environment, credential/configuration byte and
tool-limit policies even when they are nonenumerable or supplied by a host
class; invalid limits reject before store or transport access.
Binding produces runtime credentials separately from the configuration
used in artifacts. Do not serialize runtime server entries as configuration.

OAuth uses the native provider and defaults to headless operation. Set
`oauth.allowInteractive: true` and `oauth.browser.openBrowser` to enable login.
Configured scope and exact redirect values come from environment references or
their public fallbacks. Binding captures the selected OAuth option handles before
calling host clocks or store factories, so those callbacks cannot replace the
factory used for later servers. Declared binding policies also retain nonenumerable
values; selected clock, store and recovery methods keep their original host
receiver and live state, including private class fields. Browser settings, nested landing-page values and
native persistence paths/settings are captured at the same boundary, including
nonenumerable backend policies, filesystem and Keychain dependencies. Selected
machine/home/random and Keychain callbacks retain their original host receiver. Supply `oauth.sessionStore(server)` for host-owned
persistence, or `oauth.authStore` for the native secret-store backend.
`oauth.sessionLockTimeoutMs` bounds transaction lock acquisition (default 30 s).
Cancellation settles native provider calls while a host store callback waits.
Its unfinished transaction retains the lease until that callback finishes, so
later requests cannot bypass an outstanding refresh-intent write.
Set `auth.tokenEndpointAuthMethod` to `none`, `client_secret_post` or
`client_secret_basic` to select token authentication. This public setting is
preserved by init and generated artifacts; credentials remain environment
references. Basic authentication form-encodes app credentials and sends them
only in its authentication header. Public authentication omits the app secret.

Set `auth.persistenceNamespace` on an OAuth server in initialization or
configuration to select a named native credential profile. Different namespaces
keep separate grants and registrations even at the same URL; omitting one keeps
the default storage identity. Profiles are public configuration values and do
not add credential environment variables. Host-owned stores select their own
profile identities and implement their own durable URL trust history. Native
binding additionally uses the configured server name as its logical identity:
changing its URL retires saved sessions and registrations, and reverting the
URL does not revive them. A retired identity withholds old environment-token
imports; authorize it again to establish a new grant.
An explicit client ID/secret must match the cached grant's original app, in
both static and dynamic modes. A changed app or explicit scope fails before
using or refreshing that grant; select separate persistence or reset/import
credentials for the new configuration.
Consent also uses that supplied app in either mode, even when discovery
advertises dynamic registration. Leave the client ID empty in dynamic mode
to create a new app; an existing app is never replaced by automatic registration.
Existing access-token imports require the original client ID; refresh-token/expiry fields
require an access token. `expiresAt` is a decimal Unix epoch millisecond value.
Optional `expiresIn` references supply lifetime in seconds, anchored once at
binding. For a delayed import, supply its original epoch millisecond `issuedAt`
or real absolute expiry; absolute expiry takes precedence. Without issuance
time, a relative lifetime means remaining lifetime at binding. Init emits empty
`EXPIRES_IN` and `ISSUED_AT` entries; older configs without them remain valid.
Direct native OAuth options retain own nonenumerable `expiresAt`, `expiresIn`
and `issuedAt` values through schema/command/resource snapshots. Their absence
must not replace an authoritative expiry with a new or unknown lifetime.
Interaction, lock, namespace and resource-identity policies also survive these
snapshots, alongside the selected live clock and session-store handles,
regardless of property enumerability. Selected clock methods retain their
original host receiver, including private class state.
Browser snapshots also retain the selected opener, input reader, listener
factory, redirect, cancellation signal and authorization deadline. Declared
landing-page title/body values survive nonenumerable properties and remain
HTML escaped in the callback response.
The selected host methods retain their original receiver and live host state,
including class methods that use private fields.
Native client snapshots also retain mode, app ID/secret, token-auth method and
declared client metadata regardless of enumerability. Public `none` clients
withhold secrets, and an explicit scope still rejects a broader returned grant.
Relative-lifetime host clocks must return valid integer epoch milliseconds
within the JavaScript Date range; binding rejects invalid anchors before store
factories run, even when adding the lifetime would produce a valid expiry.
Persisted rotated or cleared grants take precedence over imported environment
tokens. A fresh import avoids discovery; an expired or explicitly rejected grant
binds validated discovery before refreshing with its original client.
OAuth metadata, registration and token requests negotiate JSON independently
from MCP Accept, tenant and protocol headers.

Authenticate one configured server explicitly, including when its tool schemas
are supplied:

```ts
import { authenticateRemoteMcpServer } from "@poe-platform/safe-bash/mcp";

await authenticateRemoteMcpServer(configuration.servers[0], {
  binding: { env: environmentSnapshot },
  onAuthorizationUrl({ authorizationUrl, redirectUri }) {
    console.log(authorizationUrl, redirectUri);
  }
});
```

`mcp auth catalog` prints the complete authorization URL and exact redirect
before waiting for consent. Keep the command running while opening the URL.
If a process manager ends its child process group, use a persistent terminal,
tmux or a supervisor so the callback listener survives until consent completes.
It defaults to headless operation; `--no-browser` and `--browser none` select
that explicitly. `--browser host` uses the host's configured browser opener.
The SDK exposes the same selection through `noBrowser` (default `true`).
Headless SDK login requires an `onAuthorizationUrl` callback when consent is
needed; cached access can succeed without one. Existing uncertain refresh
outcomes can be recovered through a new consent flow.

`--json` streams one `{ authorizationUrl, redirectUri }` JSON record per consent
attempt. After any URL output, the connection summary goes to stderr; otherwise
stdout contains `{ name, url, connected: true }`. Summaries omit remote server
metadata and credentials. Use `--timeout-ms <milliseconds>` or SDK
`requestTimeoutMs` to bound the complete operation (default `Infinity`, with caller cancellation preserved).
CLI timeouts retain the configured host ceiling.
`--max-response-bytes <bytes>` can tighten the SDK's `maxResponseBytes` transport
limit (default `Infinity`), separated or with `=`. Invalid/repeated values fail before
credential binding. OAuth metadata and token responses keep their own byte limits.
Authentication verifies initialization, establishes the configured OAuth grant
even if initialization is public, and never lists or calls tools. A fresh
connection verifies newly established access after public initialization.
The SDK captures option handles, the server identity, nested browser/native
persistence settings and the selected reset hook before host binding callbacks
run. Explicit browser/reset opt-ins and the URL observer are captured even from
nonenumerable options, before binding option getters execute. Management captures
its selected URL observer before binding and preserves that settings receiver.
Reset uses the same captured server and settings as authentication; the
original host hook receiver remains live. Replacing a fetch/signal option cannot
change the in-progress operation;
the originally selected AbortSignal remains live. Standalone reset follows the
same signal ownership rule. Reset and import retain declared binding,
cancellation, configuration/tool ceilings and operation limits even when supplied
as nonenumerable SDK options. Import also retains the selected fetch/cache;
management passes these same policies to the SDK.
Management `options.authentication` accepts SDK settings and an optional binding;
without a host binding it uses the command's environment. For names beginning
with a dash, put options first and use `mcp auth --json -- '-catalog'`.

Use `mcp auth catalog --reset` or SDK `{ reset: true }` to retire old OAuth tokens
and registrations before new consent. `mcp reset catalog` performs reset alone,
without reading credential environment values or connecting. `--json` emits
`{ name, url, reset: true }`; `--timeout-ms` controls the lock wait (default
30,000 ms), retaining the configured host ceiling. The SDK counterpart is
`resetRemoteMcpAuthentication(server, { binding: { oauth: { authStore } }, timeoutMs })`; its binding does not require an
environment. Management `options.reset` accepts these settings and otherwise
uses the authentication binding's persistence.

Native reset works even when an encrypted credential document is corrupt. It
holds the same identity lock as refresh and authorization, replaces the selected
name/profile's record with a tokenless marker, and prevents old environment
imports from reviving the reset grant. Other names/profiles remain independent.
Host-owned persistence requires `binding.oauth.reset(server, { signal,
timeoutMs })`; the host must retire its credentials and durably suppress stale
imports. Static bearer/header values remain controlled by the host environment.

Seed credentials obtained by a headless OAuth owner without computing store keys:

```ts
import { importRemoteMcpAuthentication } from "@poe-platform/safe-bash/mcp";

await importRemoteMcpAuthentication(server, {
  tokens: tokenResponse,
  clientInfo: fullDcrResponse,
  issuedAt: originalIssuedAtMs // Optional for a delayed relative-lifetime import
}, { binding: { env: {}, oauth: { authStore } } });
```

Use `mcp import catalog < /credentials.json` or
`mcp import catalog --file /credentials.json --json` for the same operation.
Paths belong to the safe-bash virtual filesystem; `--file -` explicitly selects
stdin. `--json` emits the public import summary. `--timeout-ms` retains the host
deadline and bounds input, discovery and persistence (default unlimited), including stalled host metadata
cache and atomic import callbacks. `mcp import --help` shows payload
and expiry guidance. Management `options.credentialImport` supplies SDK settings
and otherwise uses the authentication binding's persistence or shell environment.
`--max-import-bytes <bytes>` can tighten the import budget (default `Infinity`),
and `--lock-timeout-ms <milliseconds>` can tighten the separate persistence lock
wait (default unlimited). Both accept separated or inline positive values. Input
collection stops at the smaller of the selected import budget and the host's
`maxInputBytes` ceiling, before JSON parsing or OAuth discovery. A smaller host
`credentialImport.maxImportBytes` budget also applies while reading.

The import captures top-level option handles before host clocks run; its original
signal and fetch remain selected if the caller replaces their handles. Its
selected clock keeps the original OAuth host receiver and private state. Explicit
client ID, secret and scope values, plus native persistence configuration, are
captured before that clock. Backend environment resolution still occurs when
native persistence is constructed. The import captures the host atomic import hook or constructs native persistence
before metadata discovery, preserving the chosen backend and path throughout.
Changing the hook while discovery waits cannot bypass host-owned persistence.
No credentials are written until discovery and issuer checks pass.
The import discovers and validates OAuth metadata, then atomically saves the
original client and grant for the configured name/profile. It does not initialize,
list or call tools. Full DCR metadata stays encrypted and caller-owned; dynamic
clients infer their original ID/secret. When `clientInfo` is absent, provide the
original app through the configured client environment references. Static mode
requires its configured ID; explicitly configured IDs/secrets must match the
import. Configured scope must match the grant. An optional payload `issuer` and
registration issuer must match discovery exactly.

Raw token fields follow OAuth: `access_token`, `refresh_token`, `token_type`,
`scope`, and `expires_in` in seconds. Absolute `expiresAt` uses epoch milliseconds;
`expires_at` uses epoch seconds. Absolute expiry wins; relative lifetime is
anchored before network waits, using original payload `issuedAt` milliseconds
when supplied. Old token, timing and header environment values are never read.
The SDK returns only `{ name, url, imported: true }`. Import and reset summaries retain the original validated identity even if a host hook changes its configuration argument. Default complete-operation
and lock limits default to unlimited (`requestTimeoutMs` and `timeoutMs`). Input defaults
to `Infinity` (`maxImportBytes`), including token and DCR metadata. Nesting has no
implicit depth ceiling; configured byte limits still bound the complete payload.
Malformed JSON diagnostics never quote input. Host-owned persistence requires
`binding.oauth.importSession(server, session, { signal, timeoutMs })`; that hook
owns atomic client/grant installation and durable stale-import suppression. Cancellation settles the caller while continuing to observe host completion. Host persistence can still finish afterward; an already completed write is retained. The hook must observe the supplied signal to stop its own work.

Generate a reusable artifact from declarative configuration:

```ts
import { generateRemoteMcpArtifact, remoteMcpArtifactPlugin } from "@poe-platform/safe-bash/mcp";

const generated = await generateRemoteMcpArtifact(configuration, {
  binding: { env: environmentSnapshot },
  schema: { signal: controller.signal }
});
// Persist generated.json or generated.module with your host's file API.
shell.use(await remoteMcpArtifactPlugin(generated.artifact, {
  binding: { env: environmentSnapshot }
}));
```

`mcp generate` prints the JSON artifact. Use `--format config` for resolved
configuration or `--format module` for an ESM data module that exports the
artifact as default. `--timeout-ms <milliseconds>` can tighten the SDK's
`schema.requestTimeoutMs` for each discovery request (default unlimited).
Supplied schemas remain offline. Generation also accepts `--max-pages`, `--max-tools`, `--max-response-bytes`,
`--max-configuration-bytes` and `--max-artifact-bytes` (all default to `Infinity`).
Each takes a positive integer or `Infinity`, separated or with `=`. CLI values retain the
corresponding `options.generation` ceilings; `--max-tools` applies to discovery
and the resolved configuration, including supplied snapshots. Byte limits apply
before output, while the host's command output limit still bounds stdout.
Shell redirection works for all formats. Host-selected SDK
generation settings are available as management `options.generation`. Generation
captures configuration ceilings and discovery option handles at entry; caller
changes while discovery waits cannot replace its selected signal or limits.
Declared artifact/configuration/tool ceilings, binding, schema settings and external
registry handles also survive nonenumerable options through SDK/management
generation. Discovery uses the command's environment unless the host supplies an explicit binding.

Server/tool ordering and nested JSON keys are stable; semantic arrays retain
their order. Artifacts contain no generation timestamp, temporary filesystem
path or resolved credential values. Only absent schemas require credential
binding and network discovery. Server identity, capabilities, instructions,
annotations and complete input/output schemas remain in the snapshot.
Supply external JSON Schema documents with generation `schemaRegistry`; they
are snapshotted before discovery, included in the digest, and loaded without
separate host registrations. Missing references fail generation. An archived
registry is authoritative: host `commands.schemaValidation.registry` may repeat
identical archived documents, but additions or changed documents fail before
credential binding, including when that declared SDK registry option is nonenumerable.
The selected documents are captured before credential factories run. Custom format functions remain host-supplied through
`commands.schemaValidation.formats`. Older artifacts without a registry still
accept a host registry.
Generation refuses discovery metadata or external documents that echo a known resolved credential, including
persisted/rotated grants observed during authorization, with safe diagnostics.
The guard retains referenced credential values from before and after binding;
host clocks and store factories cannot remove the original values from this check.

The ESM data module has no dependency imports and can be loaded from any working
directory. Runtime commands use the host's installed `@poe-platform/safe-bash/mcp` API and
explicit environment binding; every schema is supplied, so loading does not
rediscover tools. Recreation captures command policies, selected dependency handles
and schema format mappings before credential-binding callbacks; the original
signal and selected host callbacks remain live. `await parseRemoteMcpArtifact(value)` checks a SHA-256 content digest using Web Crypto and snapshot/config
agreement before touching credentials. `maxArtifactBytes` bounds generated JSON
and modules individually, and parsed artifacts (default `Infinity`). Existing
configuration, discovery, cancellation and credential limits still apply.

CLI OAuth failure summaries keep the HTTP status, recognized recovery code,
retryability and known-outcome flags. Provider descriptions, error URIs and
unknown extension codes are withheld because they can reflect app/token
credentials. Direct SDK OAuthError objects remain intact for host observers.
Callback denials use native `OAuthAuthorizationError`: CLI summaries retain recognized
codes and withhold reflected descriptions or unknown codes; SDK fields/messages
remain intact. Native error markers preserve these summaries when the client bundles
its own OAuth package copy; mutable error names alone are insufficient. Other MCP protocol error codes/data and ordinary failure causes are preserved.

## Resumable HTTPS OAuth

Start consent in one request and complete it in another, even after a Worker
restart. These functions are exported from both Node and Worker entrypoints:

```ts
import {
  beginRemoteMcpAuthorization,
  completeRemoteMcpAuthorization,
  type RemoteMcpAuthorizationStore
} from "@poe-platform/safe-bash/mcp";

// Each request supplies a store scoped to its authenticated user and server.
const store: RemoteMcpAuthorizationStore = userServerOAuthStore;
const { authorizationUrl } = await beginRemoteMcpAuthorization({
  resource: "https://mcp.example/mcp",
  redirectUri: "https://app.example/oauth/callback",
  client: { clientId: registeredClientId, clientSecret: registeredClientSecret,
    tokenEndpointAuthMethod: "client_secret_basic" },
  scope: "read",
  store,
  discover: validatedHostDiscovery
});
// Redirect this user to authorizationUrl. Do not log it.

// In the authenticated callback route, potentially in a new Worker:
await completeRemoteMcpAuthorization({
  callbackUrl: request.url,
  store: userServerOAuthStore,
  fetch: policyCheckedFetch
});
```

Hosts with an existing durable issuance journal can use
`prepareRemoteMcpAuthorization` to obtain `{ authorizationUrl, transaction }`
without persisting or exchanging. Store the sensitive transaction before
exposing the URL. Optional `statePrefix` (at most 32 ASCII letters, digits,
underscores or hyphens) adds a routing hint to a fresh 256-bit nonce; it never
identifies or authorizes the caller. `beginRemoteMcpAuthorization` uses the same
preparation before calling `store.create`.

`exchangeAuthorizationCode`, `refreshAccessToken`, and `discoverOAuthMetadata`
are also available through the bundled MCP API. They use the existing protocol
implementation; token operations return normalized `StoredOAuthTokens` and never
persist or retry the exchange. Supply a policy-checked fetch and signal. A host
using these operations owns one-use callback validation, issuer/redirect/expiry
checks, durable dispatch/settlement, and credential generation fences. Returned
tokens and `OAuthError` diagnostics are private; redact them at user boundaries.

The host must implement all three storage operations with durable database
atomicity, scoped to the authenticated user and logical server:

- `create(transaction)` inserts the private JSON record under a unique state and
  captures the current credential generation. Do not overwrite existing states.
- `consume(state)` atomically marks it consumed and returns it at most once across
  all workers. Retain its generation for the subsequent conditional commit.
- `commit(transaction, session)` atomically checks that the consumed transaction's
  generation is still current, persists the session and invalidates that fence.
  Return `false` when stale. Reset, deletion, reconfiguration and superseding
  grants must advance the generation, so late token responses cannot restore
  retired credentials. A load followed by an unconditional save is insufficient.

For D1, use a unique user/server/state key, an atomic conditional update with
`RETURNING` for consumption, and a transactional generation check plus credential
write for commit. Do not trust a callback-supplied user or server identifier to
select the store. Resolve ownership through the authenticated host session. Keep
transactions, PKCE verifiers, registrations and token sessions in private storage;
expire abandoned records. The default transaction lifetime is ten minutes and
`ttlMs` may shorten it. A failed or interrupted exchange consumes the transaction;
start consent again instead of retrying the code.

`discoverOAuthMetadata` and `OAuthMetadataError` are exported from
`@poe-platform/safe-bash/mcp` on Node, browsers and Workers. Use
`OAuthMetadataError.is(error)` and `error.category === "validation"` to identify
provider configuration defects without parsing messages. Stable `reason` codes
include `issuer-mismatch`, `pkce-unsupported`, `response-type-unsupported` and
`invalid-endpoint` (other document defects use `invalid-metadata`). Discovery
failures use `json`/`invalid-json`, `http`/`http-error` (with numeric `status`), or
`network`/`network-error`. Ordered `failures` preserve each failed fallback attempt;
the first validation defect takes precedence, otherwise the first failure wins.
A successful fallback returns normally. Caller cancellation preserves the original
signal reason. Only phase/category/reason/status/failures are safe diagnostic
fields; messages can contain private provider details.

Pass `expectedIssuer: policy.issuer` to `discoverOAuthMetadata` to probe only that exact advertised authorization server. An absent pin fails before authorization-server probes; duplicate pins are tried once. The same pin is enforced for cached results. Without a pin, discovery retains multi-server fallback.

Discovery is required and must enforce host issuer trust and network policy.
The API additionally checks resource/issuer binding, HTTPS endpoints, authorization
code support and S256 PKCE. Completion uses the required injected fetch policy and
rejects redirects. Static clients support `none`, `client_secret_post` and
`client_secret_basic`; this API never registers a client dynamically. The exact
HTTPS redirect, fixed query parameters, state and issuer are checked before code
exchange. Issuer is mandatory when advertised by discovery.

Completion returns only the resource after the conditional commit succeeds.
Errors omit callback, endpoint and storage exception details. To use the saved
grant, have your existing host-owned `oauth: { provider }` read the persisted
session for that same user/server. Tokens are never returned in public results.
