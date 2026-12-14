# Poe Code configuration utilities

Find out which settings an agent run will use before chasing a configuration problem. These utilities show effective Poe Code settings and open the right configuration file, so you can resolve project-versus-global differences without guessing which file won.

Shared instruction and skill locations help you reuse the same project guidance across supported agents rather than maintaining a separate copy for each one.

```mermaid
flowchart LR
    Global["Global settings"] --> Resolve["Resolve configuration"]
    Project["Project settings"] --> Resolve
    Overrides["Environment and command overrides"] --> Resolve
    Resolve --> Inspect["Inspect effective settings"]
    Inspect --> Edit["Edit the intended source"]
```

## Inspect and edit settings

| Task                               | Command                                |
| ---------------------------------- | -------------------------------------- |
| Locate configuration files         | `poe-code utils config`                |
| See inputs and the resolved result | `poe-code utils config show`           |
| Create a project configuration     | `poe-code utils config init`           |
| Edit the selected configuration    | `poe-code utils config edit`           |
| Edit global settings explicitly    | `poe-code utils config edit --global`  |
| Edit project settings explicitly   | `poe-code utils config edit --project` |

Global settings live at `~/.poe-code/config.json`; project settings live at `<cwd>/.poe-code/config.json`. Editing uses `$EDITOR` or `$VISUAL`. Without a scope flag, the editor uses the project file when present, otherwise the global file.

## Choose models

Set a fallback model and optional agent-specific overrides in your configuration:

```json
{
  "models": {
    "default": "<fallback-model-id>",
    "codex": "<codex-model-id>"
  }
}
```

Replace the placeholders with model identifiers available to your provider. A command-line `--model` overrides the configured agent model, which overrides `models.default`, followed by the provider's built-in default.

```sh
poe-code spawn codex "Summarize this repository" --model <model-id>
```

See [Poe Code Config](packages/poe-code-config/README.md) for merge and resolution rules.

## Share agent instructions

```sh
poe-code utils symlink agents
```

This makes `AGENTS.md` canonical and links `CLAUDE.md` to it. If only `CLAUDE.md` exists, it is renamed first. If both files are regular files, the command stops so you can reconcile them. Use `--cwd <dir>` to target another project.

## Share skills

```sh
poe-code utils symlink skills --local
```

This moves Claude skill directories into `.agents/skills` and links `.claude/skills` back to that location. Use `--global` for the corresponding directories under your home directory. Without a scope, the command prompts; `--yes` chooses the global default.

See the [command guide](docs/README_FULL.md) for other Poe Code workflows.
