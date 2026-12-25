# Search virtual files

Help an agent locate relevant text in the workspace it already has. Search commands use this library's shared options and matching helpers to operate on the filesystem supplied to Safe Bash, avoiding a copy to host files just to run a search utility.

Use the shared engine when implementing related search behavior so file selection and matching options stay aligned across commands.

```mermaid
flowchart LR
    A["Pattern and virtual files"]
    B["Search and matching rules"]
    C["Matching lines or paths"]
    A --> B --> C
```

| Task                      | Command                   |
| ------------------------- | ------------------------- |
| Search text by pattern    | `grep`                    |
| Search a directory tree   | `rg`                      |
| Use familiar grep aliases | `egrep`, `fgrep`, `rgrep` |

## Use it

With the relevant plugins registered:

```sh
grep -n TODO notes.txt
rg -n TODO /work
```

Use the [grep](../safe-bash-command-grep/README.md) and [rg](../safe-bash-command-rg/README.md) command exports. The engine root has no direct application API; internal helpers live in its subpaths.

## Behavior and limits

Matching profiles and resource limits belong to the selected command. Shared matching does not imply every native grep or ripgrep flag is implemented.

For `rg`, `\d`, `\s`, and `\w` use Unicode character properties. Rust bracket unions, intersections (`&&`), differences (`--`), and symmetric differences (`~~`) compose with scoped `i`, `m`, `s`, `R`, `U`, `u`, and `x` flags. Disabling `u` selects byte matching and ASCII classes. Nested classes and set operations share a limit of 256 per pattern.

Grep BRE/ERE collating elements (`[[.a.]]`) and equivalence classes (`[[=a=]]`) use single Unicode scalars with C/C.UTF-8 code-point ordering. Multicharacter locale collations are excluded. These POSIX constructs are not accepted in the Rust or Perl profiles.

The Perl profile supports scoped `i`, `m`, `s`, `x` (ignore whitespace/comments outside classes), `U` (invert greediness), and `n` (named captures only) flags. Other Perl flags are excluded. Lookbehind accepts unequal-width alternatives and bounded variable lengths up to 255 Unicode scalars per top-level branch, following PCRE2 10.43's default variable-lookbehind limit. Fixed-width branches may exceed 255. Unbounded lookbehind and widths depending on backreferences, subroutine calls, or conditionals remain excluded.

Named Perl captures support `\k<name>`, `\k'name'`, `\k{name}`, `\g{name}`, and `(?P=name)` backreferences, including captures in alternatives. Unknown names and malformed references report an error. The distinct Oniguruma subroutine spellings `\g<name>` and `\g'name'`, and numeric `\g` references, are excluded; use `(?&name)` for named subroutine calls and `\1`–`\9` for numeric backreferences.

Repetition counts above 1,000 use the VM. Compilation shares a budget of 100,000 AST visits and emitted instructions, including nested assertions; even empty repeated expressions consume work. Capture-dependent matching retains its separate execution and recursion limits. Exceeding a budget reports an error rather than returning a partial match. The budgeted VM batch API checks input and result limits and accounts for nested assertions while yielding for cancellation without restarting the scan.

See [regex matching](../safe-bash-regex-engine/README.md) for pattern behavior.
