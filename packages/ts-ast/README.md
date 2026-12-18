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
| `parseCode(source, languageOrFilename)`      | Parse all built-in ast-grep languages, including Python, Rust, Go and C/C++          |
| `findMatches(tree, patternOrRule)`           | Find structural matches in source order                  |
| `iterateMatches(tree, patternOrRule)`        | Yield matches on demand; stop searching by breaking the loop |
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
    { inside: { kind: "function_declaration", stopBy: "end" } },
    { not: { has: { regex: "^secret$", stopBy: "end" } } }
  ]
});
```

## Usage notes

Search code by syntax and rewrite matched spans without reformatting the file. `findMatches` returns every match as an array. `iterateMatches` compiles the pattern once when iteration starts and produces one match at a time; breaking its `for...of` loop stops further matching and capture construction. Both preserve source order and capture ranges. This private workspace engine runs in JavaScript and WebAssembly, with embedded parsers and no filesystem or network access.

`$NAME` captures one node; `$_` matches without recording it. `$$$NAME` captures zero or more nodes in a sequence, and `$$$` is anonymous. Repeated names must have equal syntax, ignoring comments and optional separators. Variadics support arguments, arrays, properties, statements and JSX children. Captures contain `nodes`, `text`, and `range`, keyed by the name without dollars. Captured text includes original trivia between captured nodes. Empty captures have empty text and a zero-width range at the containing node's start.

Relational rules (`inside`, `has`, `follows`, `precedes`) search immediate syntax neighbors by default: the parent, direct children, or adjacent sibling. Set `stopBy: end` in the relation to search farther, or use a rule object to stop at the first matching boundary, including that node. For `has`, the boundary prunes only that descendant branch. Whitespace is skipped; comments and punctuation remain syntax neighbors.

Contextual patterns use `{pattern: {context, selector, strictness}}`; selectors use the same kind names as `kind`. Strictness accepts `cst`, `smart`, `ast`, `relaxed`, `signature`, and `template`. `nthChild` counts named siblings (with optional `ofRule` and `reverse`), and `range` uses zero-based Unicode character columns. Pass a utility map as the third argument to `findMatches`, `iterateMatches` or `matchPattern` to resolve `{matches: "name"}`. Cyclic utilities and rule nesting beyond 64 levels fail with an error.

`has` and `inside` also accept grammar fields such as `function`, `arguments`, `parameters`, `body`, `name`, `object`, and `property`.

`kind` accepts the original Lezer names. JavaScript, JSX, TypeScript and TSX rules also accept these Tree-sitter names: `function_declaration`, `generator_function_declaration`, `function_expression`, `generator_function`, `arrow_function`, `call_expression`, `new_expression`, `statement_block`, `formal_parameters`, `arguments`, `expression_statement`, `return_statement`, `lexical_declaration` and `variable_declaration`. Function aliases distinguish generators; declaration aliases distinguish `let`/`const` from `var`. Other Tree-sitter kinds are not translated. `regex` uses JavaScript Unicode regular expressions, so Rust regex syntax from upstream ast-grep is not generally portable.

Every node exposes `named`, `text`, `kind`, `children`, `parent`, `previousSibling`, `nextSibling`, `trivia`, `language`, `range`, `start`, and `end`. Ranges are half-open **UTF-8 byte offsets**; coordinates use zero-based lines and UTF-8 byte columns. Navigation includes punctuation and trivia. Leaf text concatenates to the original source. Use `tree.errors` before rewriting if your application requires syntactically valid input.

The ESM package embeds Lezer and Tree-sitter grammars and their runtime. Tree-sitter grammars are decoded and compiled once on first use; importing the package initializes only the shared runtime. Parsing stays synchronous, with no filesystem or network access. Workers use precompiled WebAssembly imports selected by the `workerd` condition, and initialize each grammar on first use. Supported languages are Bash, C, C++, C#, CSS, Dart, Elixir, Go, Haskell, HCL, HTML, Java, JavaScript/JSX, JSON, Kotlin, Lua, Markdown, Nix, PHP, Python, Ruby, Rust, Scala, Solidity, Swift, TypeScript/TSX, and YAML. Filenames select their grammar by extension; language names and upstream aliases also work. Tree-sitter nodes retain their native kind names.
