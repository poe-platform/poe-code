# Code AST

Change code by the structure you mean to match instead of replacing every similar-looking string. Code AST parses supported languages, finds structural patterns, and applies targeted edits while preserving surrounding source formatting.

Use it for a migration, a code search tool, or a focused refactoring command. Matches identify syntax nodes, and validated nonoverlapping byte edits keep unrelated portions of the file outside the rewrite.

```mermaid
flowchart LR
    Need["Code pattern to find or migrate"] --> Work["Match syntax and prepare targeted edits"]
    Work --> Result["Updated code with surrounding<br/>source preserved"]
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
    { inside: { kind: "function_declaration" } },
    { not: { has: { regex: "^secret$" } } }
  ]
});
```

## Usage notes

Search code by syntax and rewrite matched spans without reformatting the file. This private workspace engine runs entirely in JavaScript, with no native binaries, filesystem access, or runtime package dependencies.

`$NAME` captures one node; `$_` matches without recording it. `$$$NAME` captures zero or more nodes in a sequence, and `$$$` is anonymous. Repeated names must have equal syntax, ignoring comments and optional separators. Variadics support arguments, arrays, properties, statements and JSX children. Captures contain `nodes`, `text`, and `range`, keyed by the name without dollars. Captured text includes original trivia between captured nodes. Empty captures have empty text and a zero-width range at the containing node's start.

`kind` accepts the original Lezer names. JavaScript, JSX, TypeScript and TSX rules also accept these Tree-sitter names: `function_declaration`, `generator_function_declaration`, `function_expression`, `generator_function`, `arrow_function`, `call_expression`, `new_expression`, `statement_block`, `formal_parameters`, `arguments`, `expression_statement`, `return_statement`, `lexical_declaration` and `variable_declaration`. Function aliases distinguish generators; declaration aliases distinguish `let`/`const` from `var`. Other Tree-sitter kinds are not translated. `regex` uses JavaScript Unicode regular expressions, so Rust regex syntax from upstream ast-grep is not generally portable.

Every node exposes `text`, `kind`, `children`, `parent`, `previousSibling`, `nextSibling`, `trivia`, `language`, `range`, `start`, and `end`. Ranges are half-open **UTF-8 byte offsets**; coordinates use zero-based lines and UTF-8 byte columns. Navigation includes punctuation and trivia. Leaf text concatenates to the original source. Use `tree.errors` before rewriting if your application requires syntactically valid input.

The single ESM bundle includes the MIT-licensed Lezer grammars and runtime. It is intended for bundling into consumers, not independent publication.
