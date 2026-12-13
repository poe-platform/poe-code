# Mapfile/readarray behavior

`mapfileExtension()` registers both builtins and enables array-key syntax.
Both replace the core builtins by default; `{ replace: false }` keeps collision
rejection. They use the shared shell input, bindings, evaluator and budgets.

## Records and options

The parser supports `-d/-n/-O/-s/-t/-u/-C/-c`, grouped and attached arguments,
`--`, and `--help`. The default destination is `MAPFILE`; extra operands are
ignored. Numeric operands accept surrounding C whitespace and decimal signs,
with unsigned 32-bit limits except descriptors, which stop at 2147483647.
Callback quantum must be positive. Each explicit descriptor is validated as it
is parsed; only the final descriptor is borrowed for reading.

Without `-O`, the indexed destination is cleared before input is consumed.
An explicit origin preserves other cells. Associative and readonly destinations
are rejected before reading. An open write-only descriptor admits the destination
but produces no records; a closed descriptor fails during option parsing.

The first delimiter byte is used, with an empty delimiter selecting NUL. Records
retain the delimiter unless `-t` removes it. Embedded NUL truncates the assigned
value while the complete record is consumed. Array indices wrap as unsigned
32-bit integers, without allocating intervening cells.

## Callbacks and cleanup

Callbacks run before assignment at the requested quantum and see preceding
assignments. Ordinary callback status is ignored; cancellation and escaping
failures propagate. Callback indices use signed 32-bit decimal text. The quoted
record is clipped to the recorded Bash callback capacity in bytes:
`callbackBytes + quotedRecordBytes + 10 + 3`, including the terminating NUL.
The existing evaluator runs this source with the name `stdin`.

Records are released after assignment or skipping. Input is released after a
callback so subsequent reads use the current shared cursor. The loop yields every
128 record reads, including skipped records. Registered cleanup releases records,
input and the indexed writer, and drains acquisitions that finish during closing.

## Recorded references

Tests execute Safe Bash and compare status and output bytes with GNU Bash 5.3.0
recordings in `tests/shell/extensions/mapfile/primary-reference.json`. Requests
match the fixture, exact script and input bytes, preserving the distinction
between absent and empty input. The recorded environment uses `LC_ALL=C`.
Unit tests need no native executable, recording flags or historical source hashes.
