import { statFusePath, readFuseDirectory } from "safe-bash-contracts/filesystem";
import { BytePath } from "@poe-code/safe-fs/contracts";
import { bytesFrom, concatBytes, latin1Text } from "safe-bash-byte-engine";
import { joinName } from "./names.js";
import { readFuseTree, resolveFusePath, type FuseTreeNode, statFuseChildren } from "@poe-code/safe-fs/runtime-core";
import { FsError, resolvePath, withInputByteBudget, type ByteSink, type CommandDefinition, type FuseStat } from "safe-bash-contracts";
import { input, pathOf } from "safe-bash-io-engine/internal";
import { compareCopyIdentity } from "safe-bash-contracts/filesystem-identity";
import { parse, help, type Arguments } from "./arguments.js";
import { escaped, escapedName, message, TreeLimitError, UnsupportedSortError, UsageError, WalkBudget } from "./io.js";
import { settings, type TreeCommandsOptions } from "./options.js";
import { matches } from "./pattern.js";
import { metadata, metadataText, sizeText, type Fields } from "./metadata.js";
import { collationLocale, nameComparator, compareVersions } from "./sort.js";
import { openFileOutput } from "safe-bash-contracts/filesystem-output";
import { readListing, type InputEntry } from "./input.js";
import { colorCode, colors, filename, indicator, markup, nameText, urlPath } from "./display.js";
import { readMetadata, ignoreRules, ignored, infoComments, type IgnoreRule, type InfoComment } from "./filters.js";

interface Entry {
  readonly path: BytePath;
  readonly display: Uint8Array;
  readonly name: Uint8Array;
  relative: Uint8Array | undefined;
  ignores: readonly IgnoreRule[];
  comments: readonly InfoComment[];
  info?: readonly string[];
  stat?: FuseStat;
  input?: InputEntry;
  inputRootType?: FuseStat["type"];
  page?: boolean;
  children?: Entry[];
  size?: bigint;
  tree?: FuseTreeNode;
  followed?: FuseStat;
  target?: Uint8Array;
  error?: string;
  cycle?: boolean;
  crossDevice?: boolean;
  limited?: string;
}

function type(entry: Entry): FuseStat["type"] | undefined {
  return entry.inputRootType ?? (entry.input ? entry.target !== undefined ? "symlink" : entry.input.directory ? "directory" : "file" : entry.stat?.type);
}

function directory(entry: Entry): boolean {
  return entry.input ? entry.target === undefined && entry.input.directory : (entry.followed?.type ?? type(entry)) === "directory";
}

function serialized(value: Readonly<Fields>, budget: WalkBudget): string {
  const entries = Object.entries(value).map(([key, field]) =>
    [key, field instanceof Uint8Array ? new TextDecoder("utf-8", { ignoreBOM: true }).decode(field) : field] as const);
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
  for (const [key, field] of entries) {
    if (!first) add(1);
    first = false;
    string(key); add(1);
    if (typeof field === "string") string(field);
    else add(String(field).length);
  }
  return `{${entries.map(([key, field]) => `${JSON.stringify(key)}:${typeof field === "bigint" ? field : JSON.stringify(field)}`).join(",")}}`.replace(/[\u007f-\u009f\u2028\u2029\p{Cf}]/gu,
    character => character.split("").map(unit => `\\u${unit.charCodeAt(0).toString(16).padStart(4, "0")}`).join(""));
}

class Walker {
  private directories = 0;
  private files = 0;
  private size = 0n;
  private failed = false;
  private readonly explicitIgnores: IgnoreRule[] = [];
  private readonly explicitComments: InfoComment[] = [];
  private output: ByteSink;
  private readonly palette: Map<string, string>;
  private rootDisplay: Uint8Array = new Uint8Array();
  private baseDepth = 0;
  private readonly compareNames: (left: string | Uint8Array, right: string | Uint8Array) => number;
  constructor(private readonly budget: WalkBudget, private readonly args: Arguments, private readonly observedDirectories: Entry[] = []) {
    this.output = budget.context.stdout;
    this.palette = args.color ? colors(budget) : new Map();
    const locale = collationLocale(budget.context.env);
    budget.text(locale);
    budget.step(locale.length + 1);
    this.compareNames = nameComparator(locale);
  }

  async inspect(path: BytePath, display: Uint8Array, name: Uint8Array, known?: FuseStat): Promise<Entry> {
    const { context } = this.budget;
    const options = { signal: context.signal };
    const entry: Entry = { path, display, name, relative: undefined, ignores: [], comments: [] };
    this.budget.text(path.bytes());
    this.budget.text(display);
    try {
      entry.stat = known ?? await this.budget.fs(() => statFusePath(context.fs, path, {...(options), followFinal: false}));
      if (entry.stat.type === "symlink") {
        if (!context.fs.readlink) throw new FsError("ENOTSUP", { syscall: "readlink" });
        const link = await this.budget.fs(() => resolveFusePath(context.fs, path, { ...options, followFinal: false }));
        try { entry.target = await this.budget.fs(() => context.fs.readlink(link.ino, options)); }
        finally { await link.forget(); }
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
      let base = entry.path.bytes();
      while (base.length > 1 && base.at(-1) === 47) base = base.subarray(0, -1);
      while (true) {
        const text = await readMetadata(new BytePath(joinName(base, filename)), this.budget);
        if (text !== undefined) {
          if (filename === ".gitignore") entry.ignores = [...entry.ignores, ...ignoreRules(text, base, this.budget)];
          else entry.comments = [...infoComments(text, base, this.budget), ...entry.comments];
          break;
        }
        if (!top || base.length === 1) break;
        base = base.slice(0, Math.max(1, base.lastIndexOf(47)));
      }
    }
  }

  async children(entry: Entry, ancestors: readonly Entry[], depth: number): Promise<Entry[]> {
    const { context, limits } = this.budget;
    const relative = entry.relative;
    const matchedDirectory = this.args.matchdirs && relative !== undefined && relative.length > 0 && this.args.include.some(pattern =>
      matches(pattern, relative, this.budget, true, this.args.ignoreCase));
    if (entry.input) {
      if (depth === this.args.level || !directory(entry)) return [];
      const children: Entry[] = [];
      for (const child of entry.input.children.values()) {
        this.budget.step();
        if (depth > 0 && !this.args.all && child.name.startsWith(".")) continue;
        const bytes = bytesFrom(child.name);
        if (this.args.exclude.some(pattern => matches(pattern, bytes, this.budget, child.directory, this.args.ignoreCase, "basename"))) continue;
        if (this.args.directories && !child.directory) continue;
        if (!child.directory && !matchedDirectory && this.args.include.length && !this.args.include.some(pattern => matches(pattern, bytes, this.budget, child.directory, this.args.ignoreCase, "basename"))) continue;
        const path = new BytePath(joinName(entry.path.bytes(), bytes)), display = joinName(entry.display, bytes);
        this.budget.text(path.bytes());
        this.budget.text(display);
        if (ignored(entry.ignores, path, bytes, child.directory, this.budget)) continue;
        children.push({ path, display, name: bytes,
          relative: this.args.matchdirs ? entry.relative?.length ? joinName(entry.relative, bytes) : bytes : undefined,
          ignores: entry.ignores, comments: [], input: child, ...(child.target === undefined ? {} : { target: bytesFrom(child.target) }) });
      }
      return this.limitAndOrder(entry, children);
    }
    if (entry.error || !directory(entry) || (depth > 0 && entry.stat?.type === "symlink" && !this.args.follow)) return [];
    const device = (entry.followed ?? entry.stat)?.dev;
    const rootDevice = (ancestors[0]?.followed ?? ancestors[0]?.stat)?.dev;
    if (this.args.oneFileSystem && ancestors.length && device !== undefined && rootDevice !== undefined && device !== rootDevice) { entry.crossDevice = true; return []; }
    let listing;
    const maxEntries = Math.min(limits.maxDirectoryEntries, this.budget.remainingEntries);
    try {
      const observed = entry.stat?.type === "symlink" ? this.observedDirectories : ancestors;
      if (observed.length) {
        const cycle = await this.budget.fs(async () => {
          const current = await resolveFusePath(context.fs, entry.path, { signal: context.signal });
          try {
            for (const [index, ancestor] of observed.entries()) {
              const compare = async () => {
                const parent = await resolveFusePath(context.fs, ancestor.path, { signal: context.signal });
                try { return await compareCopyIdentity(context.fs, current, parent, { signal: context.signal }); }
                finally { await parent.forget(); }
              };
              // Keep one work charge and cancellation/yield boundary per comparison.
              let pending: ReturnType<typeof compare> | undefined;
              try {
                const same = index === 0 ? await compare() : await this.budget.fs(() => pending = compare());
                if (same === "same") return true;
              } catch (error) {
                // The budget can reject before an uncooperative provider settles.
                // Keep current retained while that provider still observes it.
                await pending?.catch(() => {});
                throw error;
              }
            }
            return false;
          } finally { await current.forget(); }
        });
        if (cycle) { entry.cycle = true; return []; }
      }
      if (depth === this.args.level) return [];
      if (this.args.follow) this.observedDirectories.push(entry);
      this.budget.check(this.baseDepth + depth + 1, limits.maxDepth, "depth");
      await this.filters(entry, depth === 0);
      if (!entry.tree && !this.args.oneFileSystem && !this.args.follow && this.args.sort !== "none" && context.fs.scanTree) {
        const retained = await this.budget.fs(() => resolveFusePath(context.fs, entry.path, { signal: context.signal }));
        try {
          const tree = await this.budget.fs(() => readFuseTree(context.fs, retained.ino, entry.path, (this.args.level ?? Infinity) - depth,
            { signal: context.signal, stat: true, maxDirectoryEntries: limits.maxDirectoryEntries }));
          if (tree) entry.tree = tree;
        } finally { await retained.forget(); }
      }
      listing = entry.tree?.children ?? await this.budget.fs(() => readFuseDirectory(context.fs, entry.path, { signal: context.signal,
        ...(Number.isFinite(maxEntries) ? { maxEntries } : {}) }));
    } catch (error) {
      context.signal.throwIfAborted();
      if (error instanceof TreeLimitError) throw error;
      if (error instanceof FsError && error.code === "EFBIG") throw new TreeLimitError(maxEntries === limits.maxDirectoryEntries ? "directory entry" : "entry", maxEntries);
      entry.error = message(error, this.budget); return [];
    }
    this.budget.check(listing.length, limits.maxDirectoryEntries, "directory entry");
    this.budget.entry(listing.length);
    const names = new Set<string>();
    const candidates: { name: Uint8Array; key: string }[] = [];
    for (const item of listing) {
      this.budget.step();
      this.budget.text(item.name);
      const key = latin1Text(item.name);
      if (key === "." || key === ".." || (this.args.rerun && this.args.level && key === "00Tree.html")) continue;
      if (!item.name.length || item.name.includes(47) || item.name.includes(0) || names.has(key)) {
        entry.error = "invalid or duplicate directory entry"; return [];
      }
      names.add(key);
      if (!this.args.all && item.name[0] === 46) continue;
      candidates.push({ name: item.name, key });
    }
    // The text-only batch API is safe only when every name round-trips as UTF-8.
    const observed = new Map(entry.tree?.children.map(item => [latin1Text(item.name), item]));
    let stats: (FuseStat | undefined)[] = [];
    if (!entry.tree) {
      try {
        const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
        const path = decoder.decode(entry.path.bytes());
        const names = candidates.map(item => decoder.decode(item.name));
        stats = await this.budget.fs(() => statFuseChildren(context.fs, path, names, { signal: context.signal }));
      } catch (error) {
        context.signal.throwIfAborted();
        if (error instanceof TreeLimitError) throw error;
      }
    }
    const children: Entry[] = [];
    for (const [index, item] of candidates.entries()) {
      const node = observed.get(item.key);
      const child = await this.inspect(new BytePath(joinName(entry.path.bytes(), item.name)), joinName(entry.display, item.name), item.name, node?.attr ?? stats[index]);
      if (node && !node.fallback) child.tree = node;
      // Other filters use the filesystem path; only directory matching needs this copy.
      if (this.args.matchdirs) child.relative = entry.relative?.length ? joinName(entry.relative, item.name) : item.name;
      child.ignores = entry.ignores;
      child.comments = entry.comments;
      if (!child.error) {
        if (this.args.exclude.some(pattern => matches(pattern, item.name, this.budget, directory(child), this.args.ignoreCase, "basename"))) continue;
        if (ignored(entry.ignores, child.path, child.name, directory(child), this.budget)) continue;
        if (this.args.directories && !directory(child)) continue;
        const includeDirectory = child.stat?.type === "directory" || (this.args.follow && directory(child));
        if (!includeDirectory && !matchedDirectory && this.args.include.length && !this.args.include.some(pattern => matches(pattern, item.name, this.budget, directory(child), this.args.ignoreCase, "basename"))) continue;
        for (const comment of entry.comments) {
          const relative = comment.base.length === 0 ? child.display
            : child.path.bytes().subarray(comment.base.length + (comment.base.length === 1 && comment.base[0] === 47 ? 0 : 1));
          if (comment.patterns.some(pattern => matches(pattern, relative, this.budget, directory(child)))) {
            child.info = comment.lines;
            break;
          }
        }
      }
      children.push(child);
    }
    return this.limitAndOrder(entry, children);
  }

  private limitAndOrder(entry: Entry, children: Entry[]): Entry[] {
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
        comparison = compareVersions(left.name, right.name);
      } else {
        const field = this.args.sort === "size" ? "size" : this.args.sort === "mtime" ? "mtimeNs" : this.args.sort === "ctime" ? "ctimeNs" : undefined;
        if (field) {
          const a = (field === "size" ? left.size : undefined) ?? left.stat?.[field] ?? 0n;
          const b = (field === "size" ? right.size : undefined) ?? right.stat?.[field] ?? 0n;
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
    const childAncestors = entry.children.length ? [...ancestors, entry] : ancestors;
    for (const child of entry.children) {
      const size = await this.collect(child, childAncestors, depth + 1);
      const matched = this.args.matchdirs && this.args.include.some(pattern =>
        matches(pattern, child.name, this.budget, directory(child), this.args.ignoreCase));
      if (this.args.prune && directory(child) && !child.children?.length && !matched && !child.error && !child.limited) continue;
      retained.push(child);
      entry.size += size;
    }
    entry.children = this.args.du && this.args.sort === "size" ? this.limitAndOrder(entry, retained) : retained;
    return entry.size;
  }

  async visit(entry: Entry, ancestors: readonly Entry[], prefix: string, last: boolean, depth: number): Promise<void> {
    const children = entry.children ?? await this.children(entry, ancestors, depth);
    const childAncestors = children.length ? [...ancestors, entry] : ancestors;
    if (this.args.rerun && depth === this.args.level && !entry.input && directory(entry) && !entry.error && !entry.cycle && !entry.crossDevice &&
      (type(entry) !== "symlink" || this.args.follow)) {
      const page = { ...entry };
      delete page.tree;
      delete page.children;
      try {
        const walker = new Walker(this.budget, this.args, this.observedDirectories);
        walker.rootDisplay = this.rootDisplay;
        const status = await walker.run(new BytePath(joinName(entry.path.bytes(), "00Tree.html")), page, ancestors);
        if (status) this.failed = true;
        entry.page = true;
      } catch (error) {
        this.budget.context.signal.throwIfAborted();
        if (!(error instanceof FsError) || error.code === "EFBIG") throw error;
        entry.error = message(error, this.budget);
      }
    }
    if (directory(entry)) { if (entry.input || depth > 0 || children.length || entry.limited) this.directories++; }
    else if (type(entry)) this.files++;
    if (entry.error) {
      this.budget.text(entry.error);
      this.failed = true;
      await this.budget.emit(this.budget.context.stderr, `tree: ${escapedName(entry.display, this.budget)}: ${escaped(entry.error, this.budget)}\n`);
    }
    const name = depth === 0 || this.args.full ? entry.display : entry.name;
    // Native Tree annotates file operands without treating them as command failures.
    const openingError = depth === 0 && !entry.input && entry.stat && !directory(entry) && !entry.error ? "error opening dir" : undefined;
    const annotation = entry.error ?? openingError ?? (entry.cycle ? "recursive, not followed" : undefined);
    const details = metadata(entry.stat, this.args.du ? entry.size : entry.stat?.size, this.args, this.budget);
    if (this.args.format === "json") {
      const fields = { type: type(entry) === "symlink" ? "link" : type(entry) ?? "unknown", name: nameText(name, this.budget),
        ...(entry.info === undefined ? {} : { info: entry.info.join("\n") }),
        ...(depth === 0 || entry.target === undefined ? {} : { target: nameText(entry.target, this.budget) }), ...(entry.error === undefined || directory(entry) ? {} : { error: entry.error }), ...details };
      await this.write(`${this.padding(depth + 1)}${serialized(fields, this.budget).slice(0, -1)}`);
      if (entry.error && directory(entry)) await this.write(`,"contents":[${serialized({ error: entry.error }, this.budget)}]`);
      if (openingError) await this.write(`,"contents":[${serialized({ error: openingError }, this.budget)}]`);
      if (entry.cycle) await this.write(`,"contents":[${serialized({ error: "recursive, not followed" }, this.budget)}]`);
      if (entry.limited) await this.write(`,"contents":[${serialized({ error: entry.limited }, this.budget)}]`);
      if (children.length) {
        await this.write(`,"contents":[${this.newline()}`);
        for (let index = 0; index < children.length; index++) {
          if (index) await this.write(`,${this.newline()}`);
          await this.visit(children[index]!, childAncestors, "", index === children.length - 1, depth + 1);
        }
        await this.write(`${this.newline()}${this.padding(depth + 1)}]`);
      }
      await this.write("}");
    } else if (this.args.format === "xml") {
      const ascii = this.args.charset === "ASCII";
      const tag = type(entry) === "symlink" ? "link" : type(entry) ?? "unknown";
      await this.write(`${this.padding(depth + 1)}<${tag} name="${markup(nameText(name, this.budget), this.budget, ascii, true)}"${entry.info === undefined ? "" : ` info="${markup(entry.info.join("\n"), this.budget, false, true)}"`}${depth === 0 || entry.target === undefined ? "" : ` target="${markup(nameText(entry.target, this.budget), this.budget, ascii, true)}"`}>`);
      if (annotation ?? entry.limited) await this.write(`<error>${markup((annotation ?? entry.limited)!, this.budget, ascii)}</error>`);
      if (children.length) {
        await this.write("\n");
        for (const child of children) await this.visit(child, childAncestors, "", true, depth + 1);
        await this.write(this.padding(depth + 1));
      }
      await this.write(`</${tag}>${this.newline()}`);
    } else {
      const utf8 = this.args.charset === "UTF-8";
      const ansi = this.args.graphics === "ansi" && this.args.format === "text";
      let branch = this.args.indent && depth > 0 ? prefix + (last ? (utf8 ? "└── " : "`-- ") : (utf8 ? "├── " : "|-- ")) : "";
      if (ansi && branch) branch = `\x1b(0${prefix}${last ? "m" : "t"}qq \x1b(B`;
      const textAnnotation = annotation ?? entry.limited;
      if (this.args.format === "html") {
        const href = this.htmlHref(entry);
        const label = markup(nameText(name, this.budget), this.budget) + (this.args.classify ? indicator((entry.followed ?? entry.stat)?.type ?? type(entry), entry.stat?.mode) : "");
        const css = this.args.color ? ` class="${type(entry) === "symlink" ? "LINK" : directory(entry) ? "DIR" : (entry.stat?.mode ?? 0) & 0o111 ? "EXEC" : "NORM"}"` : "";
        await this.write(`\t${markup(branch, this.budget).replaceAll(" ", "&nbsp;")}${this.args.nolinks ? label : `<a${css}${entry.info === undefined ? "" : ` title="${markup(entry.info.join("\n"), this.budget)}"`} href="${markup(href, this.budget)}">${label}</a>`}${textAnnotation === undefined ? "" : ` [${markup(textAnnotation, this.budget)}]`}<br>\n`);
      } else {
        if (this.args.metafirst) await this.write(metadataText(details, this.args, this.budget));
        if (this.args.charset === "IBM437" && !ansi) {
          const bytes = Uint8Array.from(branch, character => character === "`" ? 0xc0 : character === "-" ? 0xc4 : character.charCodeAt(0));
          for (let index = 0; index < branch.length; index++) if (branch[index] === "|") bytes[index] = branch[index + 1] === "-" ? 0xc3 : 0xb3;
          await this.budget.emitBytes(this.output, bytes);
        } else await this.write(branch);
        if (!this.args.metafirst) await this.write(metadataText(details, this.args, this.budget));
        await this.write(this.textName(entry, name, false, depth === 0));
        if (depth > 0 && entry.target !== undefined) { await this.write(" -> "); await this.write(this.textName(entry, entry.target, true, false)); }
        if (textAnnotation !== undefined) await this.write(`  [${escaped(textAnnotation, this.budget)}]`);
        await this.write("\n");
      }
      const childPrefix = depth === 0 ? "" : prefix + (last ? "    " : ansi ? "x   " : utf8 ? "│   " : "|   ");
      if (entry.info && this.args.format === "text") {
        for (const [index, line] of entry.info.entries()) {
          const marker = !utf8 ? "[" : entry.info.length === 1 ? "{" : index === 0 ? "⎧" : index === entry.info.length - 1 ? "⎩" : index === 1 ? "⎨" : "⎪";
          await this.write(`${childPrefix} ${marker} ${escaped(line, this.budget)}\n`);
        }
      }
      for (let index = 0; index < children.length; index++) {
        await this.visit(children[index]!, childAncestors, childPrefix, index === children.length - 1, depth + 1);
      }
    }
  }

  private textName(entry: Entry, name: Uint8Array, target: boolean, root: boolean): Uint8Array {
    const stat = target ? entry.followed : entry.stat;
    const kind = target ? entry.followed?.type : type(entry);
    let text = bytesFrom(filename(name, this.args, this.budget));
    if (this.args.color) text = concatBytes([bytesFrom(`\x1b[${colorCode(kind, stat?.mode ?? 0, new TextDecoder().decode(name), this.palette)}m`), text, bytesFrom("\x1b[0m")]);
    if (this.args.hyperlink) {
      const uri = `${this.args.scheme}${this.args.authority}${urlPath(entry.path.bytes())}${root && directory(entry) ? "/" : ""}`;
      // Encode controls in caller-supplied URL components before emitting terminal delimiters.
      const safe = [...uri].map(character => character.codePointAt(0)! < 32 || character.codePointAt(0)! === 127 ? encodeURIComponent(character) : character).join("");
      text = concatBytes([bytesFrom(`\x1b]8;;${safe}\x1b\\`), text, bytesFrom("\x1b]8;;\x1b\\")]);
    }
    if (this.args.classify && !(this.args.directories && kind === "directory") && (root || target || entry.target === undefined)) {
      text = concatBytes([text, bytesFrom(root && kind === "symlink" ? "@" : indicator(kind, stat?.mode))]);
    }
    this.budget.outputText(text);
    return text;
  }

  private htmlHref(entry: Entry): string {
    const strip = this.args.href.startsWith("-");
    const base = strip ? this.args.href.slice(1) : this.args.href;
    let path = entry.display;
    if (strip) path = path.subarray(this.rootDisplay.length + (path[this.rootDisplay.length] === 47 ? 1 : 0));
    else if (path.length === 1 && path[0] === 46) path = new Uint8Array();
    else if (path[0] === 46 && path[1] === 47) path = path.subarray(2);
    return `${base}${urlPath(path)}${directory(entry) && !(path.length ? path.at(-1) === 47 : base.endsWith("/")) ? "/" : ""}${entry.page ? "00Tree.html" : ""}`;
  }

  private newline(): string { return this.args.indent ? "\n" : ""; }
  private padding(depth: number): string { return this.args.indent ? "  ".repeat(depth) : ""; }
  private write(value: string | Uint8Array): Promise<void> { return typeof value === "string" ? this.budget.emit(this.output, value) : this.budget.emitBytes(this.output, value); }

  private async customHtml(path: string): Promise<void> {
    this.budget.text(path);
    for await (const chunk of input(this.budget.context, path)) {
      this.budget.step(chunk.length + 1);
      await this.budget.emitBytes(this.output, chunk);
    }
  }

  async run(output?: string | BytePath, root?: Entry, ancestors: readonly Entry[] = []): Promise<number> {
    if (!root) {
      for (const [paths, label] of [[this.args.gitfiles, "gitignore"], [this.args.infofiles, "info"]] as const) {
        for (const path of paths) {
          const text = await readMetadata(pathOf(this.budget.context, path), this.budget);
          if (text === undefined) throw new FsError("ENOENT", { message: `Could not load ${label} file` });
          if (label === "gitignore") this.explicitIgnores.push(...ignoreRules(text, new Uint8Array(), this.budget));
          else this.explicitComments.push(...infoComments(text, new Uint8Array(), this.budget));
        }
      }
      const gitdir = this.budget.context.env.GIT_DIR;
      if (this.args.gitignore && gitdir) {
        const text = await readMetadata(resolvePath(pathOf(this.budget.context, gitdir), "info/exclude"), this.budget);
        if (text !== undefined) this.explicitIgnores.push(...ignoreRules(text, new Uint8Array(), this.budget));
      }
    }
    const path = typeof output === "string" ? pathOf(this.budget.context, output) : output;
    if (path !== undefined) { this.budget.text(typeof path === "string" ? path : path.bytes()); this.budget.step(); }
    const file = path === undefined ? undefined : await openFileOutput(this.budget.context, path, { flag: "w" });
    if (file) this.output = file.sink;
    try {
      const status = await this.document(root, ancestors);
      await file?.finish();
      return status;
    } catch (error) {
      await file?.abort(error);
      throw error;
    }
  }

  private async document(root?: Entry, ancestors: readonly Entry[] = []): Promise<number> {
    this.baseDepth = ancestors.length;
    this.budget.text(this.budget.context.cwd);
    if (this.args.format === "json") await this.write(`[${this.newline()}`);
    if (this.args.format === "xml") await this.write(`<?xml version="1.0" encoding="${this.args.charset === "IBM437" ? "UTF-8" : this.args.charset}"?>${this.newline()}<tree>${this.newline()}`);
    if (this.args.format === "html") {
      if (this.args.intro !== undefined) await this.customHtml(this.args.intro);
      else {
        const title = markup(this.args.title, this.budget);
        await this.write(`<!DOCTYPE html>\n<html>\n<head>\n<meta charset="UTF-8">\n<title>${title}</title>\n<style>body{font-family:monospace}a{text-decoration:none}a:hover{text-decoration:underline}.NORM{color:black}.DIR{color:blue}.LINK{color:teal}.EXEC{color:green}</style>\n</head>\n<body>\n<h1>${title}</h1>\n`);
      }
    }
    const operands = root ? [root.display] : this.args.operands;
    for (let index = 0; index < operands.length; index++) {
      const operand = operands[index]!;
      let display = operand;
      if (this.args.full) {
        let end = display.length;
        while (end > 1 && display[end - 1] === 47) end--;
        display = display.subarray(0, end);
      }
      if (!root) this.rootDisplay = display;
      this.budget.text(operand);
      this.budget.entry();
      if (this.args.format === "json" && index) await this.write(`,${this.newline()}`);
      let entry: Entry;
      if (root) entry = root;
      else {
        // Validate cwd without decoding the operand's native filename bytes.
        pathOf(this.budget.context, "/");
        const path = new BytePath(operand[0] === 47 ? operand : joinName(bytesFrom(this.budget.context.cwd), operand));
        if (this.args.input !== "filesystem") {
          entry = { path, display, name: operand, relative: undefined, ignores: [], comments: [] };
          try {
            const source = new TextDecoder("utf-8", { ignoreBOM: true }).decode(operand);
            entry.input = await readListing(source, this.args, this.budget);
            // Only the operand has filesystem metadata; its listed children remain declarative.
            if (source !== "." && source !== "-") entry.inputRootType = (await this.budget.fs(() =>
              statFusePath(this.budget.context.fs, path, { signal: this.budget.context.signal, followFinal: false }))).type;
          }
          catch (error) {
            this.budget.context.signal.throwIfAborted();
            if (error instanceof TreeLimitError) throw error;
            entry.error = message(error, this.budget);
          }
        } else {
          entry = await this.inspect(path, display, operand);
        }
      }
      if (!root) {
        let base = entry.path.bytes();
        while (base.length > 1 && base.at(-1) === 47) base = base.subarray(0, -1);
        entry.ignores = this.explicitIgnores.map(rule => ({ ...rule, base }));
        entry.comments = this.explicitComments;
      }
      if (!root) this.observedDirectories.length = 0;
      if (this.args.du || this.args.prune) await this.collect(entry, ancestors, 0);
      if (this.args.du) this.size += entry.size ?? 0n;
      await this.visit(entry, ancestors, "", true, 0);
    }
    if (this.args.report) {
      if (this.args.format === "json") {
        await this.write(`,${this.newline()}${this.padding(1)}${serialized({ type: "report", ...(this.args.du ? { size: this.size } : {}), directories: this.directories,
          ...(this.args.directories ? {} : { files: this.files }) }, this.budget)}`);
      } else if (this.args.format === "xml") {
        await this.write(`${this.padding(1)}<report>${this.newline()}${this.padding(2)}<directories>${this.directories}</directories>${this.newline()}`);
        if (!this.args.directories) await this.write(`${this.padding(2)}<files>${this.files}</files>${this.newline()}`);
        await this.write(`${this.padding(1)}</report>${this.newline()}`);
      } else {
        const report = `${this.args.du ? ` ${sizeText(this.size, this.args)}${this.args.human ? "" : " bytes"} used in ` : ""}${this.directories} ${this.directories === 1 ? "directory" : "directories"}${this.args.directories ? "" : `, ${this.files} ${this.files === 1 ? "file" : "files"}`}`;
        await this.write(this.args.format === "html" ? `<p>${report}</p>\n` : `\n${report}\n`);
      }
    }
    if (this.args.format === "json") await this.write(`${this.newline()}]\n`);
    if (this.args.format === "xml") await this.write("</tree>\n");
    if (this.args.format === "html") {
      if (this.args.outro !== undefined) await this.customHtml(this.args.outro);
      else await this.write("</body>\n</html>\n");
    }
    return this.failed ? 1 : 0;
  }
}

export function createTreeCommand(options: TreeCommandsOptions = {}): CommandDefinition {
  const limits = settings(options);
  return { name: "tree", description: "List a bounded virtual directory tree", execute: withInputByteBudget(async context => {
    const budget = new WalkBudget(context, limits);
    let args: Arguments;
    try { args = parse(context.args, budget); }
    catch (error) {
      context.signal.throwIfAborted();
      if (!(error instanceof UsageError)) throw error;
      if (error instanceof UnsupportedSortError) await budget.emit(context.stdout, "name,version,size,mtime,ctime,none\n");
      await budget.emit(context.stderr, `tree: ${escaped(error.message, budget)}\n`);
      return { exitCode: error.exitCode };
    }
    if (args.help || args.version) {
      await budget.emit(context.stdout, args.help ? help : "tree (virtual-bash bounded profile) 1\n");
      return { exitCode: 0 };
    }
    try { return { exitCode: await new Walker(budget, args).run(args.output) }; }
    catch (error) {
      context.signal.throwIfAborted();
      if (!(error instanceof FsError) || error.code === "EFBIG") throw error;
      await budget.emit(context.stderr, `tree: ${escaped(message(error, budget), budget)}\n`);
      return { exitCode: 1 };
    }
  }) };
}
