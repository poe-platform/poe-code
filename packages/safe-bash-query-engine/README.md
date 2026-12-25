# Structured data queries

Let a script select the useful part of a structured response instead of carrying the entire document into the next step. This engine evaluates jq-style filters for Safe Bash's jq and restricted yq profile.

Command authors share the parser, decimal values, interpreter, and query sessions, so common query behavior does not need to be implemented separately for each input format. The supported language profile below defines which filters a workflow can rely on.

```mermaid
flowchart LR
    A["Structured values"]
    B["Filter, select, reduce, transform"]
    C["Result values or stream events"]
    A --> B --> C
```

| Task                  | Supported building blocks                           |
| --------------------- | --------------------------------------------------- |
| Select values         | Paths, membership, `INDEX`, `JOIN`, `normals`, `finites`             |
| Transform collections | `map`, `reduce`, `foreach`, recursive `def`         |
| Work with text        | `trimstr`, regex matching, substitutions, Unicode code points, `toboolean` |
| Process streams       | `add(filter)`, `skip`, `limit`, `tostream`, `fromstream`, `truncate_stream`         |
| Handle dates          | UTC conversions and timezone-aware local formatting |

## Use it

Register [jq](../safe-bash-command-jq/README.md), then run:

```sh
printf '{"items":[{"name":"Ada"},{"name":"Grace"}]}' | jq '[.items[].name]'
```

Use [yq](../safe-bash-command-yq/README.md) for its supported format conversions. Internal importers can use `jsonValues` with streamed string/container events when values should be staged instead of collected.

## Behavior and limits

`ltrimstr` and `rtrimstr` follow jq 1.8.2: both operands must be strings. Non-string operands raise catchable `startswith() requires string inputs` or `endswith() requires string inputs` errors, respectively, instead of the pass-through behavior of older jq versions.

Query sessions preserve order, cooperative cancellation, and UTF-8 byte accounting. `env` and `$ENV` see only the supplied command environment; standalone sessions default to an empty environment. Returned ordinary objects, arrays, and strings are materialized unless streamed events are selected. Treat streamed parsing output as provisional until parsing finishes successfully. Python and JavaScript import profiles have distinct number and decoding rules.

See [the query API](src/query-core.ts) for internal session types.
