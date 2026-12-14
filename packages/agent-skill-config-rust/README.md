# Agent Skill Config Rust

Find, install, and temporarily share skills across coding agents. Resolve project and user skill references, place them in native agent directories, and clean up run-scoped bridges. This private Rust implementation exposes native bindings; its supported surface and host requirements are described below.

```mermaid
flowchart LR
    Input["Skill reference"] --> Work["Resolve and install in Rust"]
    Work --> Output["Agent-native skill directory"]
```

## What you can do

| Capability                                                    | Node API                                                                                             |
| ------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| Supported agents, aliases and independent configs             | `supportedAgents`, `resolveAgentSupport`, `getAgentConfig`                                           |
| Global and project skill directories                          | `resolveSkillDir`                                                                                    |
| Project-first skill reference lookup                          | `resolveSkillReference`, `resolveSkillReferenceAsync`                                                |
| Discover user and system skills through a supplied filesystem | `discoverSkillsAsync`                                                                                |
| Render a Codex-style Markdown skill catalog                   | `renderSkillCatalog`                                                                                 |
| Independent run-owned Git exclude blocks                      | `appendExcludeBlock`, `removeExcludeBlock`, `appendExcludeBlockAsync`, `removeExcludeBlockAsync`     |
| Install bundled skills without overwriting user files         | `configure`, `unconfigure`                                                                           |
| Install named skills with explicit overwrite control          | `installSkill`                                                                                       |
| Temporarily copy selected skills into a spawning agent        | `bridgeActiveSkills`, `cleanupBridgedSkills`, `bridgeActiveSkillsAsync`, `cleanupBridgedSkillsAsync` |

## Get started

```typescript
import { resolveSkillReference } from "@poe-code/agent-skill-config-rust";

const skill = resolveSkillReference("claude/review", process.cwd(), "/home/me");
if (skill.kind === "resolved") console.log(skill.sourcePath);
```

## Usage notes

Find and install coding-agent skills, protect user files, and keep temporary Git
ignore rules scoped to one run.
The portable Rust core derives skill directories from the declarative agent
catalog and uses only the standard library and own path crates. Async operations
share the caller's public `@poe-platform/safe-fs` runtime and filesystem contracts.

Bare names search `.poe-code/skills` in project and user scope. Agent-prefixed
names use that agent's configured directories, with case-insensitive agent aliases
and exact skill-name casing. Failed lookups report the ordered paths searched.
Unexpected filesystem errors preserve their original Node exception identity.
Async lookup uses the supplied `fs`, `cwd`, `homeDir` and optional `signal`.
It shares Rust validation and search plans with synchronous lookup and uses the
existing filesystem bridge for provider operations and cancellation.

`discoverSkillsAsync([".agents/skills"], runtime)` loads direct user skills and the
`.system` subdirectory of each root, preserving distinct same-name skills and
deduplicating repeated file paths. Rust owns traversal, file admission and system
root selection; the host performs filesystem calls. `renderSkillCatalog(files)`
parses YAML and renders names, descriptions, paths and usage guidance entirely in
Rust. It uses the same Markdown templates as the TypeScript implementation,
excludes instruction bodies and explicit-only skills, and reports invalid metadata.
Rust callers can use `discovery::Machine` and `skill_catalog::render` directly
without JavaScript or Node.

Configuration defaults to global scope; named installation defaults to local.
Installation rejects ambiguous names and reports an existing skill before any
mutation unless `force` is set. Dry runs retain the same preflight checks while
leaving files unchanged. Unconfiguration preserves modified bundled files unless
forced and only removes an empty shared skills root. Mutation observers receive
the same labels, details and outcomes as the original SDK.

Active bridges resolve the whole reference batch before copying, report local,
global, self-reference and same-name collisions, and copy nested binary assets.
They reject symbolic links beneath the workspace/source root. Unmodified copies
are shared by overlapping runs; a changed source is not reused. Cleanup checks
the ownership token and tree fingerprint, preserves user replacements and changed
copies, and removes only owned empty parents. Git bookkeeping failures roll back
copies; exclude cleanup must succeed before targets are removed. Original
manifests have idempotent cleanup, and serialized manifests retain duplicate-run
exclude IDs.

Async bridges use the supplied filesystem capability and serialize operations
per provider. Rust owns claims, fingerprints, copying, rollback and reference
counts; the host supplies filesystem calls, paths, promises and original errors.
Shared copies survive until the last owning manifest is cleaned. Serialized
manifests recover their in-process ownership through `bridgeId`; cleaning with a
different provider cannot remove another provider's copies. Rollback releases
owned copies even after cancellation.

Async discovery loads direct child `SKILL.md` files, preserves directory order,
sorts child names by UTF-16 units and deduplicates successfully loaded paths.
Rust owns traversal and file admission; the host retains filesystem operations,
decoding, cancellation and original exception identities. Symbolic-link roots
and nonregular skill files are rejected. Pass `fs`, `cwd` and `homeDir`, with an
optional `signal`; `nativePaths` retains the original direct-filesystem mode.

This additive experimental workspace exposes the current Node SDK API without
runtime imports from the original skill package. Its packed Node entry point and
strict declarations are checked independently from the source workspace.
Full malformed/accessor fidelity, resource-bound compatibility, Python bindings and cross-platform artifacts
remain in progress. Small native Node lookups, discovery and configuration cycles
are slower than the existing SDK in measured samples.
Existing applications continue to use the original TypeScript package.
