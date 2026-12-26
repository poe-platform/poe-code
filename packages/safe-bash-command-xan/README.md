# xan

Answer a question about a CSV without starting a separate analysis program. `xan` selects columns, filters rows, joins tables, and computes summaries, so an agent can turn a raw export into the few records or totals that matter.

Use JSON output when the next tool needs structured results, or keep the work in CSV for another table-processing step.

```mermaid
flowchart LR
    Need["CSV export and a question about it"] --> Action["xan: select, join, or summarize"]
    Action --> Result["Relevant rows or totals for the next decision"]
```

| Task                | Command                                                             |
| ------------------- | ------------------------------------------------------------------- |
| Preview a CSV      | `xan view --cols 80 data.csv` |
| Select columns      | `xan select name,score data.csv`                                    |
| Search and highlight | `xan search -riHs name 'alice|bob' data.csv` |
| Count pattern matches | `xan search -s text --patterns queries.txt -c matches -k data.csv` |
| Filter rows         | `xan filter 'score >= 80' data.csv`                                 |
| Group and summarize | `xan groupby category 'sum(score) as total, count() as n' data.csv` |
| Export JSON Lines   | `xan to jsonl data.csv -o data.jsonl`                               |

## Use in Safe Bash

Add the plugin to an existing shell. File operands refer to files already present in that shell’s filesystem:

```ts
import { xanCommands } from "@poe-platform/safe-bash/commands/xan";

shell.use(xanCommands());
const result = await shell.exec("xan select name,score data.csv");
console.log(result.stdout);
```

## Behavior and limits

CSV input accepts LF, CRLF, and CR record endings and skips blank lines. Quoted empty fields are records, and line endings inside quoted fields remain cell content.

`view` (`v`) previews the first 100 rows with row indices, a summary and columns fitted to 80 characters, or the host terminal's `COLUMNS` when available. Use `--cols 40` (also percentages or ratios), `--limit N`, `--all`, or `--expand` to control the preview. `-I`, `-M` and `--hide-headers` hide indices, summary and headers. Themes are `table`, `borderless`, `compact`, `rounded`, `slim` and `striped`; `--color always` forces colors and `-R` colors by column. Control bottom headers with `--repeat-headers auto|never|always`.

`XAN_VIEW_ARGS="-t borderless -S 5 -I"` sets presentation defaults; explicit options override them and `--ignore-env` disables them. `--significance` and `--thousands-sep` format numbers, `--right` selects right-aligned columns, and `--reveal-whitespace` makes whitespace visible. Input control characters are escaped. Pager flags are inert for byte streams; launching a host pager, emoji shortcode conversion, grouped/diff views and tee mode remain unavailable. Previewing preserves input ownership and the configured work, memory and output limits. `table` retains its simple all-row layout. `c` aliases `count`, `t` aliases `transpose`, and each command's `--help` lists its supported options.

Search supports literal, exact, regex, empty/non-empty, URL-prefix, and fuzzy matching; pattern files; replacement and highlighting; match counts, flags, per-pattern breakdowns and unique matches; and before/after context. Regex work, fuzzy comparisons, pattern inputs and buffered context share the command limits. Fuzzy distances range from 1 to 5.

Aggregations accept arithmetic and nested scalar calls, such as `sum(a+b)` and `round(mean(abs(score)), 2)`. Use `agg -R a,b 'sum(_) as total'` to append a total to each row, `agg -C a,b 'sum(_)'` for separate column totals, or `agg -M a,b 'sum(_)'` for a matrix total. `groupby` accepts the same aggregate expressions.

Integer cells and literals retain signed 64-bit precision in expressions and `sum`, `min`, and `max`. Integer arithmetic outside that range returns an error. Fractional or exponential values, division, and statistical averages use floating-point arithmetic.

`stats -q` adds quartiles and a distribution sparkline; `-c` adds cardinality and mode; `-A` enables both. Use `-g category` for grouped statistics and `-R --color never` for a readable report. `-a` estimates cardinality and quartiles with fixed memory using 1,024 cardinality registers and a 2,048-value numeric sample; estimates can differ from upstream's sketches. Exact quartiles and cardinality retain values within the configured memory limit.

Map appends computed columns with `xan map 'n * 2 as double, upper(name) as label' [input]`. Aliases can be quoted; without an alias, the expression becomes the column name. The operand after the expression is always an input file, including names without extensions.

Filter, slice conditions, `select -e`, and map share the same expression language: arithmetic (`+ - * / %`), numeric comparisons (`== != < <= > >=`), string comparisons (`eq ne lt le gt ge`), short-circuit `and`/`or` (`&&`/`||`), `!`, and parentheses. Use `col(0)` or `col(-1)` with headerless input, or `col("Column name", 1)` for the second occurrence of a header.

For example, `xan filter 'abs(score) > threshold and name in ["alice", "bob"]'` combines computed values, column comparisons, and list membership. Lists support indexing (including negative indices), `in`/`not in`, `contains`, `get`, and `len`. String functions include `upper`, `lower`, `trim`, and `split`. `date` parses strict ISO `YYYY-MM-DD` dates for comparison; `year` and `month` extract their components. Custom date formats, datetime/timezone parsing, maps, lambdas, regexes, and IO functions are unsupported.

String equality uses `eq`; numeric `==` casts numeric cells, so `"02" == 2` is true while `"02" eq "2"` is false. Conversion requires valid UTF-8. Command limits bound data and expression processing; the agent command collection already includes xan.

Read gzip and Zstandard CSV files directly, including TSV, CDX, JSON Lines, VCF, GTF/GFF2, SAM, BED and Matrix Market inputs.

Convert XLS/XLSB/XLSX/ODS workbooks, Parquet, JSON, TOML, Markdown tables, NPY matrices, tar text entries and plain text with `xan from`. Choose workbook sheets with `--sheet-name`, select nested JSON with `--root` and `--model`, or control header inference with `--sample-size`. `xan to` exports JSON/JSON Lines, HTML, Markdown, LaTeX, XLSX, NPY and text; `--strings` preserves selected JSON columns as strings. Text conversion expects UTF-8, binary formats stay binary, and archive entries are read without extracting files.

Reshape tables with `pivot`/`unpivot`, forward-fill missing values with `fill`, edit cells with `transform name 'upper(_)'`, and split or combine cells with `explode`/`implode`. `window` adds `row_number`, `lag`, `lead`, `cumsum`, `cummin`, `cummax`, and `rolling_sum`, optionally grouped with `-g`. `sample SIZE` uses uniform reservoir sampling; `shuffle` reorders complete rows. `bisect COLUMN VALUE FILE` scans a sorted virtual file for a lower bound or exact matches (`-S`), with numeric (`-N`) and descending (`-R`) comparisons.

Explore data with `hist`, `heatmap -A`, and `plot X Y`. Plots support scatter or line drawing and braille, dot, block, bar, or half-block markers. These render plain terminal output with bounded dimensions; forced color, temporal axes, and additional upstream chart options are unavailable. `tokenize words|sentences|paragraphs COLUMN` uses Unicode segmentation; sentences and paragraphs become separate rows. `vocab corpus|doc|token` summarizes document and token counts. `matrix count|adj` builds weighted tables, `matrix corr` computes correlations, and `network edgelist|nodelist` exports JSON or a CSV node list.

Use `run 'select name | count' data.csv` to compose xan commands, or `run -f script.xan data.csv` to read a pipeline from the virtual filesystem. Stages share resource limits and never invoke a host shell; nested `run` pipelines are unavailable. `eval '2 * (3 + 4)'` evaluates one expression without CSV input. Expressions remain a supported subset rather than arbitrary JavaScript, with nesting limited to 128. Seeded/weighted sampling, external shuffling, advanced vocabulary/network modes, and unlisted options return diagnostics; `xan --help` lists supported syntax.

`count --approx` estimates from the first 128 data records and the seekable file size; small files are counted exactly. `count --parallel` overlaps up to four virtual-file reads; `--threads N` selects the read concurrency, capped at 32. CSV parsing stays ordered and does not create host threads. Buffers and sampled rows obey the configured limits. Compressed and converted inputs use sequential counting; approximation requires uncompressed CSV. A parallel request that uses one reader keeps the upstream warning.

Also available: row counts and slices, numeric sorting, frequency tables, deduplication, joins, transpose, aggregation, row/column concatenation, and split output. Row reshaping streams input; windows, relations, charts, and shuffling retain data within the configured memory limit.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command registration.
