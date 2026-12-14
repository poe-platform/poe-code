# Structured data queries

Transform JSON and supported structured formats with jq-style filters. Safe Bash’s jq and restricted yq profile share a parser, decimal values, interpreter, and query sessions.

```mermaid
flowchart LR
    A["Structured values"]
    B["Filter, select, reduce, transform"]
    C["Result values or stream events"]
    A --> B --> C
```

| Task                  | Supported building blocks                           |
| --------------------- | --------------------------------------------------- |
| Select values         | Paths, projections, membership, `INDEX`             |
| Transform collections | `map`, `reduce`, `foreach`, recursive `def`         |
| Work with text        | Regex matching, substitutions, Unicode code points  |
| Process streams       | `tostream`, `fromstream`, `truncate_stream`         |
| Handle dates          | UTC conversions and timezone-aware local formatting |

## Use it

Register [jq](../safe-bash-command-jq/README.md), then run:

```sh
printf '{"items":[{"name":"Ada"},{"name":"Grace"}]}' | jq '[.items[].name]'
```

Use [yq](../safe-bash-command-yq/README.md) for its supported format conversions. Internal importers can use `jsonValues` with streamed string/container events when values should be staged instead of collected.

## Behavior and limits

Query sessions preserve order, cooperative cancellation, and UTF-8 byte accounting. `env` and `$ENV` see only the supplied command environment; standalone sessions default to an empty environment. Returned ordinary objects, arrays, and strings are materialized unless streamed events are selected. Treat streamed parsing output as provisional until parsing finishes successfully. Python and JavaScript import profiles have distinct number and decoding rules.

See [the query API](src/query-core.ts) for internal session types.
