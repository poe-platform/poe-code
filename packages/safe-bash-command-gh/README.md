# gh

Bring repository work into the same shell workflow that inspects files and produces changes. With a trusted HTTP transport, `gh` lets an agent read issues, work with pull requests, inspect Actions, and manage supported release operations without a separate tool adapter for each API call.

Use the built-in in-memory backend to exercise offline workflows. Real GitHub access is an explicit host integration, with credentials kept outside the agent's shell.

```mermaid
flowchart LR
    Input["A repository task from an agent workflow"] --> Action["Choose offline state or trusted HTTP"]
    Action --> Result["Issue, pull-request, or release work"]
```

| Task               | Use                                        |
| ------------------ | ------------------------------------------ |
| List pull requests | `gh pr list --repo octocat/Hello-World`    |
| List issues        | `gh issue list --repo octocat/Hello-World` |
| Call the REST API  | `gh api repos/octocat/Hello-World`         |

## Use it in Safe Bash

With an existing Safe Bash `Shell`, register this plugin when the command is not already installed. File paths in the examples refer to that shell's virtual filesystem.

```ts
import { ghCommands } from "@poe-platform/safe-bash/commands/gh";

shell.use(ghCommands());
const result = await shell.exec("gh pr list --repo octocat/Hello-World");
console.log(result.exitCode, result.stdout);
```

## Behavior and limits

The example uses seeded in-memory data and does not contact GitHub. To connect real repositories, supply `ghCommands({ http: trustedTransport })`. HTTP mode uses GitHub responses and never falls back to the offline backend. Select a repository with `-R OWNER/REPO`, `GH_REPO`, a repository URL, or a virtual Git remote.

Remote commands cover repository administration, search, PR/issue lifecycle, Projects v2, releases/assets, Actions workflows/logs/artifacts, and other supported REST operations. `--json`, `--jq`, and `--template` format GitHub data; Projects use `--format json`. Pagination shares request and byte budgets, and GraphQL errors fail even with HTTP 200. Unknown flags and malformed boolean or integer values fail instead of being silently accepted. Count limits require complete non-negative decimal integers within JavaScript’s safe integer range. HTTP Git cloning/checkout, interactive editors, SSH sessions, and native extensions require unavailable host capabilities and fail explicitly. Shell (`!`) aliases also fail explicitly; ordinary aliases expand to supported `gh` commands. Offline extension install/list/remove manage simulated metadata only; create, exec, browse, and upgrade fail without claiming to run native tools. Offline Codespaces support create/list/view/stop/delete metadata operations; other operations fail explicitly. Browser opening requires `openBrowser`.

`gh api` accepts raw strings with `-f` and typed values with `-F`, including repository placeholders such as `-F 'name={owner}/{repo}/{branch}'` and empty arrays with `-F 'labels[]'`. With `--input payload.json` (or `--input -`), the body is sent unchanged and field flags become URL query parameters.

`gh api --preview cors` (or `-p cors`) requests preview media types. Use `--cache 1h` to reuse successful responses within the same backend, filesystem, and trusted transport; cached responses still count against command budgets. `--verbose` prints request and response diagnostics to stdout. Choose only one of `--jq`, `--template`, `--silent`, and `--verbose`.

Generate shell completion with `gh completion --shell bash` (also `zsh`, `fish`, or `powershell`). The scripts ask `gh` for context-specific command, flag, and enumerated flag-value suggestions. `gh help pr list` and `gh pr list --help` show command-specific usage and flags from the GitHub CLI 2.67.0 command catalog. Help and completion stay local; they do not query GitHub or change repository state.

## Keep credentials in the host

The HTTP callback owns authentication. Keep its credential in a trusted closure, outside shell environment variables, virtual files, model input, and backend state. HTTP mode ignores `defaultToken`, rejects agent-supplied credential headers and URL credentials, and blocks credential retrieval or mutation through `gh auth`. `gh auth status` reports external management without claiming a verified account.

The transport must restrict HTTPS hosts and permitted operations, validate pagination URLs and every redirect before attaching credentials, and sanitize returned headers, bodies, errors, and logs. All returned response data is agent-readable. Authentication isolation does not restrict which GitHub changes the transport permits.

`gh attestation download FILE -R OWNER/REPO` (or `--owner ORG`) fetches bundles and overwrites `<algorithm>:<digest>.jsonl` in the virtual working directory. It supports SHA-256/SHA-512, `--limit`, `--predicate-type`, and `--hostname`, with shared HTTP, file, and byte limits. Downloading does not verify signatures. OCI artifact retrieval requires an unavailable registry client; `attestation trusted-root` fails explicitly because injected HTTP alone cannot establish TUF trust.

HTTP secret encryption uses GitHub-compatible sealed boxes by default and requires WebCrypto X25519. Attestation and release verification require an explicit trusted `openssl.verifyAttestationSignature` provider that verifies the complete bundle and trust policy; offline verification simulations are never used. Release verification passes the resolved Git object SHA as the release subject, while file verification passes actual virtual file bytes. Set request, input, and output limits for the intended workload. `maxOutputBytes` covers stdout and stderr together, including HTTP error bodies. Output that exceeds the remaining budget is rejected before encoding; failure may add only the fixed 34-byte `gh: gh output byte limit exceeded` diagnostic (including its newline).

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command composition.
