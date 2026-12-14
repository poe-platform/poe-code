# Agent Hook Config Rust

Reuse supported agent hooks in a native runner without maintaining a second set by hand. This private Rust implementation reads hook settings, translates supported events or selects a link strategy, and records what the run generated.

It is useful when launching another agent should carry over existing automation without replacing the user's handlers. The generated-hook manifest gives cleanup a precise target when the run ends.

```mermaid
flowchart LR
    Need["Existing hooks you want for one run"] --> Work["Translate supported events and<br/>mark generated hooks"]
    Work --> Result["Use target hooks, then remove<br/>generated entries"]
```

## What you can do

| Capability                                             | API                                                       |
| ------------------------------------------------------ | --------------------------------------------------------- |
| Supported agents, aliases and transform pairs          | `Catalog`                                                 |
| Event, handler and placeholder rules                   | `event_mappings`, `handler_rules`, `placeholder_rewrites` |
| Ordered transformation, drops and stable generated IDs | `transform_hooks`                                         |
| Parsed hook records with original handler fields       | `files::read_settings`                                    |
| Preserve user handlers and replace generated handlers  | `files::mutate_file`                                      |
| Check whether an existing file is fully generated      | `files::is_fully_generated`                               |
| Portable home and scope decisions                      | `paths::plan_hook_path`                                   |
| Read selected scopes and atomically write hook files   | `io::read_hooks`, `io::write_hooks`                       |
| Link same-format hooks with generated-file rollback    | `links::symlink_hooks`                                    |
| Own overlapping runs, rollback and selective cleanup   | `bridge::Bridge`                                          |

## Get started

```rust
use agent_hook_config_rust::Catalog;

let catalog = Catalog::builtins().expect("valid agent definitions");
let source = "claude".encode_utf16().collect::<Vec<_>>();
let target = "codex".encode_utf16().collect::<Vec<_>>();
let mappings = catalog.event_mappings(&source, &target).expect("known agents");
assert!(mappings.iter().any(|mapping| mapping.target_event.is_some()));
```

```typescript
import { transformHooks } from "@poe-code/agent-hook-config-rust";

const result = transformHooks(
  [
    {
      event: "PreToolUse",
      matcher: "Bash",
      handler: {
        type: "command",
        command: "${CLAUDE_PROJECT_DIR}/check"
      }
    }
  ],
  "claude",
  "codex",
  { runId: "check" }
);
```

## Usage notes

Translate coding-agent hooks while preserving user-authored configuration.
The portable Rust core derives paths, hook events, handler types and placeholder
rules from the agent catalog's declarative definitions. It needs only the standard
library and own path crates.

Transformations replace project/plugin placeholders, retain matcher and handler
ordering, and record each unsupported source by its input index. File mutations
retain unrelated fields and user handlers, distinguish missing and empty matchers,
and validate generated markers and finite timeouts before writing.

The initial Node transformation bridge is slower than the existing SDK for small
hooks. It remains experimental. Bridge manifests retain independent ownership for
overlapping runs, including callers using the same run ID. Cleanup removes owned
generated handlers and Git exclude blocks, preserves user handlers and existing
empty groups, and is idempotent for the original manifest. Failed preparation
releases ownership; recursive filesystem callback entry is rejected.
