import { commandHelp } from "./command-help.js";
import { getStringFlag, parseCommandArgs } from "./args.js";

const scripts: Readonly<Record<string, string>> = {
  bash: `# bash completion for gh
__start_gh() {
    local candidate
    COMPREPLY=()
    while IFS= read -r candidate; do
        [[ "$candidate" == :* ]] || COMPREPLY+=("$candidate")
    done < <(gh __completeNoDesc "\${COMP_WORDS[@]:1:COMP_CWORD}" 2>/dev/null)
}
complete -F __start_gh gh
`,
  zsh: `#compdef gh
_gh() {
    local -a candidates
    local candidate
    while IFS= read -r candidate; do
        [[ "$candidate" == :* ]] || candidates+=("$candidate")
    done < <(gh __completeNoDesc "\${words[@]:1:$((CURRENT-2))}" "$PREFIX" 2>/dev/null)
    (( \${#candidates} )) && compadd -- "\${candidates[@]}"
}
if [[ $funcstack[1] == _gh ]]; then
    _gh "$@"
else
    compdef _gh gh
fi
`,
  fish: `# fish completion for gh
function __gh_complete
    set -l words (commandline -opc)
    set -l current (commandline -ct)
    gh __completeNoDesc $words[2..-1] "$current" 2>/dev/null | string match -rv '^:'
end
complete -c gh -f -a '(__gh_complete)'
`,
  powershell: `# powershell completion for gh
Register-ArgumentCompleter -Native -CommandName gh -ScriptBlock {
    param($wordToComplete, $commandAst, $cursorPosition)
    $arguments = @()
    foreach ($element in $commandAst.CommandElements | Select-Object -Skip 1) {
        if ($element.Extent.EndOffset -ge $cursorPosition) { break }
        if ($element -is [System.Management.Automation.Language.StringConstantExpressionAst]) {
            $arguments += $element.Value
        } else {
            $arguments += $element.Extent.Text
        }
    }
    $arguments += $wordToComplete
    gh __completeNoDesc @arguments 2>$null | ForEach-Object {
        if (-not $_.StartsWith(':')) {
            [System.Management.Automation.CompletionResult]::new($_, $_, 'ParameterValue', $_)
        }
    }
}
`,
};

export function completionScript(args: readonly string[]): string {
  const parsed = parseCommandArgs(args, [{ short: "s", long: "shell", type: "string" }]);
  if (parsed.positionals.length || parsed.passthrough.length) throw new Error("completion accepts no arguments");
  for (const name of parsed.flags.keys()) if (name !== "shell") throw new Error(`unknown flag: --${name}`);
  const shell = getStringFlag(parsed, "shell") ?? "bash";
  const script = Object.hasOwn(scripts, shell) ? scripts[shell] : undefined;
  if (!script) throw new Error(`invalid shell "${shell}": valid values are {bash|zsh|fish|powershell}`);
  return script;
}

const commandAliases = new Map<string, string>();
for (const [path, help] of Object.entries(commandHelp)) {
  const aliases = help.split("\nALIASES\n")[1]?.split("\n\n")[0];
  for (const line of aliases?.split("\n") ?? []) {
    const alias = line.trim();
    if (alias.startsWith("gh ")) commandAliases.set(alias.slice(3), path);
  }
}
commandAliases.set("co", "pr checkout");

function canonicalPath(path: string): string {
  return commandAliases.get(path) ?? path;
}

function children(path: string, externalAuth: boolean): string[] {
  if (externalAuth && path === "auth") return ["status"];
  const prefix = path ? path + " " : "";
  return Object.keys(commandHelp).filter(key => key.startsWith(prefix) && key !== path)
    .map(key => key.slice(prefix.length)).filter(key => !key.includes(" "));
}

export function helpForCommand(args: readonly string[], externalAuth: boolean): string {
  const path = canonicalPath(args.join(" "));
  if (!Object.hasOwn(commandHelp, path)) throw new Error(`Unknown help topic [${args.join(" ")}]`);
  if (externalAuth && (path === "auth" || path.startsWith("auth "))) {
    return `Authentication is managed externally by the HTTP transport.\n\nUSAGE\n  gh ${path === "auth" ? "auth status" : path} [flags]\n`;
  }
  const commands = children(path, externalAuth);
  return commandHelp[path]! + (commands.length ? "\nAVAILABLE COMMANDS\n" + commands.map(name => {
    const summary = commandHelp[(path + " " + name).trim()]!.split("\n")[0];
    return `  ${name}: ${summary}\n`;
  }).join("") : "");
}

interface CompletionFlag {
  takesValue: boolean;
  values: string[];
  description: string;
}

function flagsForCommand(path: string) {
  const flags = new Map<string, CompletionFlag>();
  for (const line of (commandHelp[path] ?? "").split("\n")) {
    if (!line.trimStart().startsWith("-")) continue;
    const start = line.indexOf("--");
    if (start < 0) continue;
    const end = line.indexOf("  ", start);
    const signature = line.slice(start, end < 0 ? undefined : end).trim().split(" ");
    const description = end < 0 ? "" : line.slice(end).trim();
    const open = description.indexOf("{"), close = description.indexOf("}", open);
    const flag = { takesValue: signature.length > 1, description,
      values: open >= 0 && close > open ? description.slice(open + 1, close).split("|") : [] };
    flags.set(signature[0]!, flag);
    const short = line.slice(0, start).trim();
    if (short.endsWith(",")) flags.set(short.slice(0, -1), flag);
  }
  return flags;
}

export function requestedHelpPath(command: string, args: readonly string[], globalHelp: boolean): string[] | undefined {
  if (command === "help") return [...args];
  let path = canonicalPath(command), requested = globalHelp;
  let flags = new Map([...flagsForCommand(""), ...flagsForCommand(path)]);
  for (let i = 0; i < args.length; i++) {
    const word = args[i]!;
    if (word === "--") break;
    if (word === "--help" || word === "-h" && !flags.get("-h")?.takesValue) { requested = true; continue; }
    if (word.startsWith("-")) {
      if (!word.includes("=") && flags.get(word)?.takesValue) i++;
      continue;
    }
    const child = canonicalPath(path + " " + word);
    if (Object.hasOwn(commandHelp, child)) {
      path = child;
      flags = new Map([...flags, ...flagsForCommand(path)]);
    }
  }
  return requested ? path.split(" ") : undefined;
}

export function completeGh(
  args: readonly string[], aliases: Readonly<Record<string, string>>, externalAuth: boolean,
  maxAliasDepth: number, descriptions: boolean,
): string {
  const prefix = args.at(-1) ?? "";
  let words = args.slice(0, -1);
  let path = "", positional = false;
  let expecting: CompletionFlag | undefined;
  let flags = new Map([...flagsForCommand(""), ...flagsForCommand("pr")]);
  const used = new Set<string>();
  const visited = new Set<string>();
  for (let i = 0; i < words.length; i++) {
    const word = words[i]!;
    if (expecting) { expecting = undefined; continue; }
    if (word === "--") return ":4\n";
    if (word.startsWith("-")) {
      const name = word.split("=")[0]!;
      const flag = flags.get(name);
      if (!flag) return ":4\n";
      used.add(name);
      if (flag.takesValue && !word.includes("=")) expecting = flag;
      continue;
    }
    if (!path && Object.hasOwn(aliases, word)) {
      if (visited.has(word) || visited.size >= maxAliasDepth || aliases[word]!.startsWith("!")) return ":4\n";
      visited.add(word);
      // Alias words are parsed by the same tokenizer used by command dispatch.
      words = [...words.slice(0, i), ...splitAliasExpansion(aliases[word]!), ...words.slice(i + 1)];
      i--;
      continue;
    }
    const next = canonicalPath((path + " " + word).trim());
    if (!positional && Object.hasOwn(commandHelp, next)) {
      path = next;
      flags = new Map([...flags, ...flagsForCommand(path)]);
    } else positional = true;
  }
  let candidates: string[];
  let valuePrefix = prefix, flagPrefix = "";
  if (prefix.startsWith("-") && prefix.includes("=")) {
    flagPrefix = prefix.slice(0, prefix.indexOf("=") + 1);
    expecting = flags.get(flagPrefix.slice(0, -1));
    valuePrefix = prefix.slice(flagPrefix.length);
    if (!expecting?.takesValue) return ":4\n";
  }
  if (expecting) candidates = expecting.values.filter(value => value.startsWith(valuePrefix)).map(value => flagPrefix + value);
  else if (prefix.startsWith("-")) candidates = [...flags.keys()].filter(name => name.startsWith(prefix) && !used.has(name)).sort();
  else candidates = positional ? [] : [...children(path, externalAuth), ...(path ? [] : Object.keys(aliases))]
    .filter(name => name.startsWith(prefix)).sort();
  return [...new Set(candidates)].map(candidate => {
    const description = descriptions && !expecting ? (prefix.startsWith("-") ? flags.get(candidate)?.description
      : commandHelp[(path + " " + candidate).trim()]?.split("\n")[0]) : undefined;
    return candidate + (description ? "\t" + description : "") + "\n";
  }).join("") + ":4\n";
}

// Match quoted alias arguments without evaluating shell code.
export function splitAliasExpansion(expansion: string): string[] {
  const words: string[] = [];
  let word = "", quote = "";
  for (const ch of expansion) {
    if (quote) { if (ch === quote) quote = ""; else word += ch; }
    else if (ch === '"' || ch === "'") quote = ch;
    else if (ch.trim() === "") { if (word) { words.push(word); word = ""; } }
    else word += ch;
  }
  if (word) words.push(word);
  return words;
}
