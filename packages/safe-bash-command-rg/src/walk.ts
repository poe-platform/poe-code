import { pathText, pathBytes, canonicalPath } from "./paths.js";
import { readFuseTree, resolveFusePath, isFsError, type FuseTreeNode, type FuseFileSystem } from "@poe-code/safe-fs/runtime-core";
import { compareBytes, bytesFrom } from "safe-bash-byte-engine";
import { BytePath, readFuseFile, readFuseDirectory, statFusePath } from "@poe-code/safe-fs/core";
import { assertCommandRequirements, dirname, FsError, isPathWithin, relativePath, resolvePath, type CommandContext, type DirectoryEntry } from "safe-bash-contracts";
import { RegexExecutionError, type RegexSession } from "safe-bash-regex-engine/execution/portable";
import { Glob, ignoreRules, matchGlobs, type IgnoreRule } from "./glob.js";
import { SearchError, type Arguments } from "./options.js";
import { Limits, pathFor } from "./shared.js";
import { assertPathRequirements, searchRequirements } from "safe-bash-io-engine/commands/search/requirements";
import { defaultFileTypes } from "./file-types.js";

export interface FileTarget {
  path: string;
  label: string;
  explicit: boolean;
  recursive: boolean;
}

const EMPTY_IGNORE_RULES: IgnoreRule[] = [];
const EMPTY_GLOBS: { glob: Glob; include: boolean }[] = [];

const IGNORE_CANDIDATES_VCS_DOT: readonly [string, number][] = [[".gitignore", 1], [".ignore", 2], [".rgignore", 3]];
const IGNORE_CANDIDATES_DOT_ONLY: readonly [string, number][] = [[".ignore", 2], [".rgignore", 3]];
const IGNORE_CANDIDATES_VCS_ONLY: readonly [string, number][] = [[".gitignore", 1]];
const IGNORE_CANDIDATES_NONE: readonly [string, number][] = [];

function isAsciiPath(path: string): boolean {
  for (let index = 0; index < path.length; index++) if (path.charCodeAt(index) > 127) return false;
  return true;
}

function compareEntryNames(left: string, right: string): number {
  const min = Math.min(left.length, right.length);
  for (let i = 0; i < min; i++) {
    const a = left.charCodeAt(i);
    const b = right.charCodeAt(i);
    if (a >= 0xd800 || b >= 0xd800) return compareBytes(pathBytes(left), pathBytes(right));
    if (a !== b) return a - b;
  }
  return left.length - right.length;
}

export class Walker {
  private globs!: { glob: Glob; include: boolean }[];
  private hasPositive!: boolean;
  private typeGlobs: { glob: Glob; include: boolean }[] = EMPTY_GLOBS;
  private hasPositiveType!: boolean;
  private cache: Map<string, { rules: IgnoreRule[]; repository: boolean; root: boolean }> | undefined;
  private globalRules: IgnoreRule[] | undefined;
  private explicitRules: IgnoreRule[] = EMPTY_IGNORE_RULES;
  constructor(private context: CommandContext, private args: Arguments, private limits: Limits, private report: (error: unknown) => Promise<void>, private session: RegexSession) {
    this.resetForRun(context, args, limits, report, session);
  }
  resetForRun(context: CommandContext, args: Arguments, limits: Limits, report: (error: unknown) => Promise<void>, session: RegexSession): void {
    this.context = context;
    this.args = args;
    this.limits = limits;
    this.report = report;
    this.session = session;
    if (args.globs.length > 0) {
      const globs = new Array<{ glob: Glob; include: boolean }>(args.globs.length);
      let hasPos = false;
      for (let i = 0; i < args.globs.length; i++) {
        const g = args.globs[i]!;
        const neg = g.source.charCodeAt(0) === 33;
        if (!neg) hasPos = true;
        globs[i] = { glob: new Glob(neg ? g.source.slice(1) : g.source, g.insensitive), include: !neg };
      }
      this.globs = globs;
      this.hasPositive = hasPos;
    } else {
      this.globs = EMPTY_GLOBS;
      this.hasPositive = false;
    }
    if (args.types.length > 0) {
      let hasPosType = false;
      for (let i = 0; i < args.types.length; i++) {
        if (args.types[i]!.include) { hasPosType = true; break; }
      }
      this.hasPositiveType = hasPosType;
    } else {
      this.hasPositiveType = false;
    }
    this.typeGlobs = EMPTY_GLOBS;
    this.cache = undefined;
    this.globalRules = undefined;
    this.explicitRules = EMPTY_IGNORE_RULES;
  }
  needsValidation(): boolean {
    return this.globs.length > 0 || this.args.types.length > 0 || (this.args.ignoreFiles && this.args.ignorePaths.length > 0);
  }
  async validate(): Promise<void> {
    if (this.globs.length) await matchGlobs(this.globs.map(rule => rule.glob), [], this.session);
    if (this.args.types.length) {
      this.typeGlobs = [];
      const selected = new Map<string, boolean>();
      for (const selection of this.args.types) {
        const names = selection.name === "all" ? Object.keys(this.args.fileTypes ?? defaultFileTypes) : [selection.name];
        for (const name of names) {
          await this.limits.tick();
          for (const pattern of (this.args.fileTypes ?? defaultFileTypes)[name]!) {
            await this.limits.tick();
            selected.delete(pattern);
            selected.set(pattern, selection.include);
          }
        }
      }
      for (const [source, include] of selected) this.typeGlobs.push({ glob: new Glob(source), include });
      if (this.typeGlobs.length) await matchGlobs(this.typeGlobs.map(rule => rule.glob), [], this.session);
    }
    if (this.args.ignoreFiles && this.args.ignorePaths.length) {
      this.explicitRules = [];
      for (const operand of this.args.ignorePaths) {
        const path = pathFor(this.context, operand);
        await assertPathRequirements(this.context, searchRequirements, ["ignore-file"], [path]);
        const bytes = await readFuseFile(this.context.fs, new BytePath(pathBytes(path)), { signal: this.context.signal });
        this.explicitRules.push(...await ignoreRules(new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytesFrom(bytes)), this.context.cwd, -2, this.session));
      }
    }
  }
  private async exists(path: string): Promise<boolean> {
    try {
      await assertPathRequirements(this.context, searchRequirements, ["metadata"], [path]);
      await statFusePath(this.context.fs, new BytePath(pathBytes(path)), { signal: this.context.signal, followFinal: false }); return true;
    }
    catch (error) { this.context.signal.throwIfAborted(); if ((error as { code?: string }).code === "ENOENT") return false; throw error; }
  }
  private async readIgnoreFile(path: string): Promise<string | undefined> {
    await this.limits.tick();
    await assertPathRequirements(this.context, searchRequirements, ["ignore-file"], [path]);
    try {
      const bytes = await readFuseFile(this.context.fs, new BytePath(pathBytes(path)), {
        signal: this.context.signal,
        ...(this.limits.hasFiniteMaxFileBytes ? { maxBytes: this.limits.maxFileBytes } : {}),
      });
      return new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytesFrom(bytes));
    } catch (error) {
      this.context.signal.throwIfAborted();
      const code = (error as { code?: string }).code;
      if (code !== "ENOENT" && code !== "ENOTDIR") await this.report(error);
      return undefined;
    }
  }
  private async loadGlobalRules(): Promise<IgnoreRule[]> {
    if (this.globalRules) return this.globalRules;
    this.globalRules = EMPTY_IGNORE_RULES;
    const home = this.context.env.HOME;
    const config = this.context.env.XDG_CONFIG_HOME || (home ? `${home}/.config` : undefined);
    let excludes: string | undefined;
    for (const file of [home ? `${home}/.gitconfig` : undefined, config ? `${config}/git/config` : undefined]) {
      if (!file) continue;
      const contents = await this.readIgnoreFile(pathFor(this.context, file));
      if (contents === undefined) continue;
      // Like ripgrep, discover the first excludesFile setting in each global
      // config, with the home config taking precedence over XDG.
      for (const line of contents.split("\n")) {
        const equals = line.indexOf("=");
        if (equals < 0 || line.slice(0, equals).trim().toLowerCase() !== "excludesfile") continue;
        let value = line.slice(equals + 1).trim();
        if (value.startsWith('"') && value.endsWith('"')) value = value.slice(1, -1).trim();
        if (!value) continue;
        excludes = home && value.startsWith("~/") ? `${home}/${value.slice(2)}` : value;
        break;
      }
      if (excludes !== undefined) break;
    }
    excludes ??= config ? `${config}/git/ignore` : undefined;
    if (excludes) {
      const contents = await this.readIgnoreFile(pathFor(this.context, excludes));
      if (contents !== undefined) this.globalRules = await ignoreRules(contents, this.context.cwd, -1, this.session);
    }
    return this.globalRules;
  }
  private async load(directory: string, inherited: readonly IgnoreRule[], repository: boolean, entries?: readonly DirectoryEntry[]): Promise<{ rules: IgnoreRule[]; repository: boolean }> {
    const base = resolvePath("/", directory);
    const key = `${base}:${repository}`;
    const cached = this.cache?.get(key);
    if (cached) {
      if (cached.rules.length === 0 && (!cached.root || inherited.length === 0)) {
        return { repository: cached.repository, rules: inherited as IgnoreRule[] };
      }
      return { repository: cached.repository, rules: [...(cached.root ? inherited.filter(rule => rule.priority !== 1 && rule.priority !== 0) : inherited), ...cached.rules] };
    }
    const hasGit = entries ? entries.some(entry => entry.name === ".git") : await this.exists(`${directory}/.git`);
    const root = hasGit && this.args.requireGit;
    repository ||= hasGit;
    if (root && inherited.length > 0) inherited = inherited.filter(rule => rule.priority !== 1 && rule.priority !== 0);
    let local: IgnoreRule[] = EMPTY_IGNORE_RULES;
    if (this.args.ignore) {
      if (hasGit && this.args.ignoreVcs) {
        let gitDirectory = `${directory}/.git`;
        await assertPathRequirements(this.context, searchRequirements, ["metadata"], [gitDirectory]);
        if ((await statFusePath(this.context.fs, new BytePath(pathBytes(gitDirectory)), { signal: this.context.signal })).type === "file") {
          const marker = (await this.readIgnoreFile(gitDirectory))?.split("\n", 1)[0]?.trim();
          if (marker?.startsWith("gitdir: ")) {
            gitDirectory = resolvePath(directory, marker.slice(8));
            const common = (await this.readIgnoreFile(`${gitDirectory}/commondir`))?.split("\n", 1)[0]?.trim();
            if (common) gitDirectory = resolvePath(gitDirectory, common);
          }
        }
        const contents = await this.readIgnoreFile(`${gitDirectory}/info/exclude`);
        if (contents !== undefined) local = await ignoreRules(contents, base, 0, this.session);
      }
      const wantVcs = this.args.ignoreVcs && (repository || !this.args.requireGit);
      const wantDot = this.args.ignoreDot;
      const names = wantVcs && wantDot ? IGNORE_CANDIDATES_VCS_DOT : wantDot ? IGNORE_CANDIDATES_DOT_ONLY : wantVcs ? IGNORE_CANDIDATES_VCS_ONLY : IGNORE_CANDIDATES_NONE;
      let checkedIgnoreReq = false;
      for (let i = 0; i < names.length; i++) {
        const [name, priority] = names[i]!;
        if (entries && !entries.some(entry => entry.name === name)) {
          if (!checkedIgnoreReq) {
            checkedIgnoreReq = true;
            // The directory listing already proves this file absent. Preserve
            // mode admission without resolving a path we will never read.
            assertCommandRequirements(this.context, searchRequirements, ["ignore-file"]);
          }
          continue;
        }
        checkedIgnoreReq = true;
        await assertPathRequirements(this.context, searchRequirements, ["ignore-file"], [`${directory}/${name}`]);
        try {
          const data = await readFuseFile(this.context.fs, new BytePath(pathBytes(`${directory}/${name}`)), { signal: this.context.signal });
          if (local === EMPTY_IGNORE_RULES) local = [];
          local.push(...await ignoreRules(new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytesFrom(data)), base, priority, this.session));
        } catch (error) {
          this.context.signal.throwIfAborted();
          if (error instanceof RegexExecutionError) throw error;
          if ((error as { code?: string }).code !== "ENOENT") await this.report(error);
        }
      }
    }
    if (this.cache || local !== EMPTY_IGNORE_RULES || root || directory !== "/") {
      (this.cache ??= new Map()).set(key, { repository, rules: local, root });
    }
    return { repository, rules: local.length === 0 ? (inherited as IgnoreRule[]) : inherited.length === 0 ? local : [...inherited, ...local] };
  }
  private async accepted(path: string, name: string, directory: boolean, rules: readonly IgnoreRule[]): Promise<boolean> {
    if (this.globs.length) {
      let override: boolean | undefined;
      const relative = relativePath(this.context.cwd, path);
      const overrides = await matchGlobs(this.globs.map(rule => rule.glob), this.globs.map(() => ({ path: relative, directory, ancestors: false })), this.session);
      for (let index = 0; index < overrides.length; index++) if (overrides[index]) override = this.globs[index]!.include;
      if (override !== undefined) return override;
      if (this.hasPositive && !directory) return false;
    }
    let include: boolean | undefined;
    if (rules.length) {
      let priority = -Infinity;
      let previousBase: string | undefined;
      let relative = "";
      let within = false;
      for (let offset = 0; offset < rules.length;) {
        previousBase = undefined;
        const group: IgnoreRule[] = [];
        const groupPriority = rules[offset]!.priority;
        while (offset < rules.length && rules[offset]!.priority === groupPriority) {
          const rule = rules[offset++]!;
          if (rule.base !== previousBase) {
            previousBase = rule.base;
            within = rule.priority === -1 || isPathWithin(rule.base, path);
            relative = within ? relativePath(rule.base, path) : "";
          }
          if (rule.priority >= priority && within && rule.glob.mayMatch(relative, directory)) group.push(rule);
        }
        const matches = await matchGlobs(group.map(rule => rule.glob), group.map(rule => ({ path: relativePath(rule.base, path), directory, ancestors: false })), this.session);
        for (let index = 0; index < matches.length; index++) if (matches[index]) {
          priority = groupPriority; include = group[index]!.include;
        }
      }
    }
    if (include === false) return false;
    if (!directory && this.typeGlobs.length) {
      const matches = await matchGlobs(this.typeGlobs.map(rule => rule.glob), this.typeGlobs.map(() => ({ path: name, directory: false, ancestors: false })), this.session);
      let selected: boolean | undefined;
      for (let index = 0; index < matches.length; index++) if (matches[index]) selected = this.typeGlobs[index]!.include;
      if (selected !== undefined) return selected;
      if (this.hasPositiveType) return false;
    }
    if (include !== undefined) return include;
    return this.args.hidden || !name.startsWith(".");
  }
  private async walkDirectory(path: string, label: string, depth: number, ancestors: Map<string, string>, rules: readonly IgnoreRule[], repository: boolean, onTarget: (target: FileTarget) => boolean | Promise<boolean>, tree?: FuseTreeNode): Promise<boolean> {
    if (depth >= this.args.maxDepth) return true;
    await assertPathRequirements(this.context, searchRequirements, ["directory"], [path]);
    const canonical = tree && !tree.fallback ? path : await canonicalPath(this.context.fs, path, this.context.signal);
    if (ancestors.has(canonical)) { await this.report(new SearchError(`File system loop found: ${label} points to an ancestor ${ancestors.get(canonical)}`)); return true; }
    ancestors.set(canonical, label || ".");
    try {
    let localRules: IgnoreRule[] | undefined;
    let localRepository = repository;
    const maxEntries = this.limits.maxFiles - this.limits.files;
    let entries: (DirectoryEntry & { observed?: FuseTreeNode })[];
      try {
        let observed = tree?.fallback ? undefined : tree;
        if (!tree && !this.args.follow && canonical === path && this.context.fs.scanTree) {
          const retained = await resolveFusePath(this.context.fs, new BytePath(pathBytes(path)), { signal: this.context.signal });
          try {
            observed = await readFuseTree(this.context.fs, retained.ino, new BytePath(pathBytes(path)), this.args.maxDepth - depth, {
              signal: this.context.signal,
              stat: Number.isFinite(this.args.maxFileSize) || this.args.sort !== "none" && this.args.sort !== "path",
              maxDirectoryEntries: maxEntries,
            });
          } finally { await retained.forget(); }
        }
        entries = observed ? observed.children.map(node => ({ type: node.type,
          name: pathText(node.name), observed: node,
        })) : (await readFuseDirectory(this.context.fs, new BytePath(pathBytes(path)), { signal: this.context.signal,
          ...(Number.isFinite(maxEntries) ? { maxEntries } : {}) })).map(entry => ({ ...entry, name: pathText(entry.name) }));
      } catch (error) {
        this.context.signal.throwIfAborted();
        if (Number.isFinite(maxEntries) && error instanceof FsError && error.code === "EFBIG" && error.syscall === "readdir") {
          if (!localRules) await this.load(path, rules, repository);
          throw new SearchError("filesystem entry limit exceeded");
        }
        throw error;
      }
      this.context.signal.throwIfAborted();
      if (entries.length > maxEntries) {
        if (!localRules) await this.load(path, rules, repository, entries);
        throw new SearchError("filesystem entry limit exceeded");
      }
      entries.sort((left, right) => compareEntryNames(left.name, right.name));
      if (this.args.sort !== "none" && this.args.sort !== "path") {
        const field = this.args.sort === "modified" ? "mtimeNs" : this.args.sort === "accessed" ? "atimeNs" : "birthtimeNs";
        const times = new Map<DirectoryEntry, bigint>();
        for (const entry of entries) {
          await this.limits.tick();
          const child = resolvePath(path, entry.name);
          await assertPathRequirements(this.context, searchRequirements, ["metadata"], [child]);
          const stat = entry.observed?.attr ?? await statFusePath(this.context.fs, new BytePath(pathBytes(child)), { signal: this.context.signal, followFinal: entry.type !== "symlink" || this.args.follow });
          const time = stat[field];
          if (time === undefined) throw new SearchError(`${this.args.sort} time is unavailable: ${child}`);
          times.set(entry, time);
        }
        entries.sort((left, right) => times.get(left)! < times.get(right)! ? -1 : times.get(left)! > times.get(right)! ? 1 : 0);
      }
      if (this.args.sort !== "none" && this.args.sortReverse) entries.reverse();
    if (!localRules) {
      const loaded = await this.load(path, rules, repository, entries);
      localRules = loaded.rules;
      localRepository = loaded.repository;
    }
    let effectiveRules = localRules;
    if (this.args.ignore && this.args.ignoreGlobal && (!this.args.requireGit || (localRepository && this.args.ignoreVcs))) {
      const global = await this.loadGlobalRules();
      if (global.length) effectiveRules = [...global, ...localRules];
    }
    // Keep the full rules for descendants and non-ASCII names: those still
    // need the regex engine's scalar and case-folding validation.
    const asciiDirectory = isAsciiPath(path);
    let previousBase: string | undefined;
    let relativeDirectory = "";
    let within = false;
    const asciiRules = asciiDirectory ? effectiveRules.filter(rule => {
      if (rule.base !== previousBase) {
        previousBase = rule.base;
        within = isPathWithin(rule.base, path);
        relativeDirectory = within ? relativePath(rule.base, path) : "";
      }
      return !within || rule.glob.mayMatchDescendant(relativeDirectory);
    }) : effectiveRules;
    for (const entry of entries) {
      const entryName = entry.name;
      const entryType = entry.type;
      const tickPending = this.limits.tick();
      if (tickPending) await tickPending;
      if (++this.limits.files > this.limits.maxFilesSmi && this.limits.files > this.limits.maxFiles) throw new SearchError("filesystem entry limit exceeded");
      const child = `${path.endsWith("/") ? path.slice(0, -1) : path}/${entryName}`;
      const display = label ? `${label.endsWith("/") ? label.slice(0, -1) : label}/${entryName}` : entryName;
      try {
        if (entryType === "symlink" && !this.args.follow) continue;
        if (entryType === "symlink") await assertPathRequirements(this.context, searchRequirements, ["metadata"], [child]);
        const type = entryType === "symlink" ? (await statFusePath(this.context.fs, new BytePath(pathBytes(child)), { signal: this.context.signal })).type : entryType;
        if (entryType === "symlink" && type === "directory") {
          await assertPathRequirements(this.context, searchRequirements, ["canonical"], [child]);
          const destination = await canonicalPath(this.context.fs, child, this.context.signal);
          if (ancestors.has(destination)) {
            await this.report(new SearchError(`File system loop found: ${display} points to an ancestor ${ancestors.get(destination)}`));
            continue;
          }
        }
        const isDir = type === "directory";
        const candidateRules = asciiRules !== effectiveRules && isAsciiPath(entryName) ? asciiRules : effectiveRules;
        const accepted = (this.globs.length === 0 && candidateRules.length === 0 && (isDir || this.typeGlobs.length === 0))
          ? (this.args.hidden || !entryName.startsWith("."))
          : await this.accepted(child, entryName, isDir, candidateRules);
        if (!accepted) continue;
        if (isDir) {
          if (!await this.walkDirectory(child, display, depth + 1, ancestors, localRules, localRepository, onTarget, entry.observed)) return false;
        } else if (type === "file") {
          if (Number.isFinite(this.args.maxFileSize)) {
            await assertPathRequirements(this.context, searchRequirements, ["metadata"], [child]);
            if ((entry.observed?.attr ?? await statFusePath(this.context.fs, new BytePath(pathBytes(child)), { signal: this.context.signal })).size > this.args.maxFileSize) continue;
          }
          const res = onTarget({ path: child, label: display, explicit: false, recursive: true });
          if (res instanceof Promise ? !(await res) : !res) return false;
        }
      } catch (error) { this.context.signal.throwIfAborted(); if (error instanceof SearchError || error instanceof RegexExecutionError) throw error; await this.report(error); }
    }
    return true;
    } finally {
      ancestors.delete(canonical);
    }
  }

  async walkTargets(paths: readonly string[], implicit: boolean, onTarget: (target: FileTarget) => boolean | Promise<boolean>): Promise<void> {
    for (const operand of paths) {
      const path = operand === "-" ? "-" : pathFor(this.context, operand);
      if (operand !== "-") await assertPathRequirements(this.context, searchRequirements, ["metadata"], [operand]);
      const tickPending = this.limits.tick();
      if (tickPending) await tickPending;
      if (++this.limits.files > this.limits.maxFilesSmi && this.limits.files > this.limits.maxFiles) throw new SearchError("filesystem entry limit exceeded");
      if (operand === "-") {
        if (!await onTarget({ path: "-", label: "<stdin>", explicit: true, recursive: false })) return;
        continue;
      }
      try {
        const stat = await statFusePath(this.context.fs, new BytePath(pathBytes(path)), { signal: this.context.signal });
        if (stat.type !== "directory") {
          if (!await onTarget({ path, label: operand, explicit: true, recursive: false })) return;
          continue;
        }
        let inherited: { rules: IgnoreRule[]; repository: boolean } = { rules: this.explicitRules, repository: false };
        let parent = dirname(resolvePath("/", path));
        if (this.args.ignoreParent) {
          if (parent === "/") {
            inherited = await this.load("/", inherited.rules, inherited.repository);
          } else {
            const parents: string[] = [];
            while (true) { parents.unshift(parent); if (parent === "/") break; parent = dirname(parent); }
            for (const directory of parents) inherited = await this.load(directory, inherited.rules, inherited.repository);
          }
        } else if (this.args.ignore && this.args.ignoreVcs && this.args.requireGit) {
          while (true) {
            inherited.repository ||= await this.exists(`${parent}/.git`);
            if (parent === "/") break;
            parent = dirname(parent);
          }
        }
        if (!await this.walkDirectory(path, implicit ? "" : operand, 0, new Map(), inherited.rules, inherited.repository, onTarget)) return;
      } catch (error) { this.context.signal.throwIfAborted(); if (error instanceof SearchError || error instanceof RegexExecutionError) throw error; await this.report(error); }
    }
  }

  async indexedTargets(): Promise<{ targets: FileTarget[]; complete: boolean }> {
    const args = this.args;
    const text = args.patterns[0];
    if (!text || text.includes("\n") || text.includes("\0") || args.patterns.length !== 1 || args.patternFiles.length ||
        !args.fixed && [...text].some(character => ".^$[](){}*+?|\\".includes(character)) ||
        args.paths.length !== 1 || args.paths[0] === "-" || args.ignore || args.ignorePaths.length || args.follow ||
        args.invert || args.mode === "without" || args.mode === "files" || args.passthru || args.includeZero ||
        args.pre || args.searchZip || args.encoding !== "auto" && args.encoding !== "none" ||
        args.perl || args.multiline || args.nullData || args.globs.length || args.types.length ||
        args.sort !== "none" || args.sortReverse || args.maxDepth !== Infinity || args.maxFileSize !== Infinity) {
      throw new SearchError("--indexed requires --no-ignore, one nonempty literal and one directory; inversion, file filters, symlink following and input transformations are unsupported");
    }
    const fs: FuseFileSystem = this.context.fs;
    if (!fs.searchCandidates) throw new SearchError("--indexed is not supported by this filesystem");
    const operand = args.paths[0]!;
    const path = pathFor(this.context, operand);
    await assertPathRequirements(this.context, searchRequirements, ["metadata"], [operand]);
    const root = await resolveFusePath(fs, new BytePath(pathBytes(path)), { signal: this.context.signal, maxSymlinks: 0 });
    try {
      if (root.attr.type !== "directory") throw new SearchError("--indexed requires one directory");
      const limit = Math.min(100, this.limits.maxFiles);
      const caseSensitive = args.case === "sensitive" || args.case === "smart" && /\p{Uppercase}/u.test(text);
      const result = await fs.searchCandidates(root.ino, { text, caseSensitive, limit }, { signal: this.context.signal });
      if (!result || typeof result.complete !== "boolean" || !Array.isArray(result.paths) || result.paths.length > limit) throw new SearchError("invalid indexed candidate response");
      const names = new Set<string>();
      const targets: FileTarget[] = [];
      for (const bytes of result.paths) {
        if (!(bytes instanceof Uint8Array)) throw new SearchError("invalid indexed candidate path");
        const name = pathText(bytes);
        if (name.includes("\0") || name.split("/").some(part => !part || part === "." || part === "..") || names.has(name)) throw new SearchError("invalid indexed candidate path");
        names.add(name);
      }
      let complete = result.complete;
      for (const name of names) {
        if (!args.hidden && name.split("/").some(part => part.startsWith("."))) continue;
        try {
          const entry = await resolveFusePath(fs, new BytePath(pathBytes(name)), { root: root.ino, signal: this.context.signal, maxSymlinks: 0 });
          try {
            if (entry.attr.type !== "file") throw new SearchError("indexed candidate is not a regular file");
            targets.push({ path: `${path.endsWith("/") ? path.slice(0, -1) : path}/${name}`,
              label: `${operand.endsWith("/") ? operand.slice(0, -1) : operand}/${name}`, explicit: false, recursive: true });
          } finally { await entry.forget(); }
        } catch (error) {
          this.context.signal.throwIfAborted();
          if (!isFsError(error, "ENOENT")) throw error;
          complete = false;
          await this.report(error);
        }
      }
      return { targets, complete };
    } finally { await root.forget(); }
  }
}
