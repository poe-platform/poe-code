# Tokenfill

Create a prompt-sized input without manually counting tokens or padding text by trial and error. Tokenfill generates deterministic filler with the exact requested count for the selected tokenizer encoding.

Use it to exercise context limits, compare request overhead at a fixed size, or reproduce a tokenizer boundary. The output includes token statistics, and requests remain bounded by the built-in corpus described below.

```mermaid
flowchart LR
    Need["Test needs a prompt of a<br/>particular token length"] --> Work["Generate repeatable text for<br/>the chosen encoding"]
    Work --> Result["Use an input with a verified token count"]
```

## CLI

```bash
tokenfill <count> [--json] [--tokenizer <encoding>]
```

Examples:

```bash
tokenfill 512 > sample.txt
tokenfill 128 --json
tokenfill 256 --tokenizer o200k_base --json
```

Behavior:

- `<count>` must be a non-negative integer.
- Default tokenizer encoding is `cl100k_base`.
- Without `--json`, generated text is written to `stdout` and stats to `stderr`.
- With `--json`, output is:

```json
{
  "text": "…",
  "stats": {
    "requestedTokens": 128,
    "actualTokens": 128,
    "encoding": "cl100k_base"
  }
}
```

## Library Usage

```ts
import { tokenfill } from "tokenfill";

const result = tokenfill(1024);

console.log(result.actualTokens); // 1024
console.log(result.text.length > 0); // true
```

With an explicit encoding:

```ts
import { tokenfill } from "tokenfill";

const result = tokenfill(256, { encoding: "o200k_base" });
```

## Install

```bash
npm install tokenfill
```

Run with `npx`:

```bash
npx tokenfill 256
```

## Tokenizer Utility

```ts
import { createTokenizer } from "tokenfill";

const tokenizer = createTokenizer({ encoding: "cl100k_base" });

const tokens = tokenizer.encode("hello world");
const text = tokenizer.decode(tokens);
const count = tokenizer.count(text);
const truncated = tokenizer.truncate(text, 1);

tokenizer.free();
```

## Notes

- Output is deterministic for the same token count and encoding.
- Requests larger than the built-in corpus size throw an error.

## Configuration Options

- CLI: `--json`, `--tokenizer <encoding>`.
- Library: `tokenfill(count, { encoding? })`.
- Tokenizer utility: `createTokenizer({ encoding })`.
