# Code AST

Search and rewrite code by syntax while preserving surrounding formatting. Parse supported languages, match structural patterns, and apply validated byte edits.

```mermaid
flowchart LR
    Input["Source code"] --> Work["Syntax pattern matching"]
    Work --> Output["Matches or targeted edits"]
```

## What you can do

| API                                          | Use                                                      |
| -------------------------------------------- | -------------------------------------------------------- |
| `parseCode(source, languageOrFilename)`      | Parse TS, TSX, JS, JSX, JSON, YAML, HTML or CSS          |
| `findMatches(tree, patternOrRule)`           | Find structural matches in source order                  |
| `matchPattern(node, patternOrRule)`          | Match a particular syntax node                           |
| `rewriteCode(tree, patternOrRule, template)` | Replace outermost matches, preserving surrounding source |
| `applyEdits(source, edits)`                  | Apply validated, nonoverlapping UTF-8 byte edits         |
| `walk(node)` / `tree.walk()`                 | Visit syntax, punctuation, comments and whitespace       |

## Get started

```ts
import { parseCode, findMatches, rewriteCode } from "@poe-code/ts-ast";

const tree = parseCode("  console.log(a, /* keep */ b); // note\n", "example.ts");
const matches = findMatches(tree, "console.log($$$ARGS)");
matches[0].captures.ARGS.text; // 'a, /* keep */ b'
rewriteCode(tree, "console.log($$$ARGS)", "logger.info($$$ARGS)");
// '  logger.info(a, /* keep */ b); // note\n'
```

```ts
findMatches(tree, {
  all: [
    { pattern: "console.log($VALUE)" },
    { inside: { kind: "FunctionDeclaration" } },
    { not: { has: { regex: "^secret$" } } }
  ]
});
```

## Usage notes

Search code by syntax and rewrite matched spans without reformatting the file. This private workspace engine runs entirely in JavaScript, with no native binaries, filesystem access, or runtime package dependencies.

`$NAME` captures one node; `$_` matches without recording it. `$$$NAME` captures zero or more nodes in a sequence, and `$$$` is anonymous. Repeated names must have equal syntax, ignoring comments and optional separators. Variadics support arguments, arrays, properties, statements and JSX children. Captures contain `nodes`, `text`, and `range`, keyed by the name without dollars. Captured text includes original trivia between captured nodes. Empty captures have empty text and a zero-width range at the containing node's start.

Every node exposes `text`, `kind`, `children`, `parent`, `previousSibling`, `nextSibling`, `trivia`, `language`, `range`, `start`, and `end`. Ranges are half-open **UTF-8 byte offsets**; coordinates use zero-based lines and UTF-8 byte columns. Navigation includes punctuation and trivia. Leaf text concatenates to the original source. Use `tree.errors` before rewriting if your application requires syntactically valid input.

The single ESM bundle includes the MIT-licensed Lezer grammars and runtime. It is intended for bundling into consumers, not independent publication.
