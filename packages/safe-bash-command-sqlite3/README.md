# sqlite3

Answer questions about a dataset with SQL inside the shell. `sqlite3` combines queries, imports, and formatted output over a virtual database, so an agent can join records or compute summaries without writing a separate data-analysis program.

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

Add the plugin to an existing shell. File operands refer to files already present in that shell’s filesystem:

```ts
import { sqlite3Commands } from "@poe-platform/safe-bash/commands/sqlite3";

shell.use(sqlite3Commands());
const result = await shell.exec('sqlite3 :memory: "SELECT 6 * 7;"');
console.log(result.stdout);
```

## Behavior and limits

Databases use SQLite Format 3 persistence on the supplied filesystem. SQL and dot-command behavior follows the supported engine profile; extension loading and host-facing operations are subject to that profile. Use command limits for large inputs and output.

SQL features include recursive CTEs, window functions, JSON operations, transactions, triggers and views. CSV/JSON output and import commands support data exchange. FTS5 is a limited in-memory subset and does not support binary persistence; advanced FTS syntax fails explicitly. Foreign-key enforcement must be enabled with `PRAGMA foreign_keys=ON`; deferred constraints are unsupported.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command registration.
