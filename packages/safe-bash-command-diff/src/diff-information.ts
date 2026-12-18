export const diffHelp = `Usage: diff [OPTION]... FILES
Compare files or directories line by line.

Output:
  --normal                  normal diff (default)
  -q, --brief               report only whether files differ
  -s, --report-identical-files  also report identical inputs
  -u, -U NUM, --unified[=NUM]   unified context (default 3 lines)
  -c, -C NUM, --context[=NUM]   copied context (default 3 lines)
  -e, --ed    -f, --forward-ed    -n, --rcs    script formats
  -y, --side-by-side        two columns; -W, --width=NUM (default 130)
  --left-column            show common lines only in the left column
  --suppress-common-lines  omit common lines in side-by-side output
  -p, --show-c-function     show the function containing each change
  -F, --show-function-line=RE  show the previous matching line
  --label=LABEL            replace a file header (repeat for both files)
  -t, --expand-tabs        expand output tabs to spaces
  -T, --initial-tab        prepend a tab to align output
  --tabsize=NUM            tab stops every NUM columns (default 8)
  --suppress-blank-empty   omit padding before empty output lines
  -l, --paginate           paginate output through pr
  --color[=WHEN]           always, never, none, or auto (default auto)
  --palette=PALETTE        colon-separated lc, rc, rs, hd, ln, de, ad colors

Comparison:
  -r, --recursive          compare subdirectories recursively
  --no-dereference         compare symbolic links without following them
  -N, --new-file           treat missing files as empty
  --unidirectional-new-file  treat missing first files as empty
  --ignore-file-name-case  ignore filename case; --no-ignore-file-name-case
  -x, --exclude=PAT        exclude matching filenames
  -X, --exclude-from=FILE  read exclusion patterns from FILE
  -S, --starting-file=FILE start directory comparison at FILE
  --from-file=FILE         compare FILE to all operands
  --to-file=FILE           compare all operands to FILE
  -i, --ignore-case        ignore ASCII letter case
  -E, --ignore-tab-expansion  ignore tab expansion differences
  -Z, --ignore-trailing-space  ignore trailing whitespace
  -b, --ignore-space-change    ignore changes in whitespace amounts
  -w, --ignore-all-space      ignore all whitespace
  -B, --ignore-blank-lines    ignore changes containing only blank lines
  -I, --ignore-matching-lines=RE  ignore changes whose lines all match RE
  -a, --text               compare binary files as text
  --binary                 preserve input bytes (default)
  --strip-trailing-cr      remove CR before input newlines
  -d, --minimal            minimize edits within resource limits
  -H, --speed-large-files  accept GNU search hint; retain bounded comparison
  --horizon-lines=NUM      accept GNU horizon hint; retain bounded comparison

Custom formats:
  -D, --ifdef=NAME         merge with conditional directives
  --line-format=FORMAT    format all lines
  --LTYPE-line-format=FORMAT   LTYPE: old, new, unchanged
  --GTYPE-group-format=FORMAT  GTYPE: old, new, unchanged, changed

  --help                  display this help and exit
  -v, --version           display the Safe Bash command version and exit
Unique long-option prefixes are accepted. Use -- to end options.
FILES are two files or directories; - reads standard input.
Exit status: 0 for equal inputs, 1 for differences, 2 for errors.
`;
