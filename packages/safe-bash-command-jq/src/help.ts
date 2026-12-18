export const JQ_BUILD_CONFIGURATION = "safe-bash-command-jq (TypeScript)";

export const JQ_HELP = `jq - commandline JSON processor [version 1.7.1]

Usage: jq [options] <jq filter> [file...]
       jq [options] --args <jq filter> [strings...]
       jq [options] --jsonargs <jq filter> [JSON_TEXTS...]
       jq --run-tests [file]

Read JSON values from files or stdin and print each filter result.
Example: jq -r '.name' data.json

Input and programs:
  -n, --null-input          Run once with null instead of reading input.
  -R, --raw-input           Read lines as strings instead of parsing JSON.
  -s, --slurp               Read all inputs into one array (or raw string).
  -f, --from-file file      Read the filter from a virtual file.
  -L directory             Search this virtual directory for modules.
      --stream             Emit paths and leaf values while parsing.
      --stream-errors      Also emit streaming parse errors as values.
      --seq                Read and write JSON text sequences (RS framing).

Output:
  -c, --compact-output     Print compact JSON.
  -r, --raw-output         Print strings without JSON quotes.
  -j, --join-output        Raw output without a trailing newline.
      --raw-output0        Raw output followed by NUL; reject embedded NUL.
  -a, --ascii-output       Escape non-ASCII characters in JSON output.
  -S, --sort-keys          Sort object keys.
  -C, --color-output       Colorize JSON output.
  -M, --monochrome-output  Disable color output.
      --tab               Indent with tabs.
      --indent n          Use n spaces (0-7), or -1 for tabs.
      --unbuffered        Flush each result before processing more input.
  -e, --exit-status        Exit 0 for truthy, 1 for false/null, 4 for no result.

Bindings:
      --arg name value    Bind a string to $name.
      --argjson name json Bind a JSON value to $name.
      --rawfile name file Bind a virtual file's text to $name.
      --slurpfile name file
                          Bind a virtual file's JSON values as an array.
      --args              Collect positional strings in $ARGS.positional.
      --jsonargs          Collect positional JSON in $ARGS.positional.
                          Named bindings are available in $ARGS.named.

Information and tests:
  -V, --version           Print the jq compatibility version.
      --build-configuration
                          Describe this implementation's build.
      --run-tests [file]  Run jq test cases from a virtual file or stdin.
                          Cases: filter, input, expected JSON lines, blank line.
                          %%FAIL expects a compile error and a diagnostic line;
                          %%FAIL IGNORE MSG ignores the diagnostic text.
                          Supports --skip n and --take n after --run-tests.
  -h, --help              Show this help.
      --                  End option processing.
`;
