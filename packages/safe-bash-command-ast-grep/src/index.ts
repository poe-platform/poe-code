import {
  parseCode,
  findMatches,
  applyEdits,
  languageFor,
  type Match,
  type Edit,
  type Language,
  type CodeNode,
  type Position
} from "@poe-code/ts-ast";
import picomatch from "picomatch";
import {scopeFuseFileSystem, readFuseDirectory, readFuseFile, statFusePath, writeFuseFile} from "@poe-code/safe-fs/core";
import {
  commandRuntimeIdentity,
  getCommandArguments,
  collectBytes,
  pathOf,
  normalizePath,
  relativePath,
  writeBytes,
  writeText,
  writeFileOutput,
  type CommandDefinition,
  type VirtualShellPlugin
} from "safe-bash-contracts";
import { createOutputOperation } from "safe-bash-contracts/output";
import { shellValueByteLength } from "safe-bash-contracts/value";
import { inheritYieldCheckpoint, yieldTurn } from "safe-bash-contracts/yield";
import { parseOptions, help, type Options } from "./options.js";
import { parseRules, type SearchRule } from "./rules.js";
import { diagnosticOutput, diagnosticTitle, diffOutput } from "./output.js";
import { replacement, transformations, satisfiesConstraints, fixEdit } from "./fixes.js";
export interface AstGrepLimits {
  maxInputBytes: number;
  maxOutputBytes: number;
  maxFiles: number;
  maxMatches: number;
  maxDirectoryEntries: number;
}
export interface AstGrepCommandsOptions extends Partial<AstGrepLimits> {
  limits?: Partial<AstGrepLimits>;
  replace?: boolean;
}
const encoder = new TextEncoder();
function settings(options: AstGrepCommandsOptions): AstGrepLimits {
  const limits: AstGrepLimits = {
    maxInputBytes: 8 * 1024 * 1024,
    maxOutputBytes: 16 * 1024 * 1024,
    maxFiles: 10000,
    maxMatches: 10000,
    maxDirectoryEntries: 50000
  };
  for (const key of Object.keys(limits) as (keyof AstGrepLimits)[]) {
    limits[key] = options.limits?.[key] ?? options[key] ?? limits[key];
    if (!Number.isSafeInteger(limits[key]) || limits[key] < 1)
      throw new RangeError(`invalid ${key}`);
  }
  return limits;
}
function record(match: Match, file: string, lines: readonly string[], rule: SearchRule, transformed: Record<string, string>, options: Options, maxBytes: number, edit?: Edit) {
  const node = match.node;
  // Upstream scan diagnostics do not use run context flags.
  const context = options.json && !options.scan;
  const first = Math.max(0, node.start.line - (context ? options.before : 0));
  const last = Math.min(lines.length - 1, node.end.line + (context ? options.after : 0));
  if (options.json) {
    let bytes = last - first;
    for (let line = first; line <= last; line++) {
      bytes += shellValueByteLength(lines[line]!);
      if (bytes > maxBytes) throw new Error("output byte limit exceeded");
    }
  }
  // The engine uses byte columns; ast-grep JSON uses Unicode scalar columns.
  const position = (p: Position) => ({
    line: p.line,
    column: Array.from(new TextDecoder().decode(encoder.encode(lines[p.line] ?? "").slice(0, p.column))).length
  });
  const capture = (m: CodeNode) => ({
    text: m.text,
    range: {
      byteOffset: { start: m.range[0], end: m.range[1] },
      start: position(m.start), end: position(m.end)
    }
  });
  const single: Record<string, unknown> = {},
    multi: Record<string, unknown> = {};
  for (const [name, c] of Object.entries(match.captures)) {
    if (!c.many) single[name] = capture(c.nodes[0]!);
    else {
      // Native variadic metadata includes separators and comments between nodes.
      const siblings = c.nodes[0]?.parent?.children ?? c.nodes;
      multi[name] = siblings.filter(n => n.kind !== "Trivia" &&
        n.range[0] >= c.range[0] && n.range[1] <= c.range[1]).map(capture);
    }
  }
  const start = position(node.start), finish = position(node.end);
  let leading = start.column, trailing = Array.from(lines[node.end.line] ?? "").length - finish.column;
  for (let line = first; line < node.start.line; line++) leading += Array.from(lines[line]!).length + 1;
  for (let line = node.end.line + 1; line <= last; line++) trailing += Array.from(lines[line]!).length + 1;
  const languageNames: Partial<Record<Language, string>> = {
    typescript: "TypeScript", javascript: "JavaScript", jsx: "JavaScript", csharp: "CSharp"
  };
  const result = {
    text: node.text,
    range: {
      byteOffset: { start: node.range[0], end: node.range[1] },
      start,
      end: finish
    },
    file,
    lines: lines.slice(first, last + 1).join("\n"),
    charCount: { leading, trailing },
    language: languageNames[node.language] ?? node.language[0]!.toUpperCase() + node.language.slice(1),
    ...(Object.keys(match.captures).length || Object.keys(transformed).length
      ? { metaVariables: { single, multi, transformed } } : {}),
    ...(rule.id !== undefined
      ? { ruleId: rule.id, message: replacement(rule.message ?? "", match, transformed, false, maxBytes, lines, 0), severity: rule.severity ?? "hint", note: rule.note ?? null, labels: [{ ...capture(node), style: "primary" }] }
      : {}),
    ...(rule.note !== undefined ? {note: rule.note} : {}),
    ...(edit ? { replacement: edit.replacement, replacementOffsets: {start: edit.range[0], end: edit.range[1]} } : {})
  };
  return result;
}
function textOutput(lines: readonly string[], file: string, matches: Match[], options: Options): string {
  const lineCount = lines.length - (lines.at(-1) === "" ? 1 : 0);
  const matched = new Set<number>(),
    shown = new Set<number>();
  for (const { node } of matches) {
    const end =
      node.end.column === 0 && node.end.line > node.start.line ? node.end.line - 1 : node.end.line;
    for (let n = node.start.line; n <= end; n++) matched.add(n);
    for (
      let n = Math.max(0, node.start.line - options.before);
      n <= Math.min(lineCount - 1, end + options.after);
      n++
    )
      shown.add(n);
  }
  let output = options.heading ? file + "\n" : "";
  let previous = -1;
  for (const n of [...shown].sort((a, b) => a - b)) {
    if (previous >= 0 && n > previous + 1) output += "--\n";
    const separator = matched.has(n) ? ":" : "-";
    output += (options.heading ? "" : file + separator) + (n + 1) + separator + lines[n] + "\n";
    previous = n;
  }
  return output;
}
export function createAstGrepCommand(options: AstGrepCommandsOptions = {}): CommandDefinition {
  const limits = settings(options);
  return {
    name: "ast-grep",
    description: "Search and rewrite syntax in virtual files",
    runtimeIdentity: commandRuntimeIdentity,
    async execute(context) {
      context.signal.throwIfAborted();
      const operation = createOutputOperation(context, { write: async () => {} });
      const filesystem = scopeFuseFileSystem(context.fs, () => {}, operation.signal);
      context.registerCleanup?.(() => filesystem.destroy());
      inheritYieldCheckpoint(context.signal, operation.signal);
      context = {
        ...context,
        fs: filesystem,
        signal: operation.signal,
        stdout: operation.child(context.stdout).output
      };
      try {
        const opts = parseOptions(getCommandArguments(context).args);
        let inputBytes = 0,
          outputBytes = 0,
          files = 0,
          entries = 0,
          count = 0,
          errors = 0,
          applied = 0;
        const output = async (text: string) => {
          outputBytes += shellValueByteLength(text);
          if (outputBytes > limits.maxOutputBytes) throw new Error("output byte limit exceeded");
          await writeBytes(context.stdout, encoder.encode(text), context.signal);
        };
        if (opts.help) {
          await output(help);
          return { exitCode: 0 };
        }
        const read = async (path?: string) => {
          const remaining = limits.maxInputBytes - inputBytes;
          const bytes =
            path === undefined
              ? await collectBytes(context.stdin, { maxBytes: remaining, signal: context.signal })
              : await readFuseFile(context.fs, path, { maxBytes: remaining, signal: context.signal });
          inputBytes += bytes.length;
          if (inputBytes > limits.maxInputBytes) throw new Error("input byte limit exceeded");
          return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
        };
        let rules: SearchRule[];
        if (opts.scan) {
          rules = [];
          if (opts.ruleFile) rules.push(...parseRules(await read(pathOf(context, opts.ruleFile))));
          if (opts.inlineRules) {
            inputBytes += encoder.encode(opts.inlineRules).length;
            if (inputBytes > limits.maxInputBytes) throw new Error("input byte limit exceeded");
            rules.push(...parseRules(opts.inlineRules));
          }
          if (!rules.length) throw new Error("no rules");
        } else
          rules = [
            {
              rule: opts.kind !== undefined ? { kind: opts.kind } : {
                pattern: {
                  context: opts.pattern!,
                  ...(opts.selector !== undefined ? { selector: opts.selector } : {}),
                  ...(opts.strictness !== undefined ? { strictness: opts.strictness } : {})
                }
              },
              ...(opts.language ? { language: opts.language } : {}),
              ...(opts.rewrite !== undefined ? { fix: opts.rewrite } : {})
            }
          ];
        const globs = opts.globs.map((glob) => ({
          include: !glob.startsWith("!"),
          matches: picomatch(glob.startsWith("!") ? glob.slice(1) : glob, {
            dot: true, basename: !glob.includes("/")
          })
        })).reverse();
        const includeByDefault = !globs.some((glob) => glob.include);
        const seen = new Set<string>();
        async function* paths(): AsyncGenerator<string | undefined> {
          if (opts.stdin) {
            yield undefined;
            return;
          }
          const pending = (opts.paths.length ? opts.paths : ["."])
            .map((p) => normalizePath(pathOf(context, p)))
            .reverse();
          while (pending.length) {
            await yieldTurn(context.signal);
            const path = pending.pop()!;
            if (seen.has(path)) continue;
            seen.add(path);
            if (++entries > limits.maxDirectoryEntries)
              throw new Error("directory entry limit exceeded");
            const stat = await statFusePath(context.fs, path, { signal: context.signal, followFinal: false });
            const relative = relativePath(context.cwd, path);
            const match = globs.find((glob) => glob.matches(relative));
            if (stat.type === "directory") {
              if (match?.include === false) continue;
              const children = (await readFuseDirectory(context.fs, path, {
                signal: context.signal,
                maxEntries: limits.maxDirectoryEntries - entries
              })).map(child => new TextDecoder("utf-8", {fatal: true}).decode(child.name));
              if (entries + pending.length + children.length > limits.maxDirectoryEntries)
                throw new Error("directory entry limit exceeded");
              for (const child of children.sort((a, b) => b.localeCompare(a)))
                pending.push(normalizePath(path + "/" + child));
            } else if (stat.type === "file") {
              if (match?.include ?? includeByDefault) yield path;
            }
          }
        }
        const jsonEnd = !opts.json || opts.json === "stream" ? "" : opts.json === "pretty" ? "\n]\n" : "]\n";
        // Reserve the closing delimiter before any file can be updated.
        outputBytes += jsonEnd.length;
        if (opts.json && opts.json !== "stream") await output(opts.json === "pretty" ? "[\n" : "[");
        for await (const path of paths()) {
          let language: Language | undefined = opts.language;
          // File selection uses its own language; --lang only selects matching rules.
          if (path) {
            try {
              language = languageFor(path);
            } catch {
              continue;
            }
          }
          const relative = path ? relativePath(context.cwd, path) : 'STDIN';
          const relevant = rules.filter(r => {
            if (path && (r.severity === 'off' || (r.language && r.language !== language))) return false;
            const matchesGlob = (g: NonNullable<SearchRule['files']>[number]) => {
              const glob = typeof g === 'string' ? g : g.glob;
              return picomatch(glob, {dot: true, basename: !glob.includes('/'), nocase: typeof g === 'object' && g.caseInsensitive})(relative);
            };
            return !path || ((!r.files || r.files.some(matchesGlob)) && !r.ignores?.some(matchesGlob));
          });
          if (!relevant.length) continue;
          if (++files > limits.maxFiles) throw new Error("file limit exceeded");
          const source = await read(path),
            file = path ? relativePath(context.cwd, path) : "STDIN";
          const lines = source.split("\n");
          const edits: Edit[] = [];
          let editBytes = 0;
          const allMatches: Match[] = [];
          let tree: ReturnType<typeof parseCode> | undefined;
          let treeLanguage: Language | undefined;
          for (const rule of relevant) {
            await yieldTurn(context.signal);
            const currentLanguage = rule.language ?? language!;
            if (!tree || currentLanguage !== treeLanguage) {
              tree = parseCode(source, currentLanguage);
              treeLanguage = currentLanguage;
            }
            const matches = findMatches(tree, rule.rule, rule.utils);
            let end = -1;
            for (const match of matches) {
              if (!satisfiesConstraints(match, rule)) continue;
              if (++count > limits.maxMatches) throw new Error("match limit exceeded");
              const transformed = transformations(match, rule, limits.maxOutputBytes - outputBytes, lines);
              const edit = fixEdit(match, rule, transformed, opts.scan, limits.maxOutputBytes - outputBytes - editBytes, lines);
              const row = record(match, file, lines, rule, transformed, opts, limits.maxOutputBytes - outputBytes, edit);
              if (rule.severity === "error" && !(opts.update && path && edit)) errors++;
              if (opts.json)
                await output(
                  (opts.json === "stream"
                    ? ""
                    : count > 1
                      ? opts.json === "compact"
                        ? ","
                        : ",\n"
                      : "") +
                    JSON.stringify(row, null, opts.json === "pretty" ? 2 : undefined) +
                    (opts.json === "stream" ? "\n" : "")
                );
              else if (opts.scan && !(opts.update && path && edit)) {
                if (edit) {
                  const rewrittenBytes = shellValueByteLength(source) + shellValueByteLength(edit.replacement) - (edit.range[1] - edit.range[0]);
                  if (rewrittenBytes > limits.maxOutputBytes - outputBytes)
                    throw new Error("output byte limit exceeded");
                  await output(file + "\n" + diagnosticTitle(row));
                  for (const chunk of diffOutput(source, applyEdits(source, [edit]), opts)) await output(chunk);
                  if (row.note) await output(`Note:\n${row.note}\n\n`);
                } else for (const chunk of diagnosticOutput(lines, row, opts)) await output(chunk);
              }
              if (edit && edit.range[0] >= end && (!opts.json || (opts.update && path))) {
                editBytes += shellValueByteLength(edit.replacement);
                edits.push(edit);
                end = edit.range[1];
              }
              allMatches.push(match);
            }
          }
          if (!opts.json && allMatches.length && !opts.scan && !edits.length)
            await output(textOutput(lines, file, allMatches, opts));
          if (edits.length && ((!opts.json && !opts.scan) || (opts.update && path))) {
            let rewrittenBytes = shellValueByteLength(source);
            for (const edit of edits)
              rewrittenBytes += shellValueByteLength(edit.replacement) - (edit.range[1] - edit.range[0]);
            if (rewrittenBytes > limits.maxOutputBytes - outputBytes)
              throw new Error("output byte limit exceeded");
            const rewritten = applyEdits(source, edits);
            if (!opts.json && !opts.scan && !opts.update) {
              await output(file + "\n");
              for (const chunk of diffOutput(source, rewritten, opts)) await output(chunk);
            }
            if (opts.update && path) {
              outputBytes += rewrittenBytes;
              applied += edits.length;
              await writeFileOutput(context, encoder.encode(rewritten), (data) =>
                writeFuseFile(context.fs, path, data, { signal: context.signal })
              );
            }
          }
        }
        if (jsonEnd) {
          outputBytes -= jsonEnd.length;
          await output(jsonEnd);
        }
        if (applied && !opts.json) await writeText(context.stderr, `Applied ${applied} changes\n`);
        if (errors) await writeText(context.stderr,
          `Error: ${errors} error(s) found in code.\nHelp: Scan succeeded and found error level diagnostics in the codebase.\n\n`);
        return { exitCode: opts.scan ? (errors ? 1 : 0) : (count ? 0 : 1) };
      } catch (error) {
        context.signal.throwIfAborted();
        await writeText(
          context.stderr,
          `${context.command}: ${error instanceof Error ? error.message : String(error)}\n`
        );
        return { exitCode: 2 };
      } finally {
        try { await operation.close(); } finally { await filesystem.destroy(); }
      }
    }
  };
}
export function createAstGrepCommands(
  options: AstGrepCommandsOptions = {}
): readonly CommandDefinition[] {
  const command = createAstGrepCommand(options);
  return [command, { ...command, name: "sg" }];
}
export function astGrepCommands(options: AstGrepCommandsOptions = {}): VirtualShellPlugin {
  const commands = createAstGrepCommands(options);
  return {
    name: "ast-grep-commands",
    setup(host) {
      if (!options.replace)
        for (const command of commands)
          if (host.commands.has(command.name))
            throw new Error(`Command already registered: ${command.name}`);
      for (const command of commands)
        host.commands.register(command, { replace: options.replace ?? false });
    }
  };
}
