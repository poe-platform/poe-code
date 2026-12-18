import { languageFor, type Language, type Strictness } from "@poe-code/ts-ast";
export interface Options {
  scan: boolean;
  pattern?: string;
  selector?: string;
  strictness?: Strictness;
  kind?: string;
  rewrite?: string;
  language?: Language;
  ruleFile?: string;
  inlineRules?: string;
  json?: "pretty" | "compact" | "stream";
  update: boolean;
  stdin: boolean;
  heading: boolean;
  before: number;
  after: number;
  globs: string[];
  noIgnore: string[];
  follow: boolean;
  paths: string[];
  help: boolean;
}
export function parseOptions(args: readonly string[]): Options {
  const out: Options = {
    scan: args[0] === "scan",
    update: false,
    stdin: false,
    heading: false,
    before: 0,
    after: 0,
    globs: [],
    noIgnore: [],
    follow: false,
    paths: [],
    help: false
  };
  let positional = false;
  let contextMode: "around" | "directional" | undefined;
  for (let i = args[0] === "scan" || args[0] === "run" ? 1 : 0; i < args.length; i++) {
    const arg = args[i]!;
    if (positional) {
      out.paths.push(arg);
      continue;
    }
    if (arg === "--") {
      positional = true;
      continue;
    }
    if (!arg.startsWith("-") || arg === "-") {
      out.paths.push(arg);
      continue;
    }
    const equal = arg.indexOf("=");
    const attached = arg.length > 2 && ["-p", "-r", "-l", "-k", "-A", "-B", "-C"].includes(arg.slice(0, 2));
    const key = attached ? arg.slice(0, 2) : equal < 0 ? arg : arg.slice(0, equal);
    const value = () => {
      const v = attached
        ? arg.slice(arg[2] === "=" ? 3 : 2)
        : equal < 0 ? args[++i] : arg.slice(equal + 1);
      if (v === undefined) throw new Error(`missing value for ${key}`);
      return v;
    };
    if (key === "-h" || key === "--help") out.help = true;
    else if (key === "-U" || key === "--update-all") out.update = true;
    else if (key === "--follow") out.follow = true;
    else if (key === "--no-ignore") {
      const category = value();
      if (!["hidden", "dot", "exclude", "global", "parent", "vcs"].includes(category))
        throw new Error(`invalid ignore category: ${category}`);
      out.noIgnore.push(category);
    }
    else if (key === "--stdin") out.stdin = true;
    else if (key === "--json") {
      const v = equal >= 0 ? value() : "pretty";
      if (v !== "pretty" && v !== "compact" && v !== "stream")
        throw new Error("invalid JSON format");
      out.json = v;
    } else if (key === "--heading") {
      const v =
        equal >= 0
          ? value()
          : ["always", "never", "auto"].includes(args[i + 1] ?? "")
            ? args[++i]!
            : "always";
      if (!["always", "never", "auto"].includes(v)) throw new Error("invalid heading mode");
      out.heading = v === "always";
    } else if (key === "-p" || key === "--pattern") out.pattern = value();
    else if (key === "--selector") out.selector = value();
    else if (key === "-k" || key === "--kind") out.kind = value();
    else if (key === "--strictness") {
      const v = value();
      if (v !== "cst" && v !== "smart" && v !== "ast" && v !== "relaxed" && v !== "signature" && v !== "template")
        throw new Error("invalid strictness");
      out.strictness = v;
    }
    else if (key === "-r" || key === "--rewrite" || key === "--rule") {
      if (out.scan) out.ruleFile = value();
      else out.rewrite = value();
    } else if (key === "--inline-rules") out.inlineRules = value();
    else if (key === "-l" || key === "--lang") out.language = languageFor(value().toLowerCase());
    else if (key === "--globs") out.globs.push(value());
    else if (["-A", "--after", "-B", "--before", "-C", "--context"].includes(key)) {
      const mode = key === "-C" || key === "--context" ? "around" : "directional";
      if (contextMode !== undefined && contextMode !== mode)
        throw new Error("--context cannot be combined with --after or --before");
      contextMode = mode;
      const count = value();
      const start = count.startsWith("+") ? 1 : 0;
      if (count.length === start) throw new Error("invalid context count");
      let v = 0;
      for (let digit = start; digit < count.length; digit++) {
        const code = count.charCodeAt(digit);
        if (code < 48 || code > 57) throw new Error("invalid context count");
        v = v * 10 + code - 48;
        if (v > 65535) throw new Error("invalid context count");
      }
      if (["-A", "--after", "-C", "--context"].includes(key)) out.after = v;
      if (["-B", "--before", "-C", "--context"].includes(key)) out.before = v;
    } else throw new Error(`unknown option: ${key}`);
  }
  if (out.help) return out;
  if (out.ruleFile !== undefined && out.inlineRules !== undefined)
    throw new Error("--rule cannot be combined with --inline-rules");
  if (out.scan && (out.pattern !== undefined || out.language !== undefined ||
      out.kind !== undefined || out.selector !== undefined || out.strictness !== undefined))
    throw new Error("scan language and patterns belong in rules");
  if (out.kind !== undefined && (out.pattern !== undefined || out.selector !== undefined || out.strictness !== undefined))
    throw new Error("--kind cannot be combined with --pattern, --selector or --strictness");
  if ((out.selector !== undefined || out.strictness !== undefined) && out.pattern === undefined)
    throw new Error("--selector and --strictness require --pattern");
  if (out.scan ? !out.ruleFile && !out.inlineRules : out.pattern === undefined && out.kind === undefined)
    throw new Error(out.scan ? "scan requires --rule or --inline-rules" : "run requires --pattern or --kind");
  if (!out.scan && (out.ruleFile || out.inlineRules)) throw new Error("rule files require scan");
  if (out.stdin && out.paths.length) throw new Error("--stdin cannot be combined with paths");
  if (out.stdin && !out.scan && !out.language) throw new Error("--stdin requires --lang");
  if (out.stdin && out.update) throw new Error("--update-all requires files");
  if (out.update && !out.scan && out.rewrite === undefined)
    throw new Error("--update-all requires --rewrite");
  return out;
}
export const help = `Usage: ast-grep [run] (-p PATTERN | -k KIND) [-r REWRITE] [-l LANG] [PATH ...]
       ast-grep scan [-r RULE.yml] [--inline-rules YAML] [PATH ...]
Aliases: sg
Languages: bash, c, cpp, csharp, css, dart, elixir, go, haskell, hcl, html,
           java, js, jsx, json, kotlin, lua, markdown, nix, php, python, ruby,
           rust, scala, solidity, swift, ts, tsx, yaml
--selector KIND               Match a subtree of --pattern
--strictness MODE             cst, smart, ast, relaxed, signature, template
-k, --kind KIND               Match a syntax kind without --pattern
--json[=pretty|compact|stream]  Emit structural matches as JSON
-U, --update-all               Apply rewrites to virtual files
--stdin                       Search stdin (run requires --lang)
--follow                      Follow virtual symlinks, reporting broken links and loops
--no-ignore TYPE              Disable hidden, dot, exclude, global, parent or vcs filtering (repeatable)
--globs GLOB                  Include glob, or !GLOB to exclude (repeatable)
--heading[=always|never|auto]   Group text matches by file
-A N / -B N / -C N             Lines after / before / around matches
Exit status: run: 0 matches, 1 no matches; scan: 0 no outstanding errors, 1 error diagnostics.
             2 invalid arguments or execution error.
`;
