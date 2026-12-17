import { statFusePath, readFuseDirectory, readlinkFusePath } from "safe-bash-contracts/filesystem";
import { readFuseTree, resolveFusePath, type FuseTreeNode, statFuseChildren } from "@poe-code/safe-fs/runtime-core";
import { FsError, resolvePath, type CommandDefinition, type FuseStat } from "safe-bash-contracts";
import { pathOf } from "safe-bash-io-engine/internal";
import { compareObservedEntries } from "safe-bash-contracts/filesystem-identity";
import { parse, help, type Arguments } from "./arguments.js";
import { escaped, escapedName, message, TreeLimitError, UsageError, WalkBudget } from "./io.js";
import { settings, type TreeCommandsOptions } from "./options.js";
import { matches } from "./pattern.js";
import { metadata, metadataText, sizeText, type Fields } from "./metadata.js";
import { collationLocale, nameComparator, compareVersions } from "./sort.js";

import { readMetadata, ignoreRules, ignored, infoComments, type IgnoreRule, type InfoComment } from "./filters.js";

interface Entry {
  readonly path: string;
  readonly display: string;
  readonly name: string;
  relative: string;
  ignores: readonly IgnoreRule[];
  comments: readonly InfoComment[];
  info?: readonly string[];
  stat?: FuseStat;
  children?: Entry[];
  size?: bigint;
  tree?: FuseTreeNode;
  followed?: FuseStat;
  target?: string;
  error?: string;
  cycle?: boolean;
  limited?: string;
}

function directory(entry: Entry): boolean { return (entry.followed ?? entry.stat)?.type === "directory"; }

function serialized(value: Readonly<Fields>, budget: WalkBudget): string {
  let size = 2;
  const add = (count: number): void => { budget.checkOutput(size += count); };
  const string = (text: string): void => {
    budget.outputText(text);
    add(2);
    for (const character of text) {
      const point = character.codePointAt(0)!;
      if (point === 34 || point === 92 || point === 8 || point === 9 || point === 10 || point === 12 || point === 13) add(2);
      else if (point < 32 || (point >= 0xd800 && point <= 0xdfff) || /[\u007f-\u009f\u2028\u2029\p{Cf}]/u.test(character)) add(6 * character.length);
      else add(point < 0x80 ? 1 : point < 0x800 ? 2 : point < 0x10000 ? 3 : 4);
    }
  };
  let first = true;
  for (const [key, field] of Object.entries(value)) {
    if (!first) add(1);
    first = false;
    string(key); add(1);
    if (typeof field === "string") string(field);
    else add(String(field).length);
  }
  return `{${Object.entries(value).map(([key, field]) => `${JSON.stringify(key)}:${typeof field === "bigint" ? field : JSON.stringify(field)}`).join(",")}}`.replace(/[\u007f-\u009f\u2028\u2029\p{Cf}]/gu,
    character => character.split("").map(unit => `\\u${unit.charCodeAt(0).toString(16).padStart(4, "0")}`).join(""));
}

class Walker {
  private readonly observedDirectories: Entry[] = [];
  private directories = 0;
  private files = 0;
  private size = 0n;
  private failed = false;
  private readonly explicitIgnores: IgnoreRule[] = [];
  private readonly explicitComments: InfoComment[] = [];
  private readonly compareNames: (left: string, right: string) => number;
  constructor(private readonly budget: WalkBudget, private readonly args: Arguments) {
    const locale = collationLocale(budget.context.env);
    budget.text(locale);
    budget.step(locale.length + 1);
    this.compareNames = nameComparator(locale);
  }

  async inspect(path: string, display: string, name: string, known?: FuseStat): Promise<Entry> {
    const { context } = this.budget;
    const options = { signal: context.signal };
    const entry: Entry = { path, display, name, relative: "", ignores: [], comments: [] };
    this.budget.text(path);
    this.budget.text(display);
    try {
      entry.stat = known ?? await this.budget.fs(() => statFusePath(context.fs, path, {...(options), followFinal: false}));
      if (entry.stat.type === "symlink") {
        if (!context.fs.readlink) throw new FsError("ENOTSUP", { path, syscall: "readlink" });
        entry.target = await this.budget.fs(() => readlinkFusePath(context.fs, path, options));
        try { entry.followed = await this.budget.fs(() => statFusePath(context.fs, path, options)); }
        catch (error) {
          context.signal.throwIfAborted();
          if (!(error instanceof FsError) || (error.code !== "ENOENT" && error.code !== "ENOTDIR")) throw error;
        }
      }
    } catch (error) {
      context.signal.throwIfAborted();
      if (error instanceof TreeLimitError) throw error;
      entry.error = message(error, this.budget);
    }
    if (entry.target !== undefined) this.budget.text(entry.target);
    return entry;
  }

  async filters(entry: Entry, top: boolean): Promise<void> {
    for (const [filename, enabled] of [[".gitignore", this.args.gitignore], [".info", this.args.info]] as const) {
      if (!enabled) continue;
      let base = resolvePath(entry.path, ".");
      while (true) {
        const text = await readMetadata(resolvePath(base, filename), this.budget);
        if (text !== undefined) {
          if (filename === ".gitignore") entry.ignores = [...entry.ignores, ...ignoreRules(text, base, this.budget)];
          else entry.comments = [...infoComments(text, base, this.budget), ...entry.comments];
          break;
        }
        if (!top || base === "/") break;
        base = resolvePath(base, "..");
      }
    }
  }

  async children(entry: Entry, ancestors: readonly Entry[], depth: number): Promise<Entry[]> {
    const { context, limits } = this.budget;
    if (entry.error || !directory(entry) || (entry.stat?.type === "symlink" && !this.args.follow)) return [];
    let listing;
    const maxEntries = Math.min(limits.maxDirectoryEntries, this.budget.remainingEntries);
    try {
      const observed = entry.stat?.type === "symlink" ? this.observedDirectories : ancestors;
      for (const ancestor of observed) {
        const same = await this.budget.fs(() => compareObservedEntries(context.fs, entry.path, context.fs, ancestor.path, { signal: context.signal }));
        if (same === "same") { entry.cycle = true; return []; }
      }
      if (this.args.follow) this.observedDirectories.push(entry);
      if (depth === this.args.level) return [];
      this.budget.check(depth + 1, limits.maxDepth, "depth");
      await this.filters(entry, depth === 0);
      if (!entry.tree && !this.args.follow && this.args.sort !== "none" && context.fs.scanTree) {
        const retained = await this.budget.fs(() => resolveFusePath(context.fs, entry.path, { signal: context.signal, followFinal: false }));
        try {
          const tree = await this.budget.fs(() => readFuseTree(context.fs, retained.ino, entry.path, (this.args.level ?? Infinity) - depth,
            { signal: context.signal, stat: true, maxDirectoryEntries: limits.maxDirectoryEntries }));
          if (tree) entry.tree = tree;
        } finally { await retained.forget(); }
      }
      listing = (entry.tree?.children ?? await this.budget.fs(() => readFuseDirectory(context.fs, entry.path, { signal: context.signal,
        ...(Number.isFinite(maxEntries) ? { maxEntries } : {}) }))).map(item => ({ ...item, name: new TextDecoder("utf-8", { fatal: true }).decode(item.name) }));
    } catch (error) {
      context.signal.throwIfAborted();
      if (error instanceof TreeLimitError) throw error;
      if (error instanceof FsError && error.code === "EFBIG") throw new TreeLimitError(maxEntries === limits.maxDirectoryEntries ? "directory entry" : "entry", maxEntries);
      entry.error = message(error, this.budget); return [];
    }
    this.budget.check(listing.length, limits.maxDirectoryEntries, "directory entry");
    this.budget.entry(listing.length);
    const names = new Set<string>();
    const candidates: { name: string; bytes: Uint8Array }[] = [];
    for (const item of listing) {
      this.budget.step();
      this.budget.text(item.name);
      if (item.name === "." || item.name === "..") continue;
      if (!item.name || item.name.includes("/") || item.name.includes("\0") || /[\ud800-\udfff]/u.test(item.name) || names.has(item.name)) {
        entry.error = "invalid or duplicate directory entry"; return [];
      }
      names.add(item.name);
      if (!this.args.all && item.name.startsWith(".")) continue;
      const bytes = new TextEncoder().encode(item.name);
      candidates.push({ name: item.name, bytes });
    }
    // Children whose batch fails are inspected one by one, which reports their own errors.
    const observed = new Map(entry.tree?.children.map(item => [new TextDecoder("utf-8", { fatal: true }).decode(item.name), item]));
    const stats = entry.tree ? [] : await this.budget.fs(() => statFuseChildren(context.fs, entry.path, candidates.map(item => item.name), { signal: context.signal }))
      .catch(() => { context.signal.throwIfAborted(); return []; });
    const children: Entry[] = [];
    const matchedDirectory = this.args.matchdirs && entry.relative !== "" && this.args.include.some(pattern =>
      matches(pattern, new TextEncoder().encode(entry.relative), this.budget, true, this.args.ignoreCase));

    for (const [index, item] of candidates.entries()) {
      const node = observed.get(item.name);
      const child = await this.inspect(resolvePath(entry.path, item.name), `${entry.display.replace(/\/$/u, "")}/${item.name}`, item.name, node?.attr ?? stats[index]);
      if (node && !node.fallback) child.tree = node;
      child.relative = entry.relative ? `${entry.relative}/${item.name}` : item.name;
      child.ignores = entry.ignores;
      child.comments = entry.comments;
      if (!child.error) {
        if (this.args.exclude.some(pattern => matches(pattern, item.bytes, this.budget, directory(child), this.args.ignoreCase))) continue;
        if (ignored(entry.ignores, child.path, child.name, directory(child), this.budget)) continue;
        if (this.args.directories && !directory(child)) continue;
        const includeDirectory = child.stat?.type === "directory" || (this.args.follow && directory(child));
        if (!includeDirectory && !matchedDirectory && this.args.include.length && !this.args.include.some(pattern => matches(pattern, item.bytes, this.budget, directory(child), this.args.ignoreCase))) continue;
        for (const comment of entry.comments) {
          const relative = child.path.slice(comment.base.length + (comment.base === "/" ? 0 : 1));
          if (comment.patterns.some(pattern => matches(pattern, new TextEncoder().encode(relative), this.budget, directory(child)))) {
            child.info = comment.lines;
            break;
          }
        }
      }
      children.push(child);
    }
    if (this.args.filelimit > 0 && children.length > this.args.filelimit) {
      entry.limited = `${children.length} entries exceeds filelimit, not opening dir`;
      return [];
    }
    if (this.args.sort !== "none") children.sort((left, right) => {
      this.budget.step(1 + left.name.length * 4 + right.name.length * 4);
      if (this.args.dirsFirst || this.args.filesFirst) {
        const grouping = Number(directory(right)) - Number(directory(left));
        if (grouping) return this.args.filesFirst ? -grouping : grouping;
      }
      let comparison = 0;
      if (this.args.sort === "version") {
        comparison = compareVersions(new TextEncoder().encode(left.name), new TextEncoder().encode(right.name));
      } else {
        const field = this.args.sort === "size" ? "size" : this.args.sort === "mtime" ? "mtimeNs" : this.args.sort === "ctime" ? "ctimeNs" : undefined;
        if (field) {
          const a = left.stat?.[field] ?? 0n, b = right.stat?.[field] ?? 0n;
          comparison = a < b ? -1 : a > b ? 1 : 0;
          if (field === "size") comparison = -comparison;
        }
        if (!comparison) comparison = this.compareNames(left.name, right.name);
      }
      return this.args.reverse ? -comparison : comparison;
    });
    return children;
  }

  async collect(entry: Entry, ancestors: readonly Entry[], depth: number): Promise<bigint> {
    entry.children = await this.children(entry, ancestors, depth);
    entry.size = entry.stat?.size ?? 0n;
    const retained: Entry[] = [];
    for (const child of entry.children) {
      const size = await this.collect(child, [...ancestors, entry], depth + 1);
      const matched = this.args.matchdirs && this.args.include.some(pattern =>
        matches(pattern, new TextEncoder().encode(child.name), this.budget, directory(child), this.args.ignoreCase));
      if (this.args.prune && directory(child) && !child.children?.length && !matched && !child.error && !child.cycle && !child.limited) continue;
      retained.push(child);
      entry.size += size;
    }
    entry.children = retained;
    return entry.size;
  }

  async visit(entry: Entry, ancestors: readonly Entry[], prefix: string, last: boolean, depth: number): Promise<void> {
    const children = entry.children ?? await this.children(entry, ancestors, depth);
    if (directory(entry)) { if (depth > 0 || children.length || entry.limited) this.directories++; }
    else if (entry.stat) this.files++;
    if (entry.error) {
      this.budget.text(entry.error);
      this.failed = true;
      await this.budget.emit(this.budget.context.stderr, `tree: ${escapedName(entry.display, this.budget)}: ${escaped(entry.error, this.budget)}\n`);
    }
    const name = depth === 0 || this.args.full ? entry.display : entry.name;
    const annotation = entry.error ?? (entry.cycle ? "recursive, not followed" : undefined);
    const details = metadata(entry.stat, this.args.du ? entry.size : entry.stat?.size, this.args, this.budget);
    if (this.args.json) {
      const fields = { type: entry.stat?.type === "symlink" ? "link" : entry.stat?.type ?? "unknown", name,
        ...(entry.info === undefined ? {} : { info: entry.info.join("\n") }),
        ...(entry.target === undefined ? {} : { target: entry.target }), ...(entry.error === undefined ? {} : { error: entry.error }), ...details };
      await this.write(`${this.padding(depth + 1)}${serialized(fields, this.budget).slice(0, -1)}`);
      if (entry.cycle) await this.write(`,"contents":[${serialized({ error: "recursive, not followed" }, this.budget)}]`);
      if (entry.limited) await this.write(`,"contents":[${serialized({ error: entry.limited }, this.budget)}]`);
      if (children.length) {
        await this.write(`,"contents":[${this.newline()}`);
        for (let index = 0; index < children.length; index++) {
          if (index) await this.write(`,${this.newline()}`);
          await this.visit(children[index]!, [...ancestors, entry], "", index === children.length - 1, depth + 1);
        }
        await this.write(`${this.newline()}${this.padding(depth + 1)}]`);
      }
      await this.write("}");
    } else {
      const utf8 = this.args.charset === "UTF-8";
      const branch = this.args.indent && depth > 0 ? prefix + (last ? (utf8 ? "└── " : "`-- ") : (utf8 ? "├── " : "|-- ")) : "";
      const textAnnotation = annotation ?? entry.limited;
      const info = metadataText(details, this.args, this.budget);
      await this.write(`${this.args.metafirst ? info + branch : branch + info}${escapedName(name, this.budget)}${entry.target === undefined ? "" : ` -> ${escapedName(entry.target, this.budget)}`}${textAnnotation === undefined ? "" : `  [${escaped(textAnnotation, this.budget)}]`}\n`);
      if (entry.info) {
        for (const [index, line] of entry.info.entries()) {
          const marker = !utf8 ? "[" : entry.info.length === 1 ? "{" : index === 0 ? "⎧" : index === entry.info.length - 1 ? "⎩" : index === 1 ? "⎨" : "⎪";
          await this.write(`${depth === 0 ? "" : prefix + (last ? "    " : utf8 ? "│   " : "|   ")} ${marker} ${escaped(line, this.budget)}\n`);
        }
      }
      const childPrefix = depth === 0 ? "" : prefix + (last ? "    " : utf8 ? "│   " : "|   ");
      for (let index = 0; index < children.length; index++) {
        await this.visit(children[index]!, [...ancestors, entry], childPrefix, index === children.length - 1, depth + 1);
      }
    }
  }

  private newline(): string { return this.args.indent ? "\n" : ""; }
  private padding(depth: number): string { return this.args.indent ? "  ".repeat(depth) : ""; }
  private write(value: string): Promise<void> { return this.budget.emit(this.budget.context.stdout, value); }

  async run(): Promise<number> {
    this.budget.text(this.budget.context.cwd);
      for (const [paths, label] of [[this.args.gitfiles, "gitignore"], [this.args.infofiles, "info"]] as const) {
        for (const path of paths) {
          const text = await readMetadata(pathOf(this.budget.context, path), this.budget);
          if (text === undefined) throw new FsError("ENOENT", { message: `Could not load ${label} file` });
          if (label === "gitignore") this.explicitIgnores.push(...ignoreRules(text, "", this.budget));
          else this.explicitComments.push(...infoComments(text, "", this.budget));
        }
      }
      const gitdir = this.budget.context.env.GIT_DIR;
      if (this.args.gitignore && gitdir) {
        const text = await readMetadata(resolvePath(pathOf(this.budget.context, gitdir), "info/exclude"), this.budget);
        if (text !== undefined) this.explicitIgnores.push(...ignoreRules(text, "", this.budget));
      }

    if (this.args.json) await this.write(`[${this.newline()}`);
    for (let index = 0; index < this.args.operands.length; index++) {
      const operand = this.args.operands[index]!;
      this.budget.text(operand);
      this.budget.entry();
      if (this.args.json && index) await this.write(`,${this.newline()}`);
      const entry = await this.inspect(pathOf(this.budget.context, operand), operand, operand);
      const base = resolvePath(entry.path, ".");
      entry.ignores = this.explicitIgnores.map(rule => ({ ...rule, base }));
      entry.comments = this.explicitComments.map(comment => ({ ...comment, base }));
      this.observedDirectories.length = 0;
      if (this.args.du || this.args.prune) this.size += await this.collect(entry, [], 0);
      await this.visit(entry, [], "", true, 0);
    }
    if (this.args.report) {
      if (this.args.json) {
        await this.write(`,${this.newline()}${this.padding(1)}${serialized({ type: "report", ...(this.args.du ? { size: this.size } : {}), directories: this.directories,
          ...(this.args.directories ? {} : { files: this.files }) }, this.budget)}`);
      } else await this.write(`\n${this.args.du ? ` ${sizeText(this.size, this.args)}${this.args.human ? "" : " bytes"} used in ` : ""}${this.directories} ${this.directories === 1 ? "directory" : "directories"}${this.args.directories ? "" : `, ${this.files} ${this.files === 1 ? "file" : "files"}`}\n`);
    }
    if (this.args.json) await this.write(`${this.newline()}]\n`);
    return this.failed ? 1 : 0;
  }
}

export function createTreeCommand(options: TreeCommandsOptions = {}): CommandDefinition {
  const limits = settings(options);
  return { name: "tree", description: "List a bounded virtual directory tree", async execute(context) {
    const budget = new WalkBudget(context, limits);
    let args: Arguments;
    try { args = parse(context.args, budget); }
    catch (error) {
      context.signal.throwIfAborted();
      if (!(error instanceof UsageError)) throw error;
      await budget.emit(context.stderr, `tree: ${escaped(error.message, budget)}\n`);
      return { exitCode: 2 };
    }
    if (args.help || args.version) {
      await budget.emit(context.stdout, args.help ? help : "tree (virtual-bash bounded profile) 1\n");
      return { exitCode: 0 };
    }
    try { return { exitCode: await new Walker(budget, args).run() }; }
    catch (error) {
      context.signal.throwIfAborted();
      if (!(error instanceof FsError) || error.code === "EFBIG") throw error;
      await budget.emit(context.stderr, `tree: ${escaped(message(error, budget), budget)}\n`);
      return { exitCode: 1 };
    }
  } };
}
