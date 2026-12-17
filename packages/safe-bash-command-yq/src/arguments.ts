import { xmlDefaults, type XmlPreferences } from "./xml.js";
import type { MikeFormat } from "./formats.js";
import { getCommandArguments, type CommandContext } from "safe-bash-contracts";
import { MikeError } from "./native-work.js";

const mikeFlags = `      --debug-node-info                   debug node info
  -e, --exit-status                       set exit status if there are no matches or null or false is returned
      --expression string                 forcibly set the expression argument. Useful when yq argument detection thinks your expression is a file.
      --from-file string                  Load expression from specified file.
  -f, --front-matter string               (extract|process) first input as yaml front-matter. Extract will pull out the yaml content, process will run the expression against the yaml content, leaving the remaining data intact
      --header-preprocess                 Slurp any header comments and separators before processing expression. (default true)
  -h, --help                              help for yq
  -I, --indent int                        sets indent level for output (default 2)
  -i, --inplace                           update the file in place of first file given.
  -p, --input-format string               [auto|a|yaml|y|kyaml|ky|json|j|props|p|csv|c|tsv|t|xml|x|base64|uri|toml|hcl|h|lua|l|ini|i] parse format for input. (default "auto")
  -M, --no-colors                         accepted for compatibility; output is always uncolored
  -N, --no-doc                            Don't print document separators (---)
  -0, --nul-output                        Use NUL char to separate values. If unwrap scalar is also set, fail if unwrapped scalar contains NUL char.
  -n, --null-input                        Don't read input, simply evaluate the expression given. Useful for creating docs from scratch.
  -o, --output-format string              [auto|a|yaml|y|kyaml|ky|json|j|props|p|csv|c|tsv|t|xml|x|base64|uri|toml|hcl|h|shell|s|lua|l|ini|i] output format type. (default "auto")
  -P, --prettyPrint                       pretty print, shorthand for '... style = ""'
      --security-disable-env-ops          Disable env related operations.
      --security-disable-file-ops         Disable file related operations (e.g. load)
  -s, --split-exp string                  print each result (or doc) into a file named (exp). [exp] argument must return a string. You can use $index in the expression as the result counter. The necessary directories will be created.
      --split-exp-file string             Use a file to specify the split-exp expression.
  -r, --unwrapScalar                      unwrap scalar, print the value with no quotes, colours or comments. Defaults to true for yaml (default true)
  -v, --verbose                           verbose mode
  -V, --version                           Print version information and quit
      --xml-attribute-prefix string      prefix for XML attributes (default "+@")
      --xml-content-name string          name for XML text content (default "+content")
      --xml-keep-namespace               retain namespace names (default true)
      --xml-proc-inst-prefix string      prefix for processing instructions (default "+p_")
      --xml-raw-token                    keep namespace prefixes instead of resolving URIs (default true)
      --xml-skip-proc-inst               skip XML declarations and processing instructions
  -c, --yaml-compact-seq-indent           Use compact sequence indentation where '- ' is considered part of the indentation.
      --yaml-fix-merge-anchor-to-spec     Fix merge anchor to match YAML spec. (default false)
`;

export const mikeEvalHelp = `yq is a bounded Mike Farah v4.53.3 data processor for Safe Bash.
Only the options and formats listed below are supported.
External command execution is unavailable; XML parsing is always strict UTF-8.

## Evaluate Sequence ##
This command iterates over each yaml document from each given file, applies the
expression and prints the result in sequence.

Usage:
  yq eval [expression] [yaml_file1]... [flags]

Aliases:
  eval, e

Examples:

# Reads field under the given path for each file
yq e '.a.b' f1.yml f2.yml

# Prints out the file
yq e sample.yaml

# Pipe from STDIN
## use '-' as a filename to pipe from STDIN
cat file2.yml | yq e '.a.b' file1.yml - file3.yml

# Creates a new yaml document
## Note that editing an empty file does not work.
yq e -n '.a.b.c = "cat"'

# Update a file in place
yq e '.a.b = "cool"' -i file.yaml


Flags:
${mikeFlags}`;

export const mikeAllHelp = `yq is a bounded Mike Farah v4.53.3 data processor for Safe Bash.
Only the options and formats listed below are supported.
External command execution is unavailable; XML parsing is always strict UTF-8.

## Evaluate All ##
This command loads _all_ yaml documents of _all_ yaml files and runs expression once
Useful when you need to run an expression across several yaml documents or files (like merge).
Note that it consumes more memory than eval.

Usage:
  yq eval-all [expression] [yaml_file1]... [flags]

Aliases:
  eval-all, ea

Examples:

# Merge f2.yml into f1.yml (in place)
yq eval-all --inplace 'select(fileIndex == 0) * select(fileIndex == 1)' f1.yml f2.yml
## the same command and expression using shortened names:
yq ea -i 'select(fi == 0) * select(fi == 1)' f1.yml f2.yml


# Merge all given files
yq ea '. as $item ireduce ({}; . * $item )' file1.yml file2.yml ...

# Pipe from STDIN
## use '-' as a filename to pipe from STDIN
cat file2.yml | yq ea '.a.b' file1.yml - file3.yml


Flags:
${mikeFlags}`;

export const mikeHelp = `yq is a bounded Mike Farah v4.53.3 data processor for Safe Bash.
Only the options and formats listed below are supported.
External command execution is unavailable; XML parsing is always strict UTF-8.

Usage:
  yq [flags]
  yq [command]

Examples:

# yq tries to auto-detect the file format based off the extension, and defaults to YAML if it's unknown (or piping through STDIN)
# Use the '-p/--input-format' flag to specify a format type.
cat file.xml | yq -p xml

# read the "stuff" node from "myfile.yml"
yq '.stuff' < myfile.yml

# update myfile.yml in place
yq -i '.stuff = "foo"' myfile.yml

# print contents of sample.json as idiomatic YAML
yq -P -oy sample.json


Available Commands:
  eval        (default) Apply the expression to each document in each yaml file in sequence
  eval-all    Loads _all_ yaml documents of _all_ yaml files and runs expression once

Flags:
${mikeFlags}`;

export const mikeUsage = mikeHelp.slice(mikeHelp.indexOf("Usage:")) + "\n";

export interface MikeArguments extends XmlPreferences {
  verbose: boolean;
  debugNodeInfo: boolean;
  all: boolean;
  help: boolean;
  version: boolean;
  nullInput: boolean;
  inplace: boolean;
  exitStatus: boolean;
  input: string;
  output: string;
  indent: number;
  unwrap: boolean | undefined;
  noDoc: boolean;
  nulOutput: boolean;
  prettyPrint: boolean;
  compactSequence: boolean;
  mergeSpec: boolean;
  disableEnvOps: boolean;
  disableFileOps: boolean;
  expression: string | undefined;
  fromFile: string | undefined;
  frontMatter: string | undefined;
  splitExpression: string | undefined;
  splitFile: string | undefined;
  headerPreprocess: boolean;
  operands: string[];
}

const booleans: Readonly<Record<string, keyof MikeArguments>> = {
  "xml-keep-namespace": "xmlKeepNamespace", "xml-raw-token": "xmlRawToken", "xml-skip-proc-inst": "xmlSkipProcInst",
  v: "verbose", verbose: "verbose", "debug-node-info": "debugNodeInfo",
  "header-preprocess": "headerPreprocess",
  n: "nullInput", "null-input": "nullInput", i: "inplace", inplace: "inplace",
  e: "exitStatus", "exit-status": "exitStatus", r: "unwrap", unwrapScalar: "unwrap",
  h: "help", help: "help", V: "version", version: "version", N: "noDoc", "no-doc": "noDoc",
  c: "compactSequence", "yaml-compact-seq-indent": "compactSequence", "yaml-fix-merge-anchor-to-spec": "mergeSpec",
  "0": "nulOutput", "nul-output": "nulOutput", P: "prettyPrint", prettyPrint: "prettyPrint",
  "security-disable-env-ops": "disableEnvOps", "security-disable-file-ops": "disableFileOps",
};
const values: Readonly<Record<string, "input" | "output" | "indent" | "expression" | "fromFile" | "frontMatter" | "splitExpression" | "splitFile" | "xmlAttributePrefix" | "xmlContentName" | "xmlProcInstPrefix">> = {
  "xml-attribute-prefix": "xmlAttributePrefix", "xml-content-name": "xmlContentName", "xml-proc-inst-prefix": "xmlProcInstPrefix",
  "from-file": "fromFile", f: "frontMatter", "front-matter": "frontMatter",
  s: "splitExpression", "split-exp": "splitExpression", "split-exp-file": "splitFile",
  p: "input", "input-format": "input", o: "output", "output-format": "output", I: "indent", indent: "indent", expression: "expression",
};

export function mikeCommandMode(args: readonly string[]): "root" | "eval" | "eval-all" {
  for (let index = 0; index < args.length; index++) {
    const argument = args[index]!;
    if (argument === "--") return index + 1 < args.length ? "eval" : "root";
    if (!argument.startsWith("-") || argument === "-") return argument === "ea" || argument === "eval-all" ? "eval-all" : "eval";
    const long = argument.startsWith("--");
    let remaining = argument.slice(long ? 2 : 1);
    while (remaining) {
      const equal = remaining.indexOf("=");
      const name = long ? equal < 0 ? remaining : remaining.slice(0, equal) : remaining[0]!;
      if (Object.hasOwn(values, name)) {
        if (long ? equal < 0 : remaining.length === 1) index++;
        break;
      }
      if (!Object.hasOwn(booleans, name) && name !== "M" && name !== "no-colors") return "root";
      if (long || remaining[1] === "=") break;
      remaining = remaining.slice(1);
    }
  }
  return "root";
}

function parseIndent(value: string): number {
  const negative = value.startsWith("-");
  let digits = value.startsWith("+") || negative ? value.slice(1) : value;
  let base = 10;
  let prefixed = false;
  if (digits.length > 1 && digits[0] === "0") {
    prefixed = true;
    const prefix = digits[1]!.toLowerCase();
    base = prefix === "x" ? 16 : prefix === "b" ? 2 : 8;
    digits = digits.slice(prefix === "x" || prefix === "b" || prefix === "o" ? 2 : 1);
  }
  if (prefixed && digits.startsWith("_")) digits = digits.slice(1);
  let invalid = digits.length === 0;
  let previousDigit = false;
  let integer = 0n;
  const maximum = negative ? 9223372036854775808n : 9223372036854775807n;
  for (const character of digits) {
    if (character === "_") { if (!previousDigit) invalid = true; previousDigit = false; continue; }
    const digit = "0123456789abcdef".indexOf(character.toLowerCase());
    if (digit < 0 || digit >= base) invalid = true;
    else if (integer <= maximum) integer = integer * BigInt(base) + BigInt(digit);
    previousDigit = true;
  }
  if (!previousDigit) invalid = true;
  if (invalid || integer > maximum) throw new MikeError(`invalid argument ${JSON.stringify(value)} for "-I, --indent" flag: strconv.ParseInt: parsing ${JSON.stringify(value)}: ${invalid ? "invalid syntax" : "value out of range"}`, true);
  const result = Number(negative ? -integer : integer);
  if (!Number.isSafeInteger(result)) throw new MikeError("yq limit exceeded: indent");
  return result;
}

export function parseMikeArguments(context: CommandContext): MikeArguments {
  const carrier = getCommandArguments(context);
  for (let index = 0; index < carrier.args.length; index++) {
    try { new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(carrier.bytes(index)); }
    catch { throw new MikeError("yq filename/expression bytes must be valid UTF-8"); }
  }
  const result: MikeArguments = { ...xmlDefaults, verbose: false, debugNodeInfo: false, all: false, help: false, version: false, nullInput: false, inplace: false,
    exitStatus: false, input: "auto", output: "auto", indent: 2, unwrap: undefined, noDoc: false,
    compactSequence: false, mergeSpec: false, disableEnvOps: false, disableFileOps: false, nulOutput: false, prettyPrint: false, expression: undefined, fromFile: undefined, frontMatter: undefined, splitExpression: undefined, splitFile: undefined, headerPreprocess: true, operands: [] };
  let ended = false;
  for (let index = 0; index < context.args.length; index++) {
    const argument = context.args[index]!;
    if (!ended && argument === "--") { ended = true; continue; }
    if (!ended && ["eval", "e", "eval-all", "ea"].includes(argument) && result.operands.length === 0) { result.all = argument === "eval-all" || argument === "ea"; continue; }
    if (ended || !argument.startsWith("-") || argument === "-") { result.operands.push(argument); continue; }
    const long = argument.startsWith("--");
    let remaining = argument.slice(long ? 2 : 1);
    while (remaining) {
      const equal = remaining.indexOf("=");
      const name = long ? (equal < 0 ? remaining : remaining.slice(0, equal)) : String.fromCodePoint(remaining.codePointAt(0)!);
      let attached = long ? (equal < 0 ? undefined : remaining.slice(equal + 1)) : remaining.slice(1) || undefined;
      if (!long && attached?.startsWith("=")) attached = attached.slice(1);
      const boolean = Object.hasOwn(booleans, name) ? booleans[name] : undefined;
      if (boolean || name === "M" || name === "no-colors") {
        const explicit = long ? equal >= 0 : remaining[1] === "=";
        let enabled = true;
        if (explicit) {
          if (["true", "1", "t", "TRUE", "True", "T"].includes(attached!)) enabled = true;
          else if (["false", "0", "f", "FALSE", "False", "F"].includes(attached!)) enabled = false;
          else {
            const fullName = name === "r" || name === "unwrapScalar" ? "-r, --unwrapScalar" : name === "n" || name === "null-input" ? "-n, --null-input" : `--${name}`;
            throw new MikeError(`invalid argument ${JSON.stringify(attached)} for "${fullName}" flag: strconv.ParseBool: parsing ${JSON.stringify(attached)}: invalid syntax`, true);
          }
        }
        if (boolean) Object.assign(result, { [boolean]: enabled });
        remaining = long || explicit ? "" : remaining.slice(1);
        continue;
      }
      const field = Object.hasOwn(values, name) ? values[name] : undefined;
      if (!field) throw new MikeError(long ? `unknown flag: --${name}` : `unknown shorthand flag: '${name}' in ${argument}`, true);
      const value = attached ?? context.args[++index];
      if (value === undefined) throw new MikeError(long ? `flag needs an argument: --${name}` : `flag needs an argument: '${name}' in ${argument}`, true);
      if (field === "indent") {
        result.indent = parseIndent(value);
      } else result[field] = value;
      remaining = "";
    }
  }
  return result;
}

const formats: Readonly<Record<string, MikeFormat>> = {
  hcl: "hcl", h: "hcl", tf: "hcl", kyaml: "kyaml", ky: "kyaml",
  yaml: "yaml", y: "yaml", yml: "yaml", json: "json", j: "json",
  xml: "xml", x: "xml", csv: "csv", c: "csv", tsv: "tsv", t: "tsv",
  props: "props", p: "props", properties: "props", toml: "toml", ini: "ini", i: "ini",
  lua: "lua", l: "lua", base64: "base64", uri: "uri", shell: "shell", s: "shell", sh: "shell",
};

export function mikeFormat(value: string): "auto" | MikeFormat {
  if (value === "auto" || value === "a" || value === "") return "auto";
  if (Object.hasOwn(formats, value)) return formats[value]!;
  throw new MikeError(`unknown format '${value}' please use [yaml|y|kyaml|ky|json|j|props|p|csv|c|tsv|t|xml|x|base64|uri|toml|hcl|h|shell|s|lua|l|ini|i]`);
}

export function mikeFilenameFormat(filename: string): MikeFormat {
  const basename = filename.slice(filename.lastIndexOf("/") + 1);
  const dot = basename.lastIndexOf(".");
  const extension = dot < 0 ? "" : basename.slice(dot + 1).toLowerCase();
  return Object.hasOwn(formats, extension) ? formats[extension]! : "yaml";
}
