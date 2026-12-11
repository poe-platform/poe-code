# YAML and TOML queries

The default `createYqCommand()`, `createYqCommands()`, and `yqCommands()`
use the Mike-yq profile with document, comment, alias and in-place editing support. Commands execute
against the shell's virtual filesystem, using Web APIs in Workers without a global `Buffer`.
XML input uses the strict UTF-8 parser; declarations naming other encodings are rejected.
YAML recognizes NEL, LS and PS line breaks with Go YAML folding and chomping semantics.
Valid unquoted dates and timestamps have `!!timestamp` tags; quoted dates stay strings.
Explicit timestamps preserve their original text, including offsets, in JSON and YAML.
Generated date strings are quoted in YAML so they stay strings when read again.
In-place and split-file writes share the shell's configured output budget.
In-place staging inherits SafeFS's `defaultStorageCacheBytes` resident byte budget
and spills excess output to the caller's filesystem. Encoding and publication
use chunks of at most 16 KiB in addition to that cache; YAML nodes and strings
are separate allocations. Staging is released on success, failure and cancellation.
An in-memory filesystem retains spilled bytes in RAM; large outputs need external backing.
`map_values(. + 10)` updates mapping values or sequence items while retaining YAML
presentation. The first filter result replaces each value; no result removes that
entry. Duplicate mapping keys select only their last entry, leaving earlier pairs intact.
`pick(["a"])` selects the first matching map entry for each requested key, keeping
request order and repeated requests. `.a` selects the last matching entry.
`del(.a)` removes every map entry with the selected key text, regardless of scalar type
or tag. Sequence deletion removes only the selected positions.
`omit(["a"])` removes matching mapping keys (including duplicates); `omit([0, 2])`
removes sequence positions. Retained entries keep their order, comments and style.
Omission matches key types and spelling and uses the first argument result.
Split-file names use the first expression result's scalar spelling; an empty result
uses only the output extension, such as `.yml`. A literal `{}` keeps its `{}.yml`
name through selections and edits; deleting all entries from another mapping uses
`.yml`. Filename expressions can use the
selected value's `path` or `key`; `$index` numbers emitted values from zero across
documents.
JSON input is decoded incrementally from stdin or the injected filesystem: ordinary
evaluation finishes each document's output before consuming the next document.
Completed output can precede a later input error. Each individual document still
uses an in-memory node model; `eval-all` retains all documents, and YAML and other
formats still buffer input. This is not a bounded-memory guarantee for arbitrary queries.
Empty JSON files contribute no documents; when every input is empty, the expression
runs once with an implicit null value.
`style` reports the selected or computed node’s YAML presentation, including quotes,
flow collections, block scalars, and explicit tags.
Resource quotas default to `Infinity`;
configure finite byte, work, node, alias or depth limits when needed.
The internal `safe-bash-command-yq/query` legacy query profile also accepts `limits.maxSourceLines` to bound YAML lines,
including comments and document separators; it defaults to `Infinity`. Explicit
`Infinity` disables an individual quota. The default profile requires the
optional `yaml@2.9.0` peer.

```ts
import { createMemoryFuseFileSystem } from "@poe-platform/safe-fs/core";
import { Shell, standardCommands } from "@poe-platform/safe-bash";
import { yqCommands } from "@poe-platform/safe-bash/commands/yq";

const shell = new Shell({ fs: createMemoryFuseFileSystem() });
shell.use(standardCommands()).use(yqCommands());
await shell.exec("printf 'name: example\\n' | yq '.name'");
await shell.dispose();
```

The default factories support `-i`, `-n`, `-e`, `ea`, `-P`, `-c`, and `-I`. Both profiles
accept attached format flags such as `-p=yaml`, `-p=toml`, and `-o=json`.
TOML-to-JSON conversion preserves float spelling (such as `1e3`, `1.20`, and
`-0.0`) and exact signed 64-bit integers, including nested arrays and tables.
YAML uses at least two spaces for `-I0` and `-I1`; larger values set the
indentation width, including nested collections and in-place or split-file output.
Root and selected literal/folded scalars retain block indentation, header comments,
tags, and trailing newlines with `--unwrapScalar=false`, including saved files.
`-P` selects literal blocks for multiline strings; raw scalar output stays unwrapped.
Use `-c` to count sequence markers in YAML indentation, including anchored lists;
use `-ojson -I0` for compact JSON.
Boolean filters treat YAML aliases and custom-tagged values as truthy, including
aliases to `false` or `null` and custom-tagged values assigned either scalar.
Ordering comparisons infer custom scalar types and reject unsupported combinations
with the left operand's tag. Equality continues to compare scalar spellings.
`//` applies its fallback to each false or null result, preserving result order
and duplicates. If the fallback emits nothing, the original result is retained.
With `-e`, YAML aliases count as matches; JSON resolves aliases before checking
whether any result is neither `false` nor `null`.
Use `sort_keys(.)` to sort the current mapping's keys by their text, `sort_keys(.a)`
to sort a selected mapping, or `sort_keys(..)` to sort every nested mapping.
Nonmapping nodes are unchanged; comments, key types, styles, anchors and aliases are retained.
Selected YAML collections retain anchors and flow style. Replacing an anchored value keeps
its anchor and updates aliases to that value; copying it into another field keeps
the destination anchor. Use `explode(.)` to expand aliases and remove anchors, or
`-P` to print a selected collection in block style. Set or remove anchor metadata with
`.a anchor = "name"` or `.a anchor = ""`; use `|=` to compute the name from the
selected node. Renaming an anchor leaves existing alias names unchanged.
Addition preserves a left-hand alias unchanged. A right-hand alias is appended as
one sequence item, passes through a null left operand, or fails for scalar and map
left operands. Use `explode(.)` before adding to the referenced values.
Multiplication uses alias names as operands: numeric names multiply, while an integer
followed by a nonnumeric alias repeats its name. Use `explode(.)` to multiply the referenced values.
YAML output preserves `<<` keys and their quoted or explicitly tagged spelling.
JSON output, `to_json` and `@json` expand merge keys using the selected
`--yaml-fix-merge-anchor-to-spec` precedence without changing the source YAML.
Quoted, `!!str` and custom-tagged `<<` keys remain literal JSON properties.
Automatic scalar quoting matches native yq; explicit quotes are retained without `-P`.
Explicit string, float and null tags and their scalar spelling survive selection, arithmetic and saved-file
edits. `... style = ""` clears their tags and quotes. `-P` also clears styles, except
on strings matching `y`, `yes`, `n`, `no`, `on` or `off` in any letter case.
Bare empty string values retain `!!str` in block output and use `!!str ''` in flow collections.
`-P` appends a recursive style assignment to the expression, so
`-P '.a, .b'` clears styles on `.b`; use `-P '(.a, .b)'` to clear both.
Repeated selections of the same node share the style change.
Use `.a =c .b` to replace a value and its tag with the source value and tag.
Ordinary `=` and `|=` assignments retain the target custom tag.
`style` reports `tagged` for plain explicit tags and `<unknown>` for tags combined
with quotes or block styles. Assigning a style replaces those presentation flags
without changing the value's `tag`, including custom tags.
The profile also supports maps with quoted keys (`{"name": .name, "count": 5}`).
Use `has("name")` to check mapping keys by their YAML spelling, or `has(0)`
to check an array index. The first argument result is shared across selected
inputs; an empty argument selection checks the empty key. Array indices require
nonnegative integer-tagged decimal values, and alias inputs return false.
Use optional traversal such as `.a?`, `.a.b.c?`, or `.["a"]?` to skip incompatible
values. Missing map keys still produce `null`; optional iteration uses `.[]?`.
Slice bounds use the selected value: `.items[0:length]` selects all its items. `length` counts UTF-8 bytes in scalar spellings, entries in collections, and returns zero for nulls and aliases.
Mapping slices select alternating keys and values and retain the `!!map` tag;
an omitted end uses the number of pairs. Slicing a YAML alias returns an empty sequence.
Unquoted dot paths accept digit-leading and punctuated keys: `.123` and `.a+b`
select those fields. Use spaces around arithmetic operators, as in `.a + .b`.
Addition accepts `null` on the left. On the right, `null` preserves strings and
arrays, but numbers, booleans and maps reject it; a missing map field is skipped.
Multiplication by `null` preserves the left value. A `null` left operand accepts
maps and sequences; merging a map into `null` produces block-style maps.
Compound updates (`+=`, `-=`, `*=`) calculate each result from the original target
value. In `eval-all`, a literal applies once per target; RHS expressions can still
select values across documents and files.
String expressions decode escapes such as `\n` and preserve unknown escapes such
as `\u0030`. Quoted dot keys preserve backslashes literally.
Pipe binds more tightly than union: `.a | upcase, length` applies `length` to the
original document. Use `.a | (upcase, length)` to apply both operations to `.a`.
Comma appends a shared result list only once: `[.,.]` collects one copy, while
`[.a,.a]` and `[1,1]` keep both separately evaluated results.
Use `path` for a selected node's path components and `key` for its map key or
array index. YAML mapping keys keep their scalar types in `keys`, `key`, and saved YAML;
JSON output uses string property names. Alias traversal follows the anchor's path; `map(...)` creates a new
root array. Use `parent` or `parent(n)` to select a containing node or an ancestor
`n` levels up.
Check array values with `any` and `all`, or apply a condition with `any_c(. > 3)`
and `all_c(. > 3)`. Empty arrays return `false` for `any` and `true` for `all`.
Filter with `select(.tags | contains(["x"]))`; `contains` matches string substrings,
array subsets, and recursively contained map values. The outer values must have
the same YAML kind. Scalar comparisons preserve tags and spelling (`1` differs
from `1.0`), and aliases are not dereferenced. Each selected argument produces
a result; an empty argument selection produces none.
Abort evaluation with `error("message")`; `error(.)` uses the first selected node's
scalar spelling, and an empty selection reports `aborted`.
Check lists with `any` or `all`, or apply a predicate with `any_c(. > 3)` and
`all_c(. > 3)`. Empty lists yield `false` for `any` and `true` for `all`.
Encode values as JSON strings with `to_json` (two-space indentation),
`to_json(4)` (a literal decimal width), or compact `to_json(0)` / `@json`.
These operators can be used inside maps and arrays without changing the command
output format. Pretty strings include a trailing newline; compact strings do not.
Decode embedded documents with `.c | from_json | .d` or `.a | from_yaml | .b`.
Format values with string interpolation, for example `"name=\(.name)"`.
Convert numeric strings with `to_number`, preserving their YAML spelling and numeric tag.
Invalid conversions report the value, tag and path.
Convert with `tostring` to preserve scalar spellings such as `0x10` and `YES`.
Maps, sequences and aliases become YAML strings, preserving their layout and
using `-I` and `-c` for indentation.
Join array values into a string with `join(", ")`, or select names first with
`.items | map(.name) | join(",")`. Split strings with `split(",")`.
Both operators use the first separator result across the selected stream; an
empty separator selection uses an empty string. Separators keep their YAML
spelling, including alias names.
Deduplicate lists with `unique` or `unique_by(.name)`, and group them with
`group_by(.name)`, preserving first-seen order. Use `flatten` for nested arrays
and `min` or `max` for numeric or string extrema.
Bind values with `.a as $v | {"k": $v}`, or merge files with
`yq ea '. as $item ireduce ({}; . * $item)' a.yml b.yml`.
Bare names are operators, not implicit string keys: `{length: .a}` uses the input length as its key.
Quote literal keys; jq-style shorthand such as `{name}` is not supported. YAML input mapping keys are unchanged.
Computed object keys such as `{("x", "y"): .a}` produce one result per key;
repeated keys replace the earlier value.
Scalar literals do not inherit filenames, document indexes, or paths from selected
nodes. `select(false) | 1` still produces `1` after the selection becomes empty.
Comparisons reset this metadata for root or literal left operands; field operands
retain it, including after arithmetic. Arithmetic alone preserves source metadata.
Explicit `null` expressions print `null`; empty input documents retain their blank spelling.
JSON output preserves numeric spellings such as `1.20`, `1e+03`, and `-0.0`
from YAML input and expression literals. Arithmetic retains float types: `1.0 + 1`
and `1 / 1` produce JSON `2.0` and `1.0`, while YAML uses `2` and `1`.
Timestamp scalars support Go durations with `+`, `-`, `+=`, and `-=` (for example,
`2025-01-01` plus `"24h"` becomes `2025-01-02T00:00:00Z`). Results retain timestamp
tags and timezone offsets, print whole seconds, and reject invalid durations.
Quoted date strings retain ordinary string concatenation.
Custom-tagged scalars follow native yq's JSON type inference; raw scalar output
keeps their text. Invalid numeric conversions leave in-place input files intact.
Explicit scalar tags also control JSON conversion: `!!int "12"` becomes `12`,
while `-r` preserves the original scalar text, including trailing newlines.
Use `.a |= . / 2` for division updates and `.a |= . // 2` for fallback updates;
Mike yq rejects `/=` and `//=`.
Explicitly tagged hexadecimal floats work in arithmetic and updates:
`a: !!float "0x1p2"` with `.a + 1` produces `5.0` in JSON. Selection and raw
output retain the original spelling; malformed values and overflow report errors.
Computed floats use native exponent formatting: `1.0 * 1000000` produces `1e+06`;
literal spellings remain intact.
Scientific-notation expressions follow native yq: `1e3` and `1.0e3` are accepted,
but `0e3`, `10e3`, and decimals missing fractional digits (`1.`, `1.e3`)
are rejected. YAML input accepts those numeric spellings.
Put whitespace after subtraction's minus sign: `1 - 1` is valid, while `1-1`
and `1 -1` are rejected. Negative literals such as `-1` remain valid.
Integer expression literals must fit signed 64-bit bounds; overflow is rejected
before in-place edits or split output can write files.
Hexadecimal values such as `0xFF` from YAML input or expressions retain their spelling
in YAML and interpolation; JSON emits their decimal value within signed 64-bit bounds.
Larger hexadecimal integers fail arithmetic and JSON conversion without replacing output files.
YAML input also accepts
signed, uppercase-prefix, and underscored forms such as `-0x10`, `0XFF`, and `0x1_0`.
Octal integers retain the left operand’s `0o` spelling in addition, subtraction,
multiplication, and remainder, including after `to_number`; JSON stays decimal.
For example, `0o12` with `. + 1` produces `0o13`. Division rejects octal spellings.
Integer addition, subtraction, and multiplication
reject overflow and preserve exact values beyond JavaScript's safe integer range.
Multiplication uses numeric alias names as operands, regardless of the anchor target.
An integer on the left repeats a nonnumeric alias name; on the right it reports an integer parsing error.
Float overflow produces `+Inf`, `-Inf`, or `NaN` in YAML and raw output.
JSON rejects these values, and a failed in-place JSON edit leaves the file intact.
Literal calculations such as `select(false) | (1 + 2)` also produce a result;
expressions that need a selected value, such as `. + 1`, remain empty.
Plain `*` replaces an array with the right array, retaining flow style when either
array uses it. Merge flags append arrays (`*+`), merge arrays by index (`*d`), update only existing
keys (`*?`), or add only new keys (`*n`). Combine flags, for example
`yq ea 'select(fi == 0) *?+ select(fi == 1)' a.yml b.yml`.
Use `.a |= sub("o", "0")` to replace every regex match in a string while preserving
its YAML style and comments. Separate the arguments with a comma or a semicolon.
Replacements support `$1`, `${name}`, and `$$` for a
literal dollar sign, using the shared bounded regex engine and configured work
and scalar-byte limits. Go-style capture names may start with digits or repeat;
a repeated name expands to its first participating capture.
Clean surrounding whitespace with `.a |= trim`. Check for a regex match with
`.a | test("\\d")`, which returns a boolean and uses the same patterns, flags,
and first argument value as `match` and `capture`. Extract regex matches with
`.a | match("b.")`, including UTF-8 byte offsets and capture metadata, or use
`.a | capture("(?P<name>[a-z]+)")` to return captured groups as a map. Both
extraction operators accept `"g"` after a semicolon for all matches, as in
`match("a"; "g")`, and use inline flags such as `(?i)` for case-insensitive patterns.
A comma keeps values in the first argument; only its first result supplies the pattern.
The package and command entrypoints also export `createMikeYqCommand`,
`createMikeYqCommands`, and `mikeYqCommands` explicitly.
`@poe-platform/safe-bash/yq` exports the same Mike-yq profile. Register one profile
at a time, or explicitly request replacement under the shell registry's existing
collision policy. This workspace is internal; its implementation ships through
the established Safe Bash exports.
