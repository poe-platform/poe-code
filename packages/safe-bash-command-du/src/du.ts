import { readFuseFile, readFuseFileStream, statFuseChildren, statFusePath, scopeFuseFileSystem, BytePath, type FuseDirectoryEntry, type FuseStat } from "@poe-code/safe-fs/core";
import { FsError, collectBytes, readBytes, createOutputOperation, type CommandContext, type CommandDefinition, type OutputOperation } from "safe-bash-contracts";
import { compareBytes, concatBytes, latin1Text, utf8ByteLength } from "safe-bash-byte-engine";
import { pathOf } from "safe-bash-io-engine/internal";
import { PublicDiagnostic } from "safe-bash-contracts/diagnostics";
import { TimeZone } from "safe-bash-calendar-engine/time-env/calendar";
import { formatDate } from "safe-bash-calendar-engine/time-env/format";
import { parse, type Arguments } from "./arguments.js";
import { Budget, DuLimitError } from "./budget.js";
import { formatSize, numericFormat } from "./format.js";
import { settings, type DuCommandsOptions } from "./options.js";
import { excluded } from "./exclude.js";
import { iterateFuseDirectory, readFuseTree, resolveFusePath, type FuseTreeNode } from "@poe-code/safe-fs/runtime-core";

interface Amount { readonly bytes: bigint; readonly complete: boolean; readonly directory?: boolean; readonly time?: bigint | undefined }

class Walker {
  private readonly seen = new Map<object, Map<bigint, Set<bigint>>>();
  private readonly ancestors: FuseStat[] = [];
  private readonly exclusions: string[];
  private readonly numeric: Intl.NumberFormat | undefined;
  private readonly timeZone: TimeZone | undefined;
  private root: FuseStat | undefined;
  failed = false;

  constructor(private readonly budget: Budget, private readonly args: Arguments) {
    this.exclusions = [...args.exclusions];
    this.numeric = numericFormat(budget.context.env, args.format.grouping);
    if (args.time) {
      const zone = budget.context.env.TZ ?? "UTC";
      budget.check(zone.length, budget.limits.maxArgumentBytes, "timezone bytes");
      budget.step(zone.length + 1);
      this.timeZone = new TimeZone(zone);
    }
  }

  private duplicate(stat: FuseStat): boolean {
    if (this.args.countLinks) return false;
    const { identityDomain: scope, dev, ino } = stat;
    if (scope === undefined) return false;
    if (dev === undefined || ino === undefined || dev < 0n || ino < 0n) return false;
    let devices = this.seen.get(scope);
    if (!devices) { devices = new Map(); this.seen.set(scope, devices); }
    let inodes = devices.get(dev);
    if (!inodes) { inodes = new Set(); devices.set(dev, inodes); }
    if (inodes.has(ino)) return true;
    inodes.add(ino);
    return false;
  }

  private async failure(error: unknown, display?: string | Uint8Array): Promise<void> {
    this.budget.active(this.budget.caller.signal);
    if (this.budget.context.signal.aborted || error instanceof DuLimitError) throw error;
    this.failed = true;
    await this.budget.diagnostic(error, display);
  }

  private async add(left: Amount, right: Amount): Promise<Amount> {
    this.budget.step();
    return { bytes: left.bytes + right.bytes, complete: left.complete && right.complete,
      time: left.time === undefined ? right.time : right.time === undefined || left.time > right.time ? left.time : right.time };
  }

  private async report(amount: Amount, display: Uint8Array): Promise<void> {
    if (!amount.complete) return;
    if (this.args.threshold >= 0 ? amount.bytes < this.args.threshold : amount.bytes > -this.args.threshold) return;
    this.budget.step(display.length + 1);
    const timestamp = this.timeZone ? formatDate(this.args.timeFormat, amount.time ?? 0n, this.timeZone,
      { ...this.budget.limits, maxEnvironmentEntries: Infinity, maxFormatWidth: this.budget.limits.maxOutputBytes }).slice(0, -1) + "\t" : "";
    const prefix = new TextEncoder().encode(`${this.args.inodes && !this.args.format.human ? amount.bytes : formatSize(amount.bytes, this.args.format, this.numeric)}\t${timestamp}`);
    this.budget.check(prefix.length + display.length + 1, this.budget.limits.maxOutputBytes, "output");
    await this.budget.emit(this.budget.context.stdout, concatBytes([prefix, display, Uint8Array.of(this.args.nullOutput ? 0 : 10)]));
  }

  private async children(path: Uint8Array, display: Uint8Array, observed?: readonly FuseTreeNode[]): Promise<(FuseDirectoryEntry | FuseTreeNode)[] | undefined> {
    const { context, limits } = this.budget;
    const entries: (FuseDirectoryEntry | FuseTreeNode)[] = [];
    const maxEntries = Math.min(limits.maxDirectoryEntries, this.budget.remainingEntries);
    const names = new Set<string>();
    try {
      await this.budget.fs(async () => {
        const source = observed ?? iterateFuseDirectory(context.fs, new BytePath(path), { signal: context.signal,
          maxBytes: this.budget.remainingMetadataBytes,
          ...(Number.isFinite(maxEntries) ? { maxEntries } : {}) });
        for await (const entry of source) {
          this.budget.check(entries.length + 1, limits.maxDirectoryEntries, "directory entry");
          this.budget.check(entries.length + 1, this.budget.remainingEntries, "entry");
          this.budget.step();
          if (!entry || !(entry.name instanceof Uint8Array)) throw new PublicDiagnostic("invalid directory entry");
          this.budget.text(entry.name);
          const name = latin1Text(entry.name);
          if (!name || name === "." || name === ".." || name.includes("/") || name.includes("\0") || names.has(name)) {
            throw new PublicDiagnostic("invalid or duplicate directory entry name");
          }
          names.add(name);
          entries.push(entry);
        }
      });
    } catch (error) {
      if (error instanceof FsError && error.code === "EFBIG" && !(error instanceof DuLimitError)) {
        await this.failure(new DuLimitError(entries.length < maxEntries ? "metadata"
          : maxEntries === limits.maxDirectoryEntries ? "directory entry" : "entry"), display);
      }
      await this.failure(error, display); return undefined;
    }
    return entries.sort((left, right) => {
      this.budget.step(1 + Math.min(left.name.length, right.name.length));
      return compareBytes(left.name, right.name);
    });
  }

  async walk(path: Uint8Array, display: Uint8Array, depth: number, known?: FuseStat, tree?: FuseTreeNode): Promise<Amount> {
    const { context, limits } = this.budget;
    this.budget.check(depth, limits.maxDepth, "depth");
    this.budget.entry();
    this.budget.text(path);
    this.budget.text(display);
    if (display.length === 0) {
      await this.failure(new PublicDiagnostic("invalid zero-length file name"));
      return { bytes: 0n, complete: false };
    }
    for (const pattern of this.exclusions) {
      if (excluded(pattern, display, this.budget)) return { bytes: 0n, complete: true };
    }
    let stat: FuseStat;
    try {
      stat = known ?? await this.budget.fs(() => statFusePath(context.fs, new BytePath(path), { signal: context.signal, followFinal: false }));
      const following = stat.type === "symlink" && (this.args.dereference === "all" || this.args.dereference === "args" && depth === 0);
      if (following) {
        stat = await this.budget.fs(() => statFusePath(context.fs, new BytePath(path), { signal: context.signal }));
      }
      if (!stat || !["file", "directory", "symlink", "character", "fifo", "socket"].includes(stat.type)) throw new PublicDiagnostic("invalid entry type");
      if (depth === 0) this.root = stat;
      if (this.args.oneFileSystem && stat.type === "directory") {
        const root = this.root!;
        const validScope = (scope: FuseStat["identityDomain"]) => typeof scope === "object" && scope !== null;
        if (stat.dev === undefined || root.dev === undefined || stat.dev < 0n || root.dev < 0n || !validScope(stat.identityDomain) || !validScope(root.identityDomain)) throw new PublicDiagnostic("device identity unknown; cannot restrict traversal to one filesystem");
        if (depth > 0 && (stat.identityDomain !== root.identityDomain || stat.dev !== root.dev)) return { bytes: 0n, complete: true };
      }
      if (following && stat.type === "directory" && this.ancestors.some(parent => {
        this.budget.step();
        return (typeof stat.identityDomain === "object" && stat.identityDomain !== null) && stat.identityDomain === parent.identityDomain && stat.dev !== undefined && stat.dev >= 0n && stat.dev === parent.dev && stat.ino !== undefined && stat.ino >= 0n && stat.ino === parent.ino;
      })) throw new PublicDiagnostic("directory cycle detected");
    } catch (error) { await this.failure(error, display); return { bytes: 0n, complete: false }; }
    const size = stat.type === "character" || stat.type === "fifo" || stat.type === "socket" ? 0n : stat.size;
    const bytes = this.args.inodes ? 1n : this.args.apparent ? size : stat.allocatedBytes;
    let amount: Amount;
    if (bytes === undefined || typeof bytes !== "bigint" || bytes < 0n) {
      await this.failure(new PublicDiagnostic(`${this.args.apparent ? "apparent size" : "allocated bytes"} ${bytes === undefined ? "unknown" : "invalid"}; total suppressed`), display);
      amount = { bytes: 0n, complete: false };
    } else amount = { bytes, complete: true };
    if (this.duplicate(stat)) return { bytes: 0n, complete: amount.complete };
    if (this.args.time) {
      const time = stat[this.args.time];
      if (time === undefined) {
        await this.failure(new PublicDiagnostic("timestamp unavailable; total suppressed"), display);
        amount = { ...amount, complete: false };
      } else amount = { ...amount, time };
    }
    let own = amount;
    if (stat.type === "directory") {
      this.ancestors.push(stat);
      let scanned = tree;
      let entries: (FuseDirectoryEntry | FuseTreeNode)[] | undefined;
      try {
        if (!scanned && this.args.dereference === "none" && context.fs.scanTree
          && limits.maxPathBytes === Infinity && limits.maxMetadataBytes === Infinity) {
          const retained = await this.budget.fs(() => resolveFusePath(context.fs, new BytePath(path), { signal: context.signal, followFinal: false }));
          try {
            scanned = await this.budget.fs(() => readFuseTree(context.fs, retained.ino, new BytePath(path), Infinity,
              { signal: context.signal, stat: true, maxDirectoryEntries: limits.maxDirectoryEntries }));
          } finally { await retained.forget(); }
        }
        entries = await this.children(path, display, scanned?.children);
      } catch (error) {
        await this.failure(error, display);
      }
      if (entries === undefined) {
        amount = { ...amount, complete: false };
        own = { ...own, complete: false };
      }
      else {
        // The batch helper accepts UTF-8 names; raw names and failed batches use
        // per-path metadata, preserving their bytes and individual errors.
        const stats = scanned ? [] : await this.budget.fs(() => statFuseChildren(context.fs, new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(path),
          entries.map(entry => new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(entry.name)), { signal: context.signal }))
          .catch(() => { this.budget.active(); return []; });
        for (const [index, entry] of entries.entries()) {
          this.budget.step();
          const suffix = display.at(-1) === 47 ? new Uint8Array() : Uint8Array.of(47);
          this.budget.check(path.length + entry.name.length + 1, limits.maxPathBytes, "path/name");
          this.budget.check(display.length + suffix.length + entry.name.length, limits.maxPathBytes, "path/name");
          const childPath = concatBytes([path, path.at(-1) === 47 ? new Uint8Array() : Uint8Array.of(47), entry.name]);
          const observation = scanned?.children[index];
          const child = await this.walk(childPath, concatBytes([display, suffix, entry.name]), depth + 1,
            observation?.fallback ? undefined : observation?.attr ?? stats[index], observation?.fallback ? undefined : observation);
          amount = await this.add(amount, child);
          if (this.args.separate && !child.directory) own = await this.add(own, child);
        }
      }
      this.ancestors.pop();
    }
    if (depth === 0 || (depth <= this.args.depth && (stat.type === "directory" || this.args.all))) await this.report(this.args.separate ? own : amount, display);
    return { ...amount, directory: stat.type === "directory" };
  }

  async run(): Promise<void> {
    let total: Amount = { bytes: 0n, complete: true };
    const { context } = this.budget;
    for (const file of this.args.excludeFiles) {
      const { limits } = this.budget;
      let source = context.stdin;
      if (file !== "-") {
        const path = pathOf(context, file);
        this.budget.text(path);
        source = readFuseFileStream(context.fs, path, { signal: context.signal,
          chunkSize: Math.max(1, Math.min(16384, limits.maxArgumentBytes + 1,
            limits.maxPathBytes + 1, this.budget.remainingMetadataBytes + 1, this.budget.remainingSteps + 1)) });
      }
      const decoder = new TextDecoder();
      let pattern = "", patternBytes = 0, fileBytes = 0;
      const retain = (text: string): void => {
        let start = 0;
        while (start < text.length) {
          const newline = text.indexOf("\n", start);
          const end = newline < 0 ? text.length : newline;
          const fragment = text.slice(start, end);
          patternBytes += utf8ByteLength(fragment);
          this.budget.check(patternBytes, limits.maxPathBytes, "path/name");
          this.budget.text(fragment);
          pattern += fragment;
          if (newline < 0) break;
          this.exclusions.push(pattern);
          pattern = "";
          patternBytes = 0;
          start = newline + 1;
        }
      };
      const reader = readBytes(source, context.signal);
      try {
        for (;;) {
          const item = await this.budget.fs(() => reader.next());
          if (item.done) break;
          fileBytes += item.value.length;
          this.budget.check(fileBytes, limits.maxArgumentBytes, "exclusion file bytes");
          for (let offset = 0; offset < item.value.length;) {
            // Bound even caller-supplied stdin chunks before decoding. One extra
            // byte permits delimiters and EOF at an exactly exhausted budget.
            const size = Math.max(1, Math.min(item.value.length - offset, 16384,
              this.budget.remainingMetadataBytes + 1, limits.maxPathBytes - patternBytes + 1,
              this.budget.remainingSteps));
            this.budget.step(size);
            retain(decoder.decode(item.value.subarray(offset, offset + size), { stream: true }));
            offset += size;
          }
        }
        retain(decoder.decode());
        if (pattern !== "") this.exclusions.push(pattern);
      } finally { await reader.return(undefined); }
    }
    this.budget.text(context.cwd);
    let operands = this.args.operands;
    if (this.args.files0From !== undefined) {
      const source = this.args.files0From;
      const maxBytes = this.budget.limits.maxArgumentBytes;
      let bytes: Uint8Array;
      if (source === "-") bytes = await this.budget.wait(() => collectBytes(context.stdin, { signal: context.signal, maxBytes }));
      else {
        const path = pathOf(context, source);
        this.budget.text(path);
        bytes = await this.budget.fs(() => readFuseFile(context.fs, path, { signal: context.signal, ...(Number.isFinite(maxBytes) ? { maxBytes } : {}) }));
      }
      this.budget.check(bytes.length, maxBytes, "operand file bytes");
      this.budget.step(bytes.length + 1);
      const names = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes).split("\0");
      if (names.at(-1) === "") names.pop();
      this.budget.check(names.length, this.budget.limits.maxArguments, "operand count");
      const valid: string[] = [];
      for (const name of names) {
        this.budget.text(name);
        if (!name || source === "-" && name === "-") {
          await this.failure(new PublicDiagnostic(!name ? "invalid zero-length file name" : "'-' cannot name a file when reading names from standard input"));
          total = { ...total, complete: false };
        } else valid.push(name);
      }
      operands = valid;
    }
    const paths = operands.map(operand => {
      const path = pathOf(context, operand === "" ? "." : operand);
      this.budget.text(path);
      return path;
    });
    for (let index = 0; index < paths.length; index++) {
      const amount = await this.walk(new TextEncoder().encode(paths[index]!), new TextEncoder().encode(operands[index]!), 0);
      if (this.args.total) total = await this.add(total, amount);
    }
    if (this.args.total) await this.report(total, new TextEncoder().encode("total"));
  }
}

export function createDuCommand(options: DuCommandsOptions = {}): CommandDefinition {
  const limits = settings(options);
  return { name: "du", description: "Bounded provider allocation or explicit apparent-size usage", async execute(context) {
    let operation: OutputOperation | undefined;
    const fs = scopeFuseFileSystem(context.fs, () => budget.active(), context.signal);
    const work: CommandContext = Object.create(context, Object.getOwnPropertyDescriptors({ fs, get signal() { return operation?.signal ?? context.signal; }, get stdout() { return operation?.output ?? context.stdout; } }));
    const budget = new Budget(work, limits, context);
    let closing: Promise<void> | undefined;
    const close = (): Promise<void> => closing ??= budget.close().then(() => fs.destroy())
      .finally(() => operation?.close())
      .catch(error => { throw budget.exhaustion ? budget.exhaustion.reason : error; });
    context.registerCleanup?.(close);
    try {
      const args = parse(budget);
      if (context.stdout.ownedOutput) operation = createOutputOperation(context, context.stdout);
      if ("information" in args) { await budget.emit(work.stdout, args.information); return { exitCode: 0 }; }
      const walker = new Walker(budget, args);
      await walker.run();
      return { exitCode: walker.failed ? 1 : 0 };
    } catch (error) {
      budget.active(context.signal);
      if (operation?.signal.aborted && error === operation.signal.reason) throw error;
      try { await budget.diagnostic(error); }
      catch (diagnosticError) {
        budget.active(context.signal);
        if (!(diagnosticError instanceof DuLimitError)) throw diagnosticError;
      }
      return { exitCode: 1 };
    } finally {
      await close();
      if (!budget.exhaustion) context.signal.throwIfAborted();
    }
  } };
}
