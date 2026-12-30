import { parseEd, applyEd } from "./patch-ed.js";
import { TimeZone } from "safe-bash-calendar-engine/time-env/calendar";
import { IndexedDocument, closeDocumentResources } from "safe-bash-diff-engine/document";
import { PagedStorage } from "@poe-code/safe-fs/storage";
import { TargetDocuments, equalTargetLines, targetBytes } from "./stored-target.js";
import { applyStoredHunks } from "./stored-hunks.js";
import { StoredPatchInput, unwrapStoredPatch } from "./stored-input.js";
import { parsePatchWith,type ParseProgress,type PatchFormat } from "./patch-formats.js";
import { authorizeOutputs,authorizePaths,backupName,candidateStat,ensureParents,pruneDirectories,pruneParents,regular,rejectName,selectTarget,type AuthorizedPatch,type BackupOptions,type PathOptions } from "./patch-gnu-paths.js";
import { rejectBytes } from "./patch-gnu-reject.js";
import { safeTarget } from "./patch-path.js";
import { PatchPublication } from "./patch-publication.js";
import { parseUnifiedReader } from "./unified.js";
import { OutcomeStore } from "./stored-outcomes.js";
import { patchHunk, patchHunks, PatchBodyStore, reverseStoredPatch as reversePatch, type PatchLines, type ReplayPatch as FilePatch } from "./stored-patch.js";
import { dirname,pathOf,pipeBytes,resolvePath,writeBytes,type CommandContext } from "safe-bash-contracts";
import { publicDiagnosticMessage } from "safe-bash-contracts/diagnostics";
import { Budget,ToolError,definition,inspect,integer,type DiffPatchOptions } from "safe-bash-diff-engine/shared";

interface PatchFlags extends BackupOptions { binary?: boolean; strip?: number; input: string; reverse: boolean; dryRun: boolean; atomic: boolean; quiet: boolean; force: boolean; batch?: boolean; backup: boolean; alwaysBackup?: boolean; forward?: boolean; output?: string; directory?: string; reject?: string; fuzz: number; ignoreWhitespace: boolean; removeEmpty: boolean; format?: PatchFormat; target?: string; posix?: boolean; verbose?: boolean; ifdef?: string; merge?: "merge" | "diff3"; setTime?: "local" | "utc"; rejectFormat?: "unified" | "context"; readOnly?: "ignore" | "warn" | "fail"; quotingStyle?: string }

const longOptions = [
  "--help", "--version", "--dry-run", "--atomic", "--quiet", "--silent", "--force", "--batch",
  "--binary", "--posix", "--verbose", "--set-time", "--set-utc", "--merge", "--backup", "--forward",
  "--no-backup-if-mismatch", "--backup-if-mismatch", "--reverse", "--remove-empty-files",
  "--ignore-whitespace", "--ignore-white-space", "--unified", "--context", "--normal", "--ed",
  "--strip", "--input", "--fuzz", "--reject-file", "--output", "--directory", "--get", "--suffix",
  "--prefix", "--basename-prefix", "--version-control", "--ifdef", "--quoting-style", "--reject-format", "--read-only",
];

function flags(args: readonly string[], env: CommandContext["env"]): PatchFlags | string {
  const result: PatchFlags = { input: "-", reverse: false, dryRun: false, atomic: false, quiet: false, force: false, backup: true, fuzz: 2, ignoreWhitespace: false, removeEmpty: false };
  const quotingStyles = ["literal", "shell", "shell-always", "shell-escape", "shell-escape-always", "c", "escape", "locale", "clocale"];
  const operands: string[] = [];
  const select = (format: PatchFormat) => {
    result.format = format;
  };
  const versionControl = (parameter: string) => {
    if (["simple", "never"].includes(parameter)) result.versionControl = "simple";
    else if (["numbered", "t"].includes(parameter)) result.versionControl = "numbered";
    else if (["existing", "nil"].includes(parameter)) result.versionControl = "existing";
    else throw new ToolError(`invalid version control: ${parameter}`);
  };
  let literal = false;
  let backupSelected = false;
  for (let index = 0; index < args.length; index++) {
    let arg = args[index]!;
    if (!literal && arg.startsWith("--") && arg !== "--") {
      const equal = arg.indexOf("=");
      const name = equal < 0 ? arg : arg.slice(0, equal);
      if (!longOptions.includes(name)) {
        const matches = longOptions.filter(option => option.startsWith(name));
        if (matches.length !== 1) throw new ToolError(`${matches.length ? "ambiguous" : "unsupported"} option: ${name}`);
        arg = matches[0]! + (equal < 0 ? "" : arg.slice(equal));
      }
    }
    const value = (attached: string | undefined, name: string) => {
      const next = attached ?? args[++index];
      if (next === undefined) throw new ToolError(`${name} requires an argument`);
      return next;
    };
    if (literal || arg === "-" || !arg.startsWith("-")) operands.push(arg);
    else if (arg === "--") literal = true;
    else if (arg === "--help") return `Usage: patch [OPTION]... [ORIGFILE [PATCHFILE]]\nApply a patch to virtual files.\n\nSupported long options (unique abbreviations are accepted):\n${longOptions.map(option => `  ${option}`).join("\n")}\n\n-v, --version  display implementation information and exit\n--help         display this help and exit\n\nThis is the safe-bash virtual implementation; filesystem operations require backend capabilities.\n\nSandbox limits:\n  --get=0, -g0  disable version-control acquisition (the only supported value).\n  RCS, SCCS, Perforce, and ClearCase acquisition is unsupported.\n  --follow-symlinks, symlink paths, and hard-linked targets are unsupported.\n`;
    else if (arg === "--version") return "patch (safe-bash virtual implementation)\n";
    else if (arg === "--dry-run") result.dryRun = true;
    else if (arg === "--atomic") result.atomic = true;
    else if (arg === "--quiet" || arg === "--silent") { result.quiet = true; result.verbose = false; }
    else if (arg === "--force") result.force = true;
    else if (arg === "--batch") result.batch = true;
    else if (arg === "--binary") result.binary = true;
    else if (arg === "--posix") result.posix = true;
    else if (arg === "--verbose") { result.verbose = true; result.quiet = false; }
    else if (arg === "--set-time") result.setTime ??= "local";
    else if (arg === "--set-utc") result.setTime = "utc";
    else if (arg === "--merge" || arg.startsWith("--merge=")) {
      const style = arg.includes("=") ? arg.slice(arg.indexOf("=") + 1) : "merge";
      if (style !== "merge" && style !== "diff3") throw new ToolError(`invalid merge style: ${style}`);
      result.merge = style;
    } else if (arg === "--backup") result.alwaysBackup = true;
    else if (arg === "--forward") result.forward = true;
    else if (arg === "--no-backup-if-mismatch") { result.backup = false; backupSelected = true; }
    else if (arg === "--backup-if-mismatch") { result.backup = true; backupSelected = true; }
    else if (arg === "--reverse") result.reverse = true;
    else if (arg === "--remove-empty-files") result.removeEmpty = true;
    else if (arg === "--ignore-whitespace" || arg === "--ignore-white-space") result.ignoreWhitespace = true;
    else if (arg === "--unified") select("unified");
    else if (arg === "--context") select("context");
    else if (arg === "--normal") select("normal");
    else if (arg === "--ed") select("ed");
    else if (["--strip", "--input", "--fuzz", "--reject-file", "--output", "--directory", "--get", "--suffix", "--prefix", "--basename-prefix", "--version-control", "--ifdef", "--quoting-style", "--reject-format", "--read-only"].includes(arg.split("=")[0]!)) {
      const [name] = arg.split("=");
      const parameter = value(arg.includes("=") ? arg.slice(arg.indexOf("=") + 1) : undefined, name!);
      if (name === "--ifdef") result.ifdef = parameter;
      else if (name === "--quoting-style") {
        if (!quotingStyles.includes(parameter)) throw new ToolError(`invalid quoting style: ${parameter}`);
        result.quotingStyle = parameter;
      } else if (name === "--reject-format") {
        if (parameter !== "unified" && parameter !== "context") throw new ToolError(`invalid reject format: ${parameter}`);
        result.rejectFormat = parameter;
      } else if (name === "--read-only") {
        if (!["ignore", "warn", "fail"].includes(parameter)) throw new ToolError(`invalid read-only behavior: ${parameter}`);
        result.readOnly = parameter as "ignore" | "warn" | "fail";
      } else if (name === "--strip") result.strip = integer(parameter, "strip count");
      else if (name === "--fuzz") result.fuzz = integer(parameter, "fuzz");
      else if (name === "--reject-file") result.reject = parameter;
      else if (name === "--output") result.output = parameter;
      else if (name === "--directory") result.directory = parameter;
      else if (name === "--suffix") result.suffix = parameter;
      else if (name === "--prefix") result.prefix = parameter;
      else if (name === "--basename-prefix") result.basenamePrefix = parameter;
      else if (name === "--version-control") versionControl(parameter);
      else if (name === "--get") { if (parameter !== "0") throw new ToolError("version-control acquisition is unsupported; use --get=0"); }
      else result.input = parameter;
    } else if (arg.startsWith("--")) throw new ToolError(`unsupported option: ${arg}`);
    else for (let offset = 1; offset < arg.length; offset++) {
      const flag = arg[offset]!;
      if (flag === "v") return "patch (safe-bash virtual implementation)\n";
      else if (flag === "R") result.reverse = true;
      else if (flag === "s") { result.quiet = true; result.verbose = false; }
      else if (flag === "f") result.force = true;
      else if (flag === "t") result.batch = true;
      else if (flag === "T") result.setTime ??= "local";
      else if (flag === "Z") result.setTime = "utc";
      else if (flag === "b") result.alwaysBackup = true;
      else if (flag === "N") result.forward = true;
      else if (flag === "E") result.removeEmpty = true;
      else if (flag === "l") result.ignoreWhitespace = true;
      else if (flag === "u") select("unified");
      else if (flag === "c") select("context");
      else if (flag === "n") select("normal");
      else if (flag === "e") select("ed");
      else if (["p", "i", "F", "r", "o", "d", "g", "z", "B", "Y", "V", "D"].includes(flag)) {
        const parameter = value(arg.slice(offset + 1) || undefined, `-${flag}`);
        if (flag === "D") result.ifdef = parameter;
        else if (flag === "p") result.strip = integer(parameter, "strip count");
        else if (flag === "F") result.fuzz = integer(parameter, "fuzz");
        else if (flag === "r") result.reject = parameter;
        else if (flag === "o") result.output = parameter;
        else if (flag === "d") result.directory = parameter;
        else if (flag === "z") result.suffix = parameter;
        else if (flag === "B") result.prefix = parameter;
        else if (flag === "Y") result.basenamePrefix = parameter;
        else if (flag === "V") versionControl(parameter);
        else if (flag === "g") { if (parameter !== "0") throw new ToolError("version-control acquisition is unsupported; use -g0"); }
        else result.input = parameter;
        break;
      } else throw new ToolError(`unsupported option: -${flag}`);
    }
  }
  if (operands.length > 2) throw new ToolError("expected at most a target file and a patch input file");
  if (operands.length) result.target = operands[0]!;
  if (operands.length === 2) result.input = operands[1]!;
  if (!result.input || result.input.includes("\0")) throw new ToolError("invalid patch input path");
  for (const path of [result.output, result.directory]) if (path !== undefined && (!path || path.includes("\0"))) throw new ToolError("invalid patch option path");
  if (result.ifdef !== undefined && (!result.ifdef || [...result.ifdef].some(c => !"abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_".includes(c)))) throw new ToolError("invalid ifdef symbol");
  if (result.merge) result.fuzz = 0;
  result.posix ||= env.POSIXLY_CORRECT !== undefined;
  if (result.suffix === undefined && result.prefix === undefined && result.basenamePrefix === undefined && env.SIMPLE_BACKUP_SUFFIX) result.suffix = env.SIMPLE_BACKUP_SUFFIX;
  const backupVersion = env.PATCH_VERSION_CONTROL ?? env.VERSION_CONTROL;
  if (result.versionControl === undefined && backupVersion) versionControl(backupVersion);
  if (result.quotingStyle === undefined && env.QUOTING_STYLE && quotingStyles.includes(env.QUOTING_STYLE)) result.quotingStyle = env.QUOTING_STYLE;
  if (result.posix && !backupSelected) result.backup = false;
  return result;
}

interface Prepared {
  readonly path: string;
  readonly original: IndexedDocument | undefined;
  readonly sourcePath?: string;
  readonly sourceOriginal?: IndexedDocument;
  readonly result: IndexedDocument;
  readonly remove: boolean;
  readonly backup?: IndexedDocument;
  readonly backupPath?: string;
  readonly backupMode?: number;
  readonly rejectPath?: string;
  readonly reject?: IndexedDocument;
  readonly skipWrite?: boolean;
  readonly mtimeNs?: bigint;
  readonly mode?: number;
  readonly parents: readonly string[];
}

async function applyContent(sourcePatch: FilePatch, current: IndexedDocument, exists: boolean, options: PatchFlags, budget: Budget, documents: TargetDocuments, outcomeStore: OutcomeStore) {
  if (sourcePatch.format === "ed") {
    if (!exists) return undefined;
    return { result: await applyEd(sourcePatch, current, documents), outcomes: outcomeStore.create(sourcePatch),
      reversed: false, autoReversed: false, reverseMismatch: false, deletion: false };
  }
  let reversed = options.reverse;
  let patch = reversed ? reversePatch(sourcePatch) : sourcePatch;
  const emptySide = async (side: "old" | "new", checkStart = true) => {
    for await (const [, hunk] of patchHunks(patch)) if (hunk[`${side}Count`] !== 0 || checkStart && hunk[`${side}Start`] !== 0) return false;
    return true;
  };
  const creation = async () => patch.oldPath === "/dev/null" || (await emptySide("old") && (patch.oldEpoch || !exists));
  let autoReversed = false;
  let reverseMismatch = false;
  const declaredCreation = patch.oldPath === "/dev/null" || (patch.oldEpoch && await emptySide("old"));
  const declaredDeletion = patch.newPath === "/dev/null" || (patch.newEpoch && await emptySide("new", false));
  const alreadyEmpty = !options.force && exists && current.size === 0
    && patch.format !== "normal" && patch.hunks.length > 0 && await emptySide("new");
  if (!options.force && ((declaredCreation && current.size !== 0) || (declaredDeletion && !exists) || alreadyEmpty)) {
    patch = reversePatch(patch);
    reversed = !reversed;
    autoReversed = true;
  }
  if ((!await creation() || patch.git && patch.oldPath !== "/dev/null") && !exists) return undefined;
  let outcomes = outcomeStore.create(patch);
  let result = await applyStoredHunks(current, patch, options.fuzz, budget, options.ignoreWhitespace, {
    partial: true, outcomes, ...(options.ifdef === undefined ? {} : { ifdef: options.ifdef }), ...(options.merge === undefined ? {} : { merge: options.merge }), rejectAll: await creation() && current.size !== 0,
  }, documents);
  const first = await outcomes.at(0);
  if (!options.merge && !options.force && !autoReversed && (first?.failed || first?.fuzz)) {
    const opposite = reversePatch(patch);
    const probe = outcomeStore.create(opposite);
    const reverseFuzz = first.failed ? options.fuzz : first.fuzz - 1;
    const probeResult = await applyStoredHunks(current, { ...opposite, hunks: [await patchHunk(opposite, 0)] }, reverseFuzz, budget, options.ignoreWhitespace, { partial: true, outcomes: probe }, documents);
    await documents.release(probeResult);
    if (!(await probe.at(0))?.failed) {
      patch = opposite;
      reversed = !reversed;
      autoReversed = true;
      reverseMismatch = true;
      outcomes = outcomeStore.create(patch);
      await documents.release(result);
      result = await applyStoredHunks(current, patch, options.fuzz, budget, options.ignoreWhitespace, {
        partial: true, outcomes, ...(options.ifdef === undefined ? {} : { ifdef: options.ifdef }), ...(options.merge === undefined ? {} : { merge: options.merge }), rejectAll: await creation() && current.size !== 0,
      }, documents);
    }
  }
  const deletion = patch.newPath === "/dev/null" || (patch.newEpoch && await emptySide("new"));
  if (autoReversed && (options.forward || !options.batch)) {
    await documents.release(result);
    return { result: current, outcomes: outcomeStore.create(patch), reversed, autoReversed, reverseMismatch, alreadyEmpty, deletion: false, skipped: true };
  }
  return { result, outcomes, reversed, autoReversed, reverseMismatch, alreadyEmpty, deletion };
}

async function unchanged(item: Prepared, budget: Budget, documents: TargetDocuments): Promise<void> {
  if (item.sourcePath !== undefined) {
    const source = await inspect(budget, item.sourcePath);
    regular(source, item.sourcePath);
    if ((source === undefined) !== (item.sourceOriginal === undefined) || (source && !await sameTarget(item.sourcePath, item.sourceOriginal!, documents))) throw new ToolError(`target changed during preflight: ${item.sourcePath}`, 1);
  }
  const stat = await inspect(budget, item.path);
  regular(stat, item.path);
  if ((stat === undefined) !== (item.original === undefined)
    || (item.original !== undefined && !await sameTarget(item.path, item.original, documents))) {
    throw new ToolError(`target changed during preflight: ${item.path}`, 1);
  }
  for (const path of [item.backupPath, item.rejectPath]) {
    if (path !== undefined) regular(await inspect(budget, path), path);
  }
  for (const parent of item.parents) await inspect(budget, parent);
}

async function publish(item: Prepared, budget: Budget, rejects: Set<string>, publication: PatchPublication, documents: TargetDocuments): Promise<void> {
  await unchanged(item, budget, documents);
  const write = async (path: string, text: IndexedDocument, append = false, createParents = true, mode?: number, mtimeNs?: bigint) => {
    if (createParents) await ensureParents(path, budget, publication);
    else if ((await inspect(budget, dirname(path)))?.type !== "directory") throw new ToolError(`reject parent does not exist: ${dirname(path)}`);
    const stat = await inspect(budget, path);
    regular(stat, path);
    const publicationMode = mode ?? (stat?.permissions === false || stat?.mode === undefined ? undefined : stat.mode & 0o7777);
    if (append && stat) text = await documents.concat(await documents.read(path), text);
    await publication.write(path, text.range(0, text.size), stat, publicationMode, mtimeNs);
  };
  if (item.backup !== undefined && item.backupPath !== undefined) await write(item.backupPath, item.backup, false, true, item.backupMode);
  if (item.remove) {
    if (item.original !== undefined) {
      const expected = await inspect(budget, item.path);
      regular(expected, item.path);
      if (!expected) throw new ToolError(`target changed during publication: ${item.path}`, 1);
      await publication.remove(item.path, expected);
    }
  } else if (!item.skipWrite) {
    await write(item.path, item.result, false, true, item.mode, item.mtimeNs);
  }
  if (item.rejectPath !== undefined && item.reject !== undefined) {
    await write(item.rejectPath, item.reject, rejects.has(item.rejectPath), false);
    rejects.add(item.rejectPath);
  }
}

async function run(context: CommandContext, budget: Budget): Promise<number> {
  const initialBudget = budget;
  const options = flags(context.args, context.env);
  if (typeof options === "string") {
    const bytes = new TextEncoder().encode(options);
    budget.outputLength(bytes.length);
    await writeBytes(context.stdout, bytes, context.signal);
    return 0;
  }
  const outputToStdout = options.output === "-";
  if (options.directory !== undefined) {
    const cwd = resolvePath(context.cwd, options.directory);
    if ((await inspect(budget, cwd))?.type !== "directory") throw new ToolError(`not a directory: ${options.directory}`);
    context = { ...context, cwd };
    budget = new Budget(context, Object.fromEntries(Object.entries(budget.limits).filter(([, value]) => Number.isFinite(value))));
    context = budget.context;
  }
  const publication = new PatchPublication(context);
  const documents = new TargetDocuments(budget);
  const bodies = new PatchBodyStore(documents);
  const outcomeStore = new OutcomeStore(documents);
  const messages = new PagedStorage(budget.context, undefined, documents.cache);
  try {
    if (!options.dryRun && !context.fs.publish) throw new ToolError("filesystem does not support conditional patch publication");
    const empty = await documents.load({ async *[Symbol.asyncIterator]() {} });
    const output = options.output === undefined ? undefined : safeTarget(options.output, 0, true);
    if (options.output !== undefined && output === undefined) throw new ToolError("/dev/null is not an output file");
    const outputPath = output === undefined || outputToStdout ? undefined : resolvePath(context.cwd, output);
    const explicit = options.target === undefined ? undefined : safeTarget(options.target, 0, true);
    if (options.target !== undefined && explicit === undefined) throw new ToolError("/dev/null is not an explicit target");
    if (options.input !== "-") {
      const stat = await inspect(budget, options.input);
      if (stat?.type !== "file") throw new ToolError("patch input must be a regular file");
    }
    const inputPath = pathOf(context, options.input);
    const input = options.input === "-" ? await documents.load(budget.stdinSource()) : await documents.read(inputPath);
    const progress: ParseProgress | undefined = options.atomic ? undefined : {};
    const physical = await unwrapStoredPatch(input, budget, options.binary);
    const sections = await parsePatchWith(physical, budget, options.format, explicit, {
      ed: (cursor, target) => parseEd(cursor, budget, target, () => bodies.begin(), () => bodies.beginHunks()),
      unified: cursor => parseUnifiedReader(cursor, budget, true, () => bodies.begin(), () => bodies.beginHunks()),
      converted: async chunks => {
        const converted = await documents.load({ async *[Symbol.asyncIterator]() {
          for await (const chunk of chunks) yield* targetBytes(chunk);
        } });
        try {
          budget.countLines(converted.length);
          return await parseUnifiedReader({ input: new StoredPatchInput(converted), index: 0 }, budget, false, () => bodies.begin(), () => bodies.beginHunks());
        } finally { await documents.release(converted); }
      },
    }, progress);
    await documents.release(input);
    const parsed = (options.format === "normal" || options.format === "ed") ? sections : sections.filter(patch => !patch.unlocated);
    if (sections.length && !parsed.length) throw new ToolError("no identifiable patch; normal input requires a target, Index header, or -n");
    const reject = options.reject === undefined || options.reject === "-" ? options.reject : safeTarget(options.reject, 0, true);
    if (options.reject !== undefined && reject === undefined) throw new ToolError("/dev/null is not a reject file; use -r -");
    const paths: PathOptions = { strip: options.strip, explicit, reject,
      posix: options.posix, input: options.input === "-" ? undefined : resolvePath(context.cwd, options.input) };
    const preview = new Map<string, IndexedDocument | undefined>();
    const previewParents = new Set<string>();
    const authorized = await authorizePaths(parsed, paths, budget, !options.dryRun || options.atomic ? {
      reverse: options.atomic && options.reverse,
      exists: async path => preview.has(path) ? preview.get(path) !== undefined
        : previewParents.has(path) || await candidateStat(path, budget) !== undefined,
      advance: async item => {
        if (outputToStdout) return;
        const path = resolvePath(context.cwd, item.selected!);
        const current = preview.has(path) ? preview.get(path) : await inspect(budget, path) ? await documents.read(path) : undefined;
        if (item.patch.prerequisite !== undefined && !options.force && !await hasPrerequisite(current ?? empty, item.patch.prerequisite, budget)) {
          if (current && !preview.has(path)) await documents.release(current);
          return;
        }
        const applied = await applyContent(item.patch, current ?? empty, current !== undefined, options, budget, documents, outcomeStore);
        if (current && current !== applied?.result) await documents.release(current);
        if (!applied) return;
        const remove = options.ifdef === undefined && applied.result.size === 0 && ((!options.posix && applied.deletion) || options.removeEmpty);
        preview.set(path, remove ? undefined : applied.result);
        if (!remove) for (let parent = dirname(path); parent !== "/"; parent = dirname(parent)) previewParents.add(parent);
      },
    } : undefined);
    for (const document of preview.values()) if (document) await documents.release(document);
    preview.clear();
    const targets = new Set(authorized.flatMap(item => item.selected === undefined ? [] : [resolvePath(context.cwd, item.selected)]));
    if (outputPath !== undefined) await authorizeOutputs([outputPath], targets, paths.input, budget);
    const staged = new Map<string, Prepared>();
    const stdoutItems: Prepared[] = [];
    const stagedParents = new Set<string>();
    const touched = new Set<string>();
    const rejects = new Set<string>();
    const backupPaths = new Set<string>();
    const rejectPaths = new Set<string>();
    const parents = new Set<string>();
    let messageSize = 0, messagePosition = 0;
    let exitCode = 0;
    let committed = 0;
    let publishing = false;
    let activePath: string | undefined;
    let outputContents = empty;
    const statusSink = outputToStdout ? context.stderr : context.stdout;
    const appendStatus = async (text: string) => {
      if (!text) return;
      budget.output(text);
      for await (const bytes of targetBytes(text)) { await messages.append(bytes); messageSize += bytes.length; }
    };
    const flushStatus = async (final = false) => {
      if (options.atomic && !final) return;
      while (messagePosition < messageSize) {
        const bytes = await messages.read(8 + messagePosition, Math.min(16384, messageSize - messagePosition));
        await writeBytes(statusSink, bytes, context.signal); messagePosition += bytes.length;
      }
    };
    const status = async (text: string) => {
      await appendStatus(text); await flushStatus();
    };
    const applySection = async (authorizedPatch: AuthorizedPatch<PatchLines, FilePatch["hunks"]>) => {
      if (physical.crlf && !options.binary && !options.quiet) {
        await status("(Stripping trailing CRs from patch; use --binary to disable.)\n");
      }
      const sourcePatch = authorizedPatch.patch;
      if (sourcePatch.unlocated) {
        if (options.atomic) throw new ToolError("no file to patch; provide a target or Index header", 1);
        await status(`No file to patch.  Skipping patch.\n${sourcePatch.hunks.length} out of ${sourcePatch.hunks.length} hunks ignored\n`);
        exitCode = 1;
        return;
      }
      const operation = sourcePatch.git?.operation;
      const transfer = operation !== undefined && options.target === undefined && output === undefined;
      const sourceName = options.reverse ? authorizedPatch.newName : authorizedPatch.oldName;
      const destinationName = options.reverse ? authorizedPatch.oldName : authorizedPatch.newName;
      if (transfer && (!sourceName || !destinationName || sourceName === destinationName)) throw new ToolError("invalid Git rename/copy paths");
      const name = transfer ? sourceName! : await selectTarget(authorizedPatch, async path => options.atomic && staged.has(path)
        ? !staged.get(path)!.remove : (options.atomic && stagedParents.has(path)) || await candidateStat(path, budget) !== undefined, budget);
      const path = resolvePath(context.cwd, name);
      const destination = transfer ? resolvePath(context.cwd, destinationName!) : undefined;
      const undoCopy = transfer && operation === "copy" && options.reverse;
      if (destination !== undefined) {
        if (destination === path) throw new ToolError("Git source and destination alias the same path");
        if (destination === paths.input || backupPaths.has(destination) || rejectPaths.has(destination)) throw new ToolError("Git destination aliases an input or output path");
        regular(await inspect(budget, destination), destination);
        if (!undoCopy && (options.atomic && staged.has(destination) ? !staged.get(destination)!.remove : await inspect(budget, destination) !== undefined)) throw new ToolError(`Git destination already exists: ${destination}`, 1);
        targets.add(destination);
        if (!options.dryRun) await publication.capture(destination);
      }
      activePath = path;
      const pruning = pruneParents(name, context.cwd).filter(parent => parent !== context.cwd);
      if (!options.dryRun && !outputToStdout) await publication.capture(path, pruning);
      if (path === paths.input || backupPaths.has(path) || rejectPaths.has(path)) throw new ToolError(`patch target aliases input or an earlier output: ${path}`);
      targets.add(path);
      const prior = options.atomic ? staged.get(path) : undefined;
      const stat = await inspect(budget, path);
      regular(stat, path);
      if (stat && options.readOnly !== "ignore") {
        if (stat.permissions !== false && stat.mode !== undefined && !(stat.mode & 0o222)) {
          const refuse = options.readOnly === "fail";
          await status(`File ${name} is read-only; ${refuse ? "refusing to patch" : "trying to patch anyway"}\n`);
          if (refuse) {
            if (options.atomic) throw new ToolError(`read-only target: ${name}`, 1);
            const destination = rejectName(output ?? name, paths);
            const rejectPath = options.dryRun || destination === undefined ? undefined : resolvePath(context.cwd, destination);
            if (rejectPath !== undefined) {
              await authorizeOutputs([rejectPath], targets, paths.input, budget);
              if (backupPaths.has(rejectPath)) throw new ToolError("reject path aliases another section's backup");
              const patch = options.reverse ? reversePatch(sourcePatch) : sourcePatch;
              const outcomes = { async *[Symbol.asyncIterator]() {
                for await (const [index, hunk] of patchHunks(patch)) yield { hunk, index: index + 1, failed: true, misordered: false,
                  line: hunk.oldStart, outputOffset: 0, offset: 0, fuzz: 0 };
              } };
              const reject = await documents.load(rejectBytes(sourcePatch, outcomes, authorizedPatch.oldName, authorizedPatch.newName, authorizedPatch.indexName, options.reverse, budget, options.rejectFormat));
              const original = await documents.read(path);
              publishing = true;
              await publish({ path, original, result: original, remove: false, skipWrite: true, rejectPath, reject, parents: [] }, budget, rejects, publication, documents);
              committed++;
              publishing = false;
              rejectPaths.add(rejectPath);
            }
            await status(`${sourcePatch.hunks.length} out of ${sourcePatch.hunks.length} ${sourcePatch.hunks.length === 1 ? "hunk" : "hunks"} ignored${rejectPath === undefined ? "" : ` -- saving rejects to file ${destination}`}\n`);
            exitCode = 1; return;
          }
        }
      }
      const exists = prior ? !prior.remove : stat !== undefined;
      const original = prior ? prior.original : stat ? await documents.read(path) : undefined;
      const current = prior ? prior.remove ? empty : prior.result : original ?? empty;
      if (options.posix && !exists) {
        await status(`No file to patch.  Skipping patch.\n${sourcePatch.hunks.length} out of ${sourcePatch.hunks.length} hunks ignored\n`);
        exitCode = 1;
        return;
      }
      if (sourcePatch.prerequisite !== undefined && !await hasPrerequisite(current, sourcePatch.prerequisite, budget)) {
        if (!options.force) throw new ToolError(`**** This file doesn't appear to be the ${sourcePatch.prerequisite} version -- aborting.`);
        await status(`Warning: this file doesn't appear to be the ${sourcePatch.prerequisite} version -- patching anyway.\n`);
      }
      const applied = await applyContent(sourcePatch, current, exists, options, budget, documents, outcomeStore);
      if (!applied) {
        if (options.atomic) throw new ToolError(`patch target does not exist: ${path}`, 1);
        await status(`No file to patch.  Skipping patch ${name}.\n${sourcePatch.hunks.length} out of ${sourcePatch.hunks.length} hunks ignored\n`);
        exitCode = 1;
        return;
      }
      let { result, deletion } = applied;
      const { outcomes, reversed, autoReversed, reverseMismatch, alreadyEmpty } = applied;
      const reverseMessage = alreadyEmpty
        ? `The next patch would empty out the file ${quotePatchName(name, options.quotingStyle)},\nwhich is already empty!  `
        : "Reversed (or previously applied) patch detected!  ";
      if (applied.skipped) {
        if (options.atomic && !options.forward) throw new ToolError(`reversed patch requires --batch or --reverse: ${name}`, 1);
        const destination = rejectName(output ?? name, paths);
        const rejectPath = alreadyEmpty || options.dryRun || destination === undefined ? undefined : resolvePath(context.cwd, destination);
        if (rejectPath !== undefined) {
          await authorizeOutputs([rejectPath], targets, paths.input, budget);
          if (backupPaths.has(rejectPath)) throw new ToolError("reject path aliases another section's backup");
          const patch = options.reverse ? reversePatch(sourcePatch) : sourcePatch;
          const ignored = { async *[Symbol.asyncIterator]() {
            for await (const [index, hunk] of patchHunks(patch)) yield { hunk, index: index + 1, failed: true, misordered: false,
              line: hunk.oldStart, outputOffset: 0, offset: 0, fuzz: 0 };
          } };
          const reject = await documents.load(rejectBytes(sourcePatch, ignored, authorizedPatch.oldName, authorizedPatch.newName, authorizedPatch.indexName, options.reverse, budget, options.rejectFormat));
          const item: Prepared = { path, original, result: current, remove: false, skipWrite: true, parents: [], ...prior, rejectPath, reject };
          if (options.atomic) staged.set(path, item);
          else {
            publishing = true;
            await publish(item, budget, rejects, publication, documents);
            committed++;
            publishing = false;
          }
          rejectPaths.add(rejectPath);
        }
        if (!alreadyEmpty && !options.quiet && sourcePatch.format !== "ed") await status(`${options.dryRun ? "checking" : "patching"} file ${quotePatchName(name, options.quotingStyle)}\n`);
        await status(`${reverseMessage}Skipping patch.\n${sourcePatch.hunks.length} out of ${sourcePatch.hunks.length} ${sourcePatch.hunks.length === 1 ? "hunk" : "hunks"} ignored${rejectPath === undefined ? "" : ` -- saving rejects to file ${destination}`}\n`);
        exitCode = 1;
        return;
      }
      let failedCount = 0, firstFailed = 0, mismatch = reverseMismatch;
      for await (const outcome of outcomes) {
        if (outcome.failed) { if (!failedCount) firstFailed = outcome.index; failedCount++; }
        mismatch ||= outcome.failed || outcome.offset !== 0 || outcome.fuzz !== 0 || outcome.mergeRange !== undefined;
      }
      const conflict = failedCount > 0 || (deletion && result.size !== 0);
      if (transfer && conflict) throw new ToolError(`Git ${operation} content does not match ${name}`, 1);
      if (undoCopy) {
        if (!await inspect(budget, destination!) || !await sameTarget(destination!, result, documents)) throw new ToolError("reversed Git copy does not match its source", 1);
        result = empty;
        deletion = true;
      }
      if (options.atomic && conflict) throw new ToolError(failedCount ? `hunk ${firstFailed} does not match ${name}` : `deletion patch leaves content: ${name}`, 1);
      if (conflict) exitCode = 1;
      const backup = !options.dryRun && output === undefined && (options.alwaysBackup || options.backup && mismatch) && !touched.has(path) ? original ?? empty : undefined;
      const backupPath = backup === undefined ? prior?.backupPath : await backupName(path, budget, options);
      const rejectDestination = rejectName(output ?? name, paths);
      const rejectPath = !options.dryRun && !options.merge && failedCount && rejectDestination !== undefined ? resolvePath(context.cwd, rejectDestination) : undefined;
      const rejected = rejectPath === undefined ? undefined : await documents.load(rejectBytes(sourcePatch, outcomes, authorizedPatch.oldName, authorizedPatch.newName, authorizedPatch.indexName, reversed, budget, options.rejectFormat));
      await authorizeOutputs([outputPath, backupPath, rejectPath], targets, paths.input, budget);
      if ((backupPath !== undefined && rejectPaths.has(backupPath)) || (rejectPath !== undefined && backupPaths.has(rejectPath))) {
        throw new ToolError("reject path aliases another section's backup");
      }
      if (backupPath !== undefined) backupPaths.add(backupPath);
      if (rejectPath !== undefined) rejectPaths.add(rejectPath);
      const remove = options.ifdef === undefined && output === undefined && result.size === 0 && ((!options.posix && deletion) || options.removeEmpty);
      const outputPrior = outputPath === undefined ? undefined : staged.get(outputPath);
      const outputOriginal = outputPath === undefined ? original : outputPrior ? outputPrior.original : await inspect(budget, outputPath) ? await documents.read(outputPath) : undefined;
      if (outputPath !== undefined) outputContents = await documents.concat(outputContents, result);
      let mtimeNs: bigint | undefined;
      let timeMessage = "";
      if (options.setTime) {
        const oldTime = patchTimestamp(reversed ? sourcePatch.newHeader : sourcePatch.oldHeader, options.setTime, context.env.TZ);
        const newTime = patchTimestamp(reversed ? sourcePatch.oldHeader : sourcePatch.newHeader, options.setTime, context.env.TZ);
        if (newTime !== undefined) {
          if (!options.force && stat && oldTime !== undefined && stat.mtimeNs !== undefined && oldTime !== stat.mtimeNs) timeMessage = `Not setting time of file ${name} (time mismatch)\n`;
          else if (!options.force && mismatch) timeMessage = `Not setting time of file ${name} (contents mismatch)\n`;
          else {
            if (!options.dryRun && !context.fs.setattr) throw new ToolError("filesystem does not support setting timestamps");
            mtimeNs = newTime;
          }
        }
      }
      const move = transfer && !undoCopy;
      const item: Prepared = { path: move ? destination! : outputPath ?? path, original: move ? staged.get(destination!)?.original : outputOriginal, result: outputPath === undefined ? result : outputContents, remove,
        ...(move && !prior ? { sourcePath: path, ...(original ? { sourceOriginal: original } : {}) } : {}),
        ...(!conflict && (reversed ? sourcePatch.git?.oldMode : sourcePatch.git?.newMode) !== undefined
          ? { mode: reversed ? sourcePatch.git!.oldMode! : sourcePatch.git!.newMode! }
          : prior?.mode !== undefined ? { mode: prior.mode } : move && stat?.mode !== undefined ? { mode: stat.mode & 0o777 } : {}),
        ...(outputToStdout ? { skipWrite: true } : {}),
        ...(outputPath === undefined ? {} : { sourcePath: path, ...(original === undefined ? {} : { sourceOriginal: original }) }),
        ...(backup === undefined ? prior?.backup === undefined ? {} : { backup: prior.backup } : { backup }),
        ...(backupPath === undefined ? {} : { backupPath }),
        ...(prior?.backupMode !== undefined ? { backupMode: prior.backupMode } : backup !== undefined && stat?.permissions !== false && stat?.mode !== undefined ? { backupMode: stat.mode & 0o7777 } : {}),
        ...(mtimeNs === undefined ? {} : { mtimeNs }),
        ...(rejectPath === undefined ? {} : { rejectPath, reject: rejected! }), parents: remove ? pruning : [] };
      const displayName = quotePatchName(name, options.quotingStyle);
      budget.outputLength(result.size);
      if (backup !== undefined) budget.outputLength(backup.size);
      if (options.verbose) {
        const format = sourcePatch.format ?? "unified";
        const headers = sourcePatch.oldHeader === undefined ? "" : `|${format === "context" ? "***" : "---"} ${sourcePatch.oldHeader}\n|${format === "context" ? "---" : "+++"} ${sourcePatch.newHeader}\n`;
        await appendStatus(`Hmm...  Looks like a ${format} diff to me...\nThe text leading up to this was:\n--------------------------\n${headers}--------------------------\n`);
      }
      if (alreadyEmpty) await appendStatus(`${reverseMessage}Assuming -R.\n`);
      if (!options.quiet && sourcePatch.format !== "ed") await appendStatus(`${options.dryRun ? "checking" : "patching"} file ${output === undefined ? displayName : `${quotePatchName(output, options.quotingStyle)} (read from ${displayName})`}\n`);
      if (autoReversed && !alreadyEmpty) await appendStatus(`${reverseMessage}Assuming -R.\n`);
      for await (const outcome of outcomes) {
        if (outcome.misordered) await appendStatus("misordered hunks! output would be garbled\n");
        if (options.quiet) continue;
        if (outcome.failed && options.merge) await appendStatus(`Hunk #${outcome.index} NOT MERGED at ${outcome.mergeRange?.[0] ?? outcome.line}-${outcome.mergeRange?.[1] ?? outcome.line}.\n`);
        else if (outcome.failed) await appendStatus(`Hunk #${outcome.index} FAILED at ${outcome.line}.\n`);
        else if (outcome.mergeRange) await appendStatus(`Hunk #${outcome.index} ${outcome.alreadyApplied ? "already applied" : "merged"} at ${outcome.mergeRange[0]}${outcome.mergeRange[1] > outcome.mergeRange[0] ? `-${outcome.mergeRange[1]}` : ""}.\n`);
        else if (options.verbose || outcome.offset || outcome.fuzz) await appendStatus(`Hunk #${outcome.index} succeeded at ${outcome.line}${outcome.fuzz ? ` with fuzz ${outcome.fuzz}` : ""}${outcome.offset ? ` (offset ${outcome.offset} ${outcome.offset === 1 ? "line" : "lines"})` : ""}.\n`);
      }
      if (failedCount && !options.merge) await appendStatus(`${failedCount} out of ${outcomes.length} ${outcomes.length === 1 ? "hunk" : "hunks"} FAILED${options.dryRun || rejectPath === undefined ? "" : ` -- saving rejects to file ${rejectDestination}`}\n`);
      if (deletion && result.size !== 0) await appendStatus(`Not deleting file ${name} as content differs from patch\n`);
      await appendStatus(timeMessage);
      await flushStatus();
      touched.add(path);
      if (options.atomic) {
        if (outputToStdout) stdoutItems.push(item);
        else {
          staged.set(item.path, item);
          if (move && operation === "rename") staged.set(path, { path, original, result: empty, remove: true, parents: pruning });
          if (!remove) for (let parent = dirname(path); parent !== "/"; parent = dirname(parent)) stagedParents.add(parent);
        }
      } else if (!options.dryRun || outputToStdout) {
        publishing = true;
        if (!options.dryRun) {
          await publish(item, budget, rejects, publication, documents);
          if (move && operation === "rename") await publish({ path, original, result: empty, remove: true, parents: pruning }, budget, rejects, publication, documents);
        }
        if (outputToStdout) await pipeBytes(result.range(0, result.size), context.stdout, context.signal);
        committed++;
        publishing = false;
        for (const parent of item.parents) parents.add(parent);
      }
    };
    for (const authorizedPatch of options.atomic && options.reverse ? authorized.slice().reverse() : authorized) {
      activePath = authorizedPatch.selected === undefined ? undefined : resolvePath(context.cwd, authorizedPatch.selected);
      try { await applySection(authorizedPatch); }
      catch (error) {
        context.signal.throwIfAborted();
        if (committed === 0 && !publishing) throw error;
        throw new ToolError(`commit stopped; ${committed}/${authorized.length} files committed; failing operation may have side effects; path ${activePath}: ${publicDiagnosticMessage(error, budget.context.onInternalError)}`);
      }
    }
    if (options.atomic && (!options.dryRun || outputToStdout)) {
      const prepared = outputToStdout ? stdoutItems : [...staged.values()].filter(item => !(item.remove && item.original === undefined)).sort((left, right) => Number(left.remove) - Number(right.remove));
      for (const item of prepared) await unchanged(item, budget, documents);
      for (const item of prepared) {
        try {
          if (!options.dryRun) await publish(item, budget, rejects, publication, documents);
          if (outputToStdout) await pipeBytes(item.result.range(0, item.result.size), context.stdout, context.signal);
          committed++;
        }
        catch (error) {
          context.signal.throwIfAborted();
          throw new ToolError(`commit stopped; ${committed}/${prepared.length} files committed; failing operation may have side effects; path ${item.path}: ${publicDiagnosticMessage(error, budget.context.onInternalError)}`);
        }
        for (const parent of item.parents) parents.add(parent);
      }
    }
    if (!options.dryRun) await pruneDirectories(parents, budget, publication);
    if (options.verbose) await status("done\n");
    await flushStatus(true);
    if (progress?.error) throw progress.error;
    return exitCode;
  } finally {
    try { await closeDocumentResources([messages, documents, bodies, outcomeStore]); }
    finally {
      try { await publication.close(); }
      finally { if (budget !== initialBudget) await budget.close(); }
    }
  }
}

export function patchCommand(options: DiffPatchOptions = {}) { return definition("patch", options, run); }

function patchTimestamp(header: string | undefined, zone: "local" | "utc", timezone: string | undefined): bigint | undefined {
  const separator = header?.indexOf("\t") ?? -1;
  if (separator < 0) return undefined;
  let text = header!.slice(separator + 1).trim();
  // Parse wall-clock fields in UTC before applying the command's local zone.
  // Explicit header zones take precedence over both -T and -Z defaults.
  const explicitZone = /\b(?:UT|UTC|GMT|[ECMP][SD]T)\b|Z$|(?:[+-]\d{2}:?\d{2}|\s[+-]\d{1,2})(?:\s|$)/iu.test(text);
  if (!explicitZone) text += /^\d{4}-\d{2}-\d{2}T/iu.test(text) ? "Z" : " UTC";
  // Parse only whole seconds as a number; retain the fraction as nanoseconds.
  const fraction = /(:\d{2})\.(\d+)/u.exec(text);
  let nanos = 0n;
  if (fraction) {
    nanos = BigInt(fraction[2]!.slice(0, 9).padEnd(9, "0"));
    text = text.slice(0, fraction.index) + fraction[1] + text.slice(fraction.index + fraction[0].length);
  }
  const time = Date.parse(text);
  if (zone === "local" && !explicitZone && Number.isFinite(time)) {
    const date = new Date(time);
    return new TimeZone(timezone ?? "UTC").instant({
      year: date.getUTCFullYear(), month: date.getUTCMonth() + 1, day: date.getUTCDate(),
      hour: date.getUTCHours(), minute: date.getUTCMinutes(), second: date.getUTCSeconds(),
    }, nanos);
  }
  return Number.isFinite(time) ? BigInt(time) * 1000000n + nanos : undefined;
}

function quotePatchName(name: string, style = "shell"): string {
  const safe = [...name].every(c => "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_./-".includes(c));
  if (style === "literal" || safe && !["shell-always", "shell-escape-always", "c", "locale", "clocale"].includes(style)) return name;
  if (style === "c" || style === "clocale") return JSON.stringify(name);
  if (style === "locale") return `‘${name}’`;
  if (style === "escape") return JSON.stringify(name).slice(1, -1);
  return `'${name.replaceAll("'", "'\\''")}'`;
}

async function sameTarget(path: string, right: IndexedDocument, documents: TargetDocuments): Promise<boolean> {
  const left = await documents.read(path);
  try {
    if (left.size !== right.size || left.length !== right.length) return false;
    for (let index = 0; index < left.length; index++) {
      if (!await equalTargetLines({ document: left, index }, { document: right, index }, documents.budget)) return false;
    }
    return true;
  } finally { await documents.release(left); }
}

/** Match a complete whitespace-delimited version without materializing the target. */
async function hasPrerequisite(document: IndexedDocument, prerequisite: string, budget: Budget): Promise<boolean> {
  const expected = new TextEncoder().encode(prerequisite);
  let matched = 0;
  for await (const bytes of document.range(0, document.size)) {
    budget.step(bytes.length);
    const pause = budget.checkpoint(); if (pause) await pause;
    for (const byte of bytes) {
      if (byte === 32 || byte >= 9 && byte <= 13) {
        if (matched === expected.length) return true;
        matched = 0;
      } else if (matched >= 0) {
        matched = byte === expected[matched] ? matched + 1 : -1;
      }
    }
  }
  return matched === expected.length;
}
