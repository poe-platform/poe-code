# Agent Eval

Choose an agent or model using the tasks your team actually needs it to solve. Agent Eval runs a task matrix in separate repository clones, scores each result with your oracle and optional judge, and produces reports you can compare.

Use it before changing a default agent, prompt, or model. Reusable tasks and checked solutions make the comparison repeatable; the scoring rules remain yours to define.

```mermaid
flowchart LR
    Need["Representative tasks and candidate agents"] --> Work["Run each task and apply your scoring rules"]
    Work --> Result["Compare results before changing defaults"]
```

## CLI Quickstart

```sh
cd ../poe-code-eval
poe-code eval run --agent claude-code --model <model-id>
poe-code eval report
```

## Environment Variables

`agent-eval` does not define package-level environment variables. Scorer commands receive per-run variables such as `CLONE_DIR` and `ORACLE_DIR`; configure agent credentials through the selected poe-code agent/provider instead.

## Configuration

Configuration lives at `<source>/.poe-code-eval.json`.

Supported keys:

- `judge`: default judge override with non-blank `agent` and `model`.
- `out`: non-blank output directory for matrix runs and reports, relative to the source directory unless absolute.
- `weights`: scoring weights with finite `tests` and `judge` values from `0` through `1`.
- `clone_cache_dir`: optional non-blank shared clone cache directory, or `null`.

## CLI Commands

| Command                | Purpose                                         |
| ---------------------- | ----------------------------------------------- |
| `poe-code eval run`    | Run an eval matrix for one or more agents.      |
| `poe-code eval report` | Render run reports as table, Markdown, or JSON. |
| `poe-code eval init`   | Create a minimal eval folder.                   |
| `poe-code eval check`  | Verify an eval oracle against its solution.     |
| `poe-code eval lint`   | Lint eval metadata without cloning targets.     |

## Authoring an eval

Start from the CLI template, then edit the generated task prompt and oracle:

```sh
poe-code eval init my-task --target-repo https://github.com/owner/repo.git
cd my-task
# edit plan.md, oracle/tests/, oracle/solution/
poe-code eval check .
poe-code eval lint .
```

`poe-code eval init` creates `eval.yaml`, `plan.md`, `oracle/tests/example.test.ts`, `oracle/solution/`, and `starter/`. `eval.yaml` defines metadata, target repo/ref, budgets, judge rubric, weights, and optional verification. Required strings must be non-blank, budgets must be positive integers, timeouts must be non-negative integers, weights must be finite numbers from `0` through `1`, and the judge rubric must contain at least one non-blank line. `plan.md` contains YAML frontmatter with `kind` plus the task body dispatched to the agent or workflow. `starter/` is copied into the cloned target before dispatch when present.

By default, the scorer is the vitest convention: tests live in `oracle/tests/`, receive `CLONE_DIR` and `ORACLE_DIR` environment variables, and run automatically with `vitest run`. Use `CLONE_DIR` to inspect the agent's edited target clone and `ORACLE_DIR` to read oracle assets.

```ts
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const CLONE_DIR = process.env.CLONE_DIR!;
const ORACLE_DIR = process.env.ORACLE_DIR!;

describe("example", () => {
  it("agent created the expected file", () => {
    const actual = readFileSync(join(CLONE_DIR, "OUTPUT.md"), "utf8");
    const expected = readFileSync(join(ORACLE_DIR, "solution", "OUTPUT.md"), "utf8");
    expect(actual).toBe(expected);
  });
});
```

Set `scorer.command` in `eval.yaml` when you need a non-vitest scorer, such as a Python target, `cargo test`, or a custom validation script. Custom scorers run inside the clone and still receive `CLONE_DIR` and `ORACLE_DIR`; they must write the configured result file.

Per-case scorer output is written to each run's `result.json` under `tests.cases`. Report loading validates `result.json` and `trace.json` artifacts, rejects malformed numeric ranges and mismatched aggregate cells, and only reads canonical files from the configured output directory.

## Output formats

`poe-code eval report` supports `--format table`, `--format md`, and `--format json`. `poe-code eval run` also honors the process output format selected by Toolcraft (`terminal`, Markdown, or JSON) so forwarded CLI output remains machine-readable when requested.

## Plan kinds

- `plan`: dispatches the `plan.md` body directly to the selected agent.
- `pipeline`: dispatches `poe-code pipeline run --plan <plan> --agent <agent> --model <model>`.
- `superintendent`: dispatches `poe-code superintendent run <plan> --agent <agent> --model <model>`.
- `experiment`: dispatches `poe-code experiment run --doc <plan> --agent <agent> --model <model>`.

## Integration notes

This is a private workspace package. The public CLI entry is registered by the root `poe-code` package.
