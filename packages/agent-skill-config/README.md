# Agent Skill Config

Reuse a skill you already have when a task switches agents or projects. Agent Skill Config resolves named skills, finds the selected agent's native directory, and installs or temporarily bridges the instructions there.

Use it in a task launcher that accepts skill references instead of asking users to copy folders manually. Run-scoped bridges can be cleaned up afterward, while project and user references follow the documented lookup order.

```mermaid
flowchart LR
    Need["Task requests an existing skill"] --> Work["Resolve project or user skill and bridge it"]
    Work --> Result["Selected agent can use the<br/>skill for this run"]
```

## Skill References

Skill refs use one of two forms:

```text
"<name>"              # bare: poe-code-native skill
"<agentId>/<name>"    # agent-prefixed: agent-native skill
```

Examples:

| Ref                       | Source                                                               |
| ------------------------- | -------------------------------------------------------------------- |
| `"my-helper"`             | `~/.poe-code/skills/my-helper` or `<cwd>/.poe-code/skills/my-helper` |
| `"claude/my-helper"`      | `~/.claude/skills/my-helper` alias for `claude-code`                 |
| `"claude-code/my-helper"` | `~/.claude/skills/my-helper` canonical id                            |
| `"codex/my-helper"`       | `~/.codex/skills/my-helper`                                          |

The agent token accepts canonical ids, aliases, and any casing. It is normalized with `resolveAgentId` from `@poe-code/agent-defs`. The token is not the source agent's native directory name; the source path always comes from `agentSkillConfigs[canonicalId]`, so aliases map to the directory owned by that canonical agent.

## Resolution

Resolution is per ref. Project scope beats user scope; first hit wins.

Import the asynchronous APIs from `@poe-code/agent-skill-config/runtime` in Workers without `nodejs_compat`. This entrypoint uses portable paths, Web cryptography, and the supplied filesystem.

Use `resolveSkillReferenceAsync(ref, { fs, cwd, homeDir, signal? })` for a canonical safe-fs provider, including in-memory and restricted views. Read the resolved `SKILL.md` through the same provider. The main entrypoint also exports it as `resolveSkillReference`. Synchronous host compatibility is available from `@poe-code/agent-skill-config/node`.

`renderSkillCatalog(await discoverSkillsAsync(directories, runtime))` produces a Codex-style Markdown catalog inside `<skills_instructions>`, with names, descriptions, file locations and skill usage guidance. Distinct files with the same skill name remain visible. It omits instruction bodies and skills marked `disable-model-invocation: true`, reports invalid frontmatter under `### Skill diagnostics`, and returns `undefined` for an empty catalog. Both runtime and Node entrypoints export it. Prompt text is bundled from Markdown templates, so rendering needs no host filesystem access.

Bare `<name>`:

1. `<cwd>/.poe-code/skills/<name>`
2. `~/.poe-code/skills/<name>`

Prefixed `<agentId>/<name>`:

1. `<cwd>/<agentId-local-skill-dir>/<name>`, for example `<cwd>/.claude/skills/<name>`
2. `~/<agentId-global-skill-dir>/<name>`, for example `~/.claude/skills/<name>`

Per-agent skill directories come from `agentSkillConfigs` in `configs.ts`; resolvers do not hard-code native agent paths.

## Bridge Contract

For injectable providers, use `bridgeActiveSkillsAsync(spawnAgentId, refs, runId, runtime)` and `cleanupBridgedSkillsAsync(manifest, runtime)`, where `runtime` has `{ fs, cwd, homeDir, signal? }`. Copies, ownership checks, cleanup, and Git exclude mutations use that provider without native Git or host filesystem fallback. Ownership is isolated by provider and cleanup preserves modified targets. The main entrypoint exports these asynchronous functions as `bridgeActiveSkills` and `cleanupBridgedSkills` too. Synchronous positional APIs remain available from `@poe-code/agent-skill-config/node`.

At spawn time, `await bridgeActiveSkills(spawnAgentId, refs, runId, { fs, cwd, homeDir })` resolves every ref, then copies each resolved source folder into the spawning agent's native local skill directory under `cwd`, keyed by source basename:

```text
<cwd>/<spawn-agent-local-skill-dir>/<source-basename>
```

The source ref's agent prefix never appears in the target path. For a Claude Code spawn, both `"codex/my-helper"` and `"my-helper"` target `.claude/skills/my-helper`.

Resolution failures abort the whole bridge before any copy. Error messages distinguish:

| Kind            | Meaning                                                                              |
| --------------- | ------------------------------------------------------------------------------------ |
| `malformed`     | Bad syntax; expected `"<name>"` or `"<agentId>/<name>"`.                             |
| `unknown-agent` | Agent token does not resolve to a supported agent; the error lists supported agents. |
| `not-found`     | No skill folder exists at any tier; the error lists searched paths in order.         |

Collisions never abort. The bridge emits one `BridgeWarning` per skipped ref, leaves no state for that ref, and continues the batch.

| Warning kind            | Skip condition                                                         |
| ----------------------- | ---------------------------------------------------------------------- |
| `local-collision`       | Target folder already exists in the spawning agent's local skill dir.  |
| `global-collision`      | Target folder already exists in the spawning agent's global skill dir. |
| `self-reference`        | The spawning agent references its own native skill.                    |
| `intra-batch-collision` | Two refs produce the same target basename; first input ref wins.       |

Native skills are never overwritten. Callers, including the spawn runner, surface `manifest.warnings` through the design-system warning channel before launching the agent.

`cleanupBridgedSkills(manifest)` removes only bridge-created targets and empty parent directories recorded in the manifest. It is idempotent.

When bridge creates entries inside a git repository, `.git/info/exclude` gets a per-run marked block containing only successfully bridged target entries. Cleanup removes only that run's marked block.

## Validation and safety

- Skill names are canonical path tokens. Blank names and names with surrounding whitespace are rejected.
- Project skill stat errors are surfaced instead of falling back to a user-scope skill with the same name.
- Bridged source skill directories must contain only supported filesystem entries.
- The bridge detects source-skill changes and does not reuse stale active targets after the source changes.
- Cleanup removes duplicate-run exclude blocks after a manifest is cloned.
- Workspace-root checks allow the normal macOS `/var` system alias but still reject user-controlled symlink escapes.

## Installing arbitrary skills

`installSkill(agentId, { name, content }, options)` writes one `SKILL.md` file into the selected native skill directory for the agent. `options.scope` is `local` or `global`; callers may also pass `cwd`, `homeDir`, `dryRun`, `fs`, and mutation observers. The higher-level `poe-code skill install` CLI and `poe-code` SDK export use this same path, so validation and dry-run behavior match declarative skill configuration.

## API

```ts
import {
  bridgeActiveSkills,
  cleanupBridgedSkills,
  resolveSkillReference,
  configure,
  unconfigure,
  installSkill,
  resolveAgentSupport,
  getAgentConfig,
  resolveSkillDir,
  supportedAgents
} from "@poe-code/agent-skill-config";
```

Exported types include `AgentSkillConfig`, `AgentSupportResult`, `SkillScope`, `SkillResolution`, `SkillResolutionFailure`, `SkillSource`, `BridgeEntry`, `BridgeManifest`, `BridgeWarning`, `BridgeWarningKind`, `ApplyOptions`, `SkillFile`, `InstallSkillOptions`, and `InstallSkillResult`.

`agentSkillConfigs` is internal and is not exported.

The asynchronous skill APIs accept a caller-owned `FuseFileSystem` through `SkillRuntimeOptions.fs`. Discovery, bridging, and cleanup use that same native filesystem; keep it open until all bridge manifests are cleaned, then call `destroy()`.

## CLI Commands

| Command                      | Purpose                                                                                             |
| ---------------------------- | --------------------------------------------------------------------------------------------------- |
| `poe-code skill install`     | Install one `SKILL.md` for an agent. Use `--name`, `--file`, `--local`, `--global`, or `--yes`.     |
| `poe-code skill configure`   | Create the native skill directory layout for an agent. Supports `--local`, `--global`, and `--yes`. |
| `poe-code skill unconfigure` | Remove native skill directories. Use `--force` to remove a non-empty directory.                     |

## Config Options

This package exposes no user-facing config options.

Internal agent skill config has two fields: `localSkillDir` and `globalSkillDir`. Callers can read supported resolved config through `resolveAgentSupport()` or `getAgentConfig()`, and can turn a resolved config into an absolute path with `resolveSkillDir()`.
