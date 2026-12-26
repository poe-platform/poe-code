# sqlite3

Answer questions about a dataset with SQL inside the shell. `sqlite3` combines queries, imports, and formatted output over a virtual database, so an agent can join records or compute summaries without writing a separate data-analysis program. Store JSON as SQLite-compatible binary blobs with `jsonb(value)` and convert it back with `json(value)`; JSON paths and table functions also accept these blobs.

Use JSON or CSV output to pass the result to another tool, and transactions when several database edits belong together.

```mermaid
flowchart LR
    Need["Dataset and a question to answer"] --> Action["sqlite3: query, join, or summarize"]
    Action --> Result["Results for a report or next tool"]
```

| Task        | Command                                        |
| ----------- | ---------------------------------------------- |
| Run a query | `sqlite3 :memory: "SELECT 6 * 7;"`             |
| List tables | `sqlite3 data.db ".tables"`                    |
| Return JSON | `sqlite3 -json data.db "SELECT * FROM items;"` |

## Use in Safe Bash

Install the checked standalone tarball with public Safe Bash and SafeFS. The `CI safe-bash-command-sqlite3` workflow publishes a `standalone-sqlite3-<commit>` artifact containing the tarball and `pack.json` with its version, source commit, and SHA-512 integrity. Copy that tarball into your deployment artifacts (named `sqlite3.tgz` below); installation needs only public npm, with no GitHub Packages credentials:

```sh
npm install --registry=https://registry.npmjs.org @poe-platform/safe-bash@1.0.157 @poe-platform/safe-fs@1.0.157 @poe-platform/safe-bash-command-sqlite3@file:./sqlite3.tgz
```

The standalone package shares the host shell's Contracts and SafeFS runtime. It does not add SQLite to Safe Bash's defaults or restore the removed `safe-bash/commands/sqlite3` export. Add the plugin explicitly; file operands use the same filesystem as the other commands:

```ts
import { sqlite3Commands } from "@poe-platform/safe-bash-command-sqlite3";

shell.use(sqlite3Commands());
const result = await shell.exec('sqlite3 :memory: "SELECT 6 * 7;"');
console.log(result.stdout);
```

## Behavior and limits

Databases use SQLite Format 3 persistence on the supplied filesystem. SQL and dot-command behavior follows the supported engine profile; extension loading and host-facing operations are subject to that profile. Use command limits for large inputs and output.

The built-in engine supports the main and temporary schemas. `ATTACH` and `DETACH` fail explicitly as unsupported operations. An injected engine receives these statements and can execute them if it supports attached databases.

SQL features include recursive CTEs, window functions, JSON operations, transactions, triggers and views. CSV/JSON output and import commands support data exchange. RTree virtual tables support an integer ID and one to five coordinate pairs, outward-rounded coordinates, bounded row scans, and SQLite-compatible database persistence; auxiliary columns and custom geometry callbacks are unsupported. RTree is optional in upstream SQLite builds (`SQLITE_ENABLE_RTREE`). FTS5 is a limited in-memory subset and does not support binary persistence; advanced FTS syntax fails explicitly. Foreign-key enforcement must be enabled with `PRAGMA foreign_keys=ON`; deferred constraints are unsupported.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command registration.
