import { BytePath } from "@poe-code/safe-fs/contracts";
import { childPath, splitDiffPath, diffMessage } from "./diff-path.js";
import { readlinkFusePath } from "@poe-code/safe-fs/runtime-core";
import { customFormat } from "./custom-format.js";
import { StoredExclusions } from "./stored-exclusions.js";
import { directoryFile, directoryMatches } from "./stored-directory.js";
import { StoredPairs } from "./stored-pairs.js";
import { closeDocumentResources } from "safe-bash-diff-engine/document";
import { PagedStorage } from "@poe-code/safe-fs/storage";
import { indexedDiff, type StdinDocument } from "./indexed.js";
import { compareBrief } from "./brief.js";
import { contextual,fileHeader,normal,type Edit } from "./diff-format.js";
import { parsePalette } from "./diff-palette.js";
import { flags,type DiffFlags } from "./diff-options.js";
import { expandTabs,ifdef,quoteDiffArgument,quoteDiffName,script,sideBySide } from "./diff-output.js";
import { createPrCommand } from "safe-bash-command-pr";
import { createCommandArguments,isFsError,writeBytes,type CommandContext } from "safe-bash-contracts";
import { publicDiagnosticMessage } from "safe-bash-contracts/diagnostics";
import { writeDiagnostic } from "safe-bash-contracts/escaping";
import { Budget,ToolError,absoluteDiffPath,diffPathKey,definition,host,inspect,type DiffPatchOptions } from "safe-bash-diff-engine/shared";
import { decodeBytes,encodeBytes } from "safe-bash-io-engine/byte-encoding";

async function comparisonLines(lines: string[], options: DiffFlags, budget: Budget): Promise<string[]> {
  const whitespace = options.whitespace;
  if (whitespace === "exact" && !options.ignoreCase && !options.ignoreTabs && !options.ignoreTrailing) return lines;
  const result: string[] = [];
  for (const line of lines) {
    budget.step(1 + line.length);
    { const c = budget.checkpoint(); if (c) await c; }
    let body = line.endsWith("\n") ? line.slice(0, -1) : line;
    if (options.ignoreTabs) body = expandTabs(body, "", options.tabsize, budget.limits.maxInputBytes);
    if (whitespace !== "exact") body = body.replace(/[ \t\v\f\r]+/gu, whitespace === "all" ? "" : " ");
    if (options.ignoreTrailing || whitespace !== "exact") body = body.replace(/[ \t\v\f\r]+$/u, "");
    if (options.ignoreCase) body = body.replace(/[A-Z]/gu, letter => letter.toLowerCase());
    // Whitespace options ignore an absent final LF; -i alone does not.
    result.push(body + (whitespace !== "exact" || options.ignoreTrailing || options.ignoreTabs ? "" : line.endsWith("\n") ? "\n" : ""));
  }
  return result;
}

async function equivalent(oldKeys: string[], newKeys: string[], budget: Budget): Promise<boolean> {
  if (oldKeys.length !== newKeys.length) return false;
  for (let index = 0; index < oldKeys.length; index++) {
    if (!budget.equal(oldKeys[index], newKeys[index])) return false;
    { const c = budget.checkpoint(); if (c) await c; }
  }
  return true;
}

async function edits(oldLines: string[], newLines: string[], oldKeys: string[], newKeys: string[], budget: Budget): Promise<Edit[]> {
  let prefix = 0;
  while (prefix < Math.min(oldLines.length, newLines.length) && budget.equal(oldKeys[prefix], newKeys[prefix])) {
    prefix++;
    { const c = budget.checkpoint(); if (c) await c; }
  }
  let suffix = 0;
  while (suffix < Math.min(oldLines.length, newLines.length) - prefix
    && budget.equal(oldKeys[oldLines.length - suffix - 1], newKeys[newLines.length - suffix - 1])) {
    suffix++;
    { const c = budget.checkpoint(); if (c) await c; }
  }
  const oldCount = oldLines.length - prefix - suffix;
  const newCount = newLines.length - prefix - suffix;
  const cells = (oldCount + 1) * (newCount + 1);
  if (oldCount && newCount && cells > budget.limits.maxMatrixCells) throw new ToolError("diff matrix cell limit exceeded");
  const width = newCount + 1;
  const matrix = oldCount && newCount ? new Uint32Array(cells) : undefined;
  const ids = new Map<string, number>();
  const intern = async (keys: string[], count: number) => {
    const result = new Uint32Array(count);
    for (let index = 0; index < count; index++) {
      const key = keys[prefix + index]!;
      budget.step(1 + key.length);
      let id = ids.get(key);
      if (id === undefined) { id = ids.size; ids.set(key, id); }
      result[index] = id;
      const checkpoint = budget.checkpoint();
      if (checkpoint) await checkpoint;
    }
    return result;
  };
  const oldIds = matrix ? await intern(oldKeys, oldCount) : undefined;
  const newIds = matrix ? await intern(newKeys, newCount) : undefined;
  if (matrix) {
    for (let oldIndex = oldCount - 1; oldIndex >= 0; oldIndex--) {
      budget.step(newCount);
      const oldId = oldIds![oldIndex]!;
      const rowOffset = oldIndex * width;
      const nextRowOffset = rowOffset + width;
      for (let newIndex = newCount - 1; newIndex >= 0; newIndex--) {
        const position = rowOffset + newIndex;
        const nextPos = nextRowOffset + newIndex;
        if (oldId === newIds![newIndex]) {
          matrix[position] = 1 + matrix[nextPos + 1]!;
        } else {
          const down = matrix[nextPos]!;
          const right = matrix[position + 1]!;
          matrix[position] = down >= right ? down : right;
        }
      }
      const checkpoint = budget.checkpoint();
      if (checkpoint) await checkpoint;
    }
  }
  const result: Edit[] = oldLines.slice(0, prefix).map((line, index) => ({ kind: " ", line, newLine: newLines[index]! }));
  let oldIndex = 0;
  let newIndex = 0;
  while (oldIndex < oldCount || newIndex < newCount) {
    budget.step();
    if (oldIndex < oldCount && newIndex < newCount && budget.equal(oldKeys[prefix + oldIndex], newKeys[prefix + newIndex])) {
      result.push({ kind: " ", line: oldLines[prefix + oldIndex++]!, newLine: newLines[prefix + newIndex++]! });
    } else if (oldIndex < oldCount && (newIndex === newCount || matrix![oldIndex * width + newIndex + width]! >= matrix![oldIndex * width + newIndex + 1]!)) {
      result.push({ kind: "-", line: oldLines[prefix + oldIndex++]! });
    } else result.push({ kind: "+", line: newLines[prefix + newIndex++]! });
    { const c = budget.checkpoint(); if (c) await c; }
  }
  for (let index = 0; index < suffix; index++) {
    result.push({ kind: " ", line: oldLines[oldLines.length - suffix + index]!, newLine: newLines[newLines.length - suffix + index]! });
    budget.step();
    { const c = budget.checkpoint(); if (c) await c; }
  }
  return result;
}

async function run(context: CommandContext, budget: Budget): Promise<number> {
  const storage = new PagedStorage(context);
  const stdin: StdinDocument = {};
  const exclusions = new StoredExclusions(budget);
  const pending = new StoredPairs(budget);
  context.registerCleanup?.(() => closeDocumentResources([storage, exclusions, pending]));
  try { return await runStored(context, budget, storage, stdin, exclusions, pending); }
  finally { await closeDocumentResources([storage, exclusions, pending, ...(stdin.document ? [stdin.document] : [])]); }
}

async function runStored(context: CommandContext, budget: Budget, storage: PagedStorage, stdinDocument: StdinDocument, exclusions: StoredExclusions, pending: StoredPairs): Promise<number> {
  const options = flags(context.args, false, context.env);
  if (options.information !== undefined) {
    const bytes = encodeBytes(options.information);
    budget.outputLength(bytes.length);
    await writeBytes(context.stdout, bytes, context.signal);
    return 0;
  }
  if (options.color && options.palette !== undefined) {
    budget.step(options.palette.length);
    const colors = parsePalette(options.palette);
    if (typeof colors === "string") {
      options.color = false;
      await writeDiagnostic(context.stderr, colors, context.signal);
    } else options.colors = colors;
  }
  await exclusions.load(options);
  const active: (() => void | Promise<void>)[] = [];
  context.registerCleanup?.(async () => {
    const results = await Promise.allSettled(active.map(cleanup => Promise.resolve().then(cleanup)));
    const errors = results.filter(result => result.status === "rejected").map(result => result.reason);
    if (errors.length) throw new AggregateError(errors, "Pair cleanup failed");
  });
  const pairBudget = {
    context: { ...context, registerCleanup(cleanup: () => void | Promise<void>) { active.push(cleanup); } },
    step: budget.step.bind(budget), checkpoint: budget.checkpoint.bind(budget),
  };
  let outputSize = 0;
  let encoding: "utf8" | "latin1" = "utf8";
  const appendBytes = async (bytes: Uint8Array) => {
    budget.outputLength(bytes.length);
    for (let offset = 0; offset < bytes.length; offset += 16384) await storage.append(bytes.subarray(offset, offset + 16384));
    outputSize += bytes.length;
  };
  const append = async (text: string | Uint8Array) => { await appendBytes(typeof text === "string" ? encodeBytes(text, encoding) : text); };
  let different = false;
  let trouble = false;
  let stdin: string | undefined;
  const symlinks = options.noDereference ? "compare" : "follow";
  let inspectionFailed = false;
  const inspectOperand = async (path: string | BytePath) => {
    try { return await inspect(budget, path, symlinks); }
    catch (error) {
      if (isFsError(error, "ENOENT")) return undefined;
      if (!isFsError(error)) throw error;
      await writeDiagnostic(context.stderr, `diff: ${publicDiagnosticMessage(error, context.onInternalError)}\n`, context.signal);
      inspectionFailed = trouble = true;
      return undefined;
    }
  };
  if (options.fromFile !== undefined || options.toFile !== undefined) {
    for (let index = options.files.length - 1; index >= 0; index--) {
      await pending.push({ left: options.fromFile ?? options.files[index]!, right: options.toFile ?? options.files[index]!, nested: false, parents: 0 });
    }
  } else await pending.push({ left: options.files[0]!, right: options.files[1]!, nested: false, parents: 0 });
  while (pending.length) {
    // Previous pair sources are retired; only the current pair needs receipts.
    await budget.clearInspected();
    encoding = "utf8";
    inspectionFailed = false;
    budget.file();
    { const c = budget.checkpoint(); if (c) await c; }
    const pair = await pending.pop();
    let left = pair.left;
    let right = pair.right;
    const isStdin = (path: string | BytePath) => path === "-" || !options.noDereference
      && (absoluteDiffPath(context, path) === "/dev/stdin" || absoluteDiffPath(context, path) === "/dev/fd/0");
    let leftStat = pair.leftEntry === false ? undefined : isStdin(left) ? { type: "file" as const, mtimeNs: undefined } : await inspectOperand(left);
    let rightStat = pair.rightEntry === false ? undefined : isStdin(right) ? { type: "file" as const, mtimeNs: undefined } : await inspectOperand(right);
    if (inspectionFailed) continue;
    if ((options.format === "ifdef" || options.format === "custom") && (leftStat?.type === "directory" || rightStat?.type === "directory")) {
      throw new ToolError("-D option not supported with directories");
    }
    if (!pair.nested && leftStat && rightStat && (leftStat.type === "directory") !== (rightStat.type === "directory")) {
      if (isStdin(left) || isStdin(right)) throw new ToolError("cannot compare stdin with a directory");
      const directoryOnLeft = leftStat.type === "directory";
      const directory = directoryOnLeft ? left : right;
      const name = splitDiffPath(directoryOnLeft ? right : left)[1];
      let path = childPath(directory, name);
      let stat = await inspectOperand(path);
      if (!stat && !inspectionFailed && options.ignoreFileNameCase) {
        const actual = await directoryFile(directory, name, budget, budget.remainingFiles - pending.length);
        if (actual !== undefined) { path = childPath(directory, actual); stat = await inspectOperand(path); }
      }
      if (directoryOnLeft) { left = path; leftStat = stat; }
      else { right = path; rightStat = stat; }
      if (inspectionFailed) continue;
    }
    const treatMissingAsEmpty = (!leftStat && (options.newFile || options.unidirectionalNewFile)) || (!rightStat && options.newFile);
    const missingError = !leftStat && !rightStat
      || treatMissingAsEmpty && (leftStat?.type === "symlink" || rightStat?.type === "symlink")
      || !leftStat && pair.leftEntry === true || !rightStat && pair.rightEntry === true
      || !treatMissingAsEmpty && (!leftStat || !rightStat) && !pair.nested;
    if (missingError) {
      for (const path of [leftStat ? undefined : left, rightStat ? undefined : right]) {
        if (path !== undefined) await writeDiagnostic(context.stderr, `diff: ${quoteDiffName(path)}: No such file or directory\n`, context.signal);
      }
      trouble = true;
      continue;
    }
    if ((!leftStat || !rightStat) && !treatMissingAsEmpty) {
      const present = leftStat ? left : right;
      const [directory, name] = splitDiffPath(present);
      await append(diffMessage`Only in ${directory}: ${name}\n`);
      different = true;
      continue;
    }
    const streamType = (type: string) => type === "character" || type === "fifo";
    const comparable = (type: string) => type === "file" || streamType(type);
    if (leftStat && rightStat && leftStat.type !== rightStat.type
      && (pair.nested || !comparable(leftStat.type) || !comparable(rightStat.type))) {
      const typeName = (stat: { type: string; size?: bigint }) => stat.type === "symlink" ? "symbolic link"
        : stat.type === "file" ? stat.size === 0n ? "regular empty file" : "regular file"
        : stat.type === "character" ? "character special file" : stat.type;
      await append(diffMessage`File ${left} is a ${typeName(leftStat)} while file ${right} is a ${typeName(rightStat)}\n`);
      different = true;
      continue;
    }
    if (leftStat?.type === "symlink" || rightStat?.type === "symlink") {

      const oldTarget = await host(context, () => readlinkFusePath(context.fs, absoluteDiffPath(context, left), { signal: context.signal }));
      const newTarget = await host(context, () => readlinkFusePath(context.fs, absoluteDiffPath(context, right), { signal: context.signal }));
      if (!budget.equal(oldTarget, newTarget)) {
        await append(diffMessage`Symbolic links ${left} and ${right} differ\n`);
        different = true;
      } else if (options.reportSame) await append(diffMessage`Files ${options.labels[0] ?? left} and ${options.labels[1] ?? right} are identical\n`);
      continue;
    }
    if (leftStat?.type === "directory" || rightStat?.type === "directory") {
      if (pair.nested && !options.recursive) { await append(diffMessage`Common subdirectories: ${left} and ${right}\n`); continue; }
      const leftIdentity = leftStat?.type !== "directory" ? undefined :
        decodeBytes(budget.inspected.get("/" + diffPathKey(absoluteDiffPath(context, left)).split("/").filter(Boolean).join("/"))!.canonicalPath.bytes(), "latin1");
      const rightIdentity = rightStat?.type !== "directory" ? undefined :
        decodeBytes(budget.inspected.get("/" + diffPathKey(absoluteDiffPath(context, right)).split("/").filter(Boolean).join("/"))!.canonicalPath.bytes(), "latin1");
      const ancestry = await pending.parents(pair.parents, leftIdentity, rightIdentity);
      const cycle = ancestry.cycle === "left" ? left : ancestry.cycle === "right" ? right : undefined;
      if (cycle !== undefined) {
        await writeDiagnostic(context.stderr, `diff: ${quoteDiffName(cycle)}: recursive directory loop\n`, context.signal);
        trouble = true;
        continue;
      }
      for await (const match of directoryMatches(leftStat ? left : undefined, rightStat ? right : undefined, budget,
        options.ignoreFileNameCase, budget.remainingFiles - pending.length, name => exclusions.matches(name), pair.nested ? undefined : options.startingFile)) {
        await pending.push({ left: childPath(left, match.left ?? match.right!), right: childPath(right, match.right ?? match.left!),
          nested: true, parents: ancestry.parent, leftEntry: match.left !== undefined, rightEntry: match.right !== undefined });
      }
      continue;
    }
    if (options.brief && options.whitespace === "exact" && !options.ignoreCase
      && !options.ignoreTabs && !options.ignoreTrailing && !options.stripTrailingCr
      && !options.ignoreBlank && options.ignorePatterns.length === 0
      && leftStat?.type === "file" && rightStat?.type === "file" && !isStdin(left) && !isStdin(right)) {
      const same = await compareBrief(budget, absoluteDiffPath(context, left), absoluteDiffPath(context, right), options.text, options.format === "side" || options.format === "ifdef");
      if (!same) {
        different = true;
        await append(diffMessage`Files ${options.labels[0] ?? left} and ${options.labels[1] ?? right} differ\n`);
      } else if (options.reportSame) await append(diffMessage`Files ${options.labels[0] ?? left} and ${options.labels[1] ?? right} are identical\n`);
      continue;
    }
    const canIndex = (stat: { type: string } | undefined) => !stat || stat.type === "file" || !pair.nested && streamType(stat.type);
    let storedPatterns = true;
    for (const pattern of [...options.ignorePatterns, ...options.functions]) {
      if (!await pattern.supportsStoredTest(budget)) { storedPatterns = false; break; }
    }
    if (storedPatterns
      && canIndex(leftStat) && canIndex(rightStat)) {
      const result = await indexedDiff(budget, options, left, right, pair.nested, appendBytes, {
        left: !leftStat ? undefined : isStdin(left) ? "-" : streamType(leftStat.type) ? { stream: absoluteDiffPath(context, left) } : absoluteDiffPath(context, left),
        right: !rightStat ? undefined : isStdin(right) ? "-" : streamType(rightStat.type) ? { stream: absoluteDiffPath(context, right) } : absoluteDiffPath(context, right),
        leftMtimeNs: leftStat?.mtimeNs, rightMtimeNs: rightStat?.mtimeNs,
      }, stdinDocument, pair.nested ? pairBudget : budget);
      // indexedDiff has finished closing every pair-owned resource, including generators.
      active.length = 0;
      different ||= result.different;
      trouble ||= result.trouble;
      continue;
    }
    const read = async (path: string | BytePath, stat: { type: string } | undefined) => {
      if (!stat) return "";
      if (isStdin(path)) return stdin ??= await budget.read("-", "latin1");
      if (!pair.nested && streamType(stat.type)) return budget.read(absoluteDiffPath(context, path), "latin1");
      return budget.readDiff(absoluteDiffPath(context, path), "latin1");
    };
    const oldBytes = await read(left, leftStat);
    const newBytes = await read(right, rightStat);
    const label = (name: string) => encoding === "latin1" ? decodeBytes(encodeBytes(name), "latin1") : name;
    let incompleteEdLine = false;
    const reportSame = async () => { if (options.reportSame && !incompleteEdLine) await append(diffMessage`Files ${options.labels[0] ?? left} and ${options.labels[1] ?? right} are identical\n`); };
    if ((options.format === "ed" || options.format === "forward-ed") && !options.brief && (options.text || !oldBytes.includes("\0") && !newBytes.includes("\0"))) {
      for (const [path, text] of [[left, oldBytes], [right, newBytes]] as const) {
        if (text && !text.endsWith("\n")) {
          await writeDiagnostic(context.stderr, `diff: ${quoteDiffName(path)}: No newline at end of file\n\n`, context.signal);
          trouble = true;
          incompleteEdLine = true;
        }
      }
    }
    // Detect binary data before decoding; invalid UTF-8 without NUL is byte text.
    if (!options.text && oldBytes === newBytes && (options.format !== "side" && options.format !== "ifdef" && options.format !== "custom" || oldBytes.includes("\0"))) { await reportSame(); continue; }
    if (!options.text && (oldBytes.includes("\0") || newBytes.includes("\0"))) {
      await append(diffMessage`${options.brief ? "Files" : "Binary files"} ${options.labels[0] ?? left} and ${options.labels[1] ?? right} differ\n`);
      different = true;
      continue;
    }
    let oldText = oldBytes, newText = newBytes;
    encoding = "latin1";
    {
      const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
      try {
        const oldDecoded = decoder.decode(encodeBytes(oldBytes, "latin1"));
        const newDecoded = decoder.decode(encodeBytes(newBytes, "latin1"));
        oldText = oldDecoded; newText = newDecoded;
        encoding = "utf8";
      } catch { /* Latin-1 maps each input byte to one code unit without replacement. */ }
    }
    if (options.stripTrailingCr) {
      oldText = oldText.replaceAll("\r\n", "\n");
      newText = newText.replaceAll("\r\n", "\n");
    }
    if ((options.format === "ed" || options.format === "forward-ed") && !options.brief) {
      if (oldText && !oldText.endsWith("\n")) oldText += "\n";
      if (newText && !newText.endsWith("\n")) newText += "\n";
    }
    if (oldText === newText && options.format !== "side" && options.format !== "ifdef" && options.format !== "custom") { await reportSame(); continue; }
    const oldLines = await budget.split(oldText);
    const newLines = await budget.split(newText);
    const oldKeys = await comparisonLines(oldLines, options, budget);
    const newKeys = await comparisonLines(newLines, options, budget);
    const same = oldText === newText || await equivalent(oldKeys, newKeys, budget);
    if (same && options.format !== "side" && options.format !== "ifdef" && options.format !== "custom") { await reportSame(); continue; }
    if (options.brief && !options.ignoreBlank && options.ignorePatterns.length === 0) {
      if (!same) {
        different = true;
        await append(diffMessage`Files ${options.labels[0] ?? left} and ${options.labels[1] ?? right} differ\n`);
      } else await reportSame();
      continue;
    }
    const changes = await edits(oldLines, newLines, oldKeys, newKeys, budget);
    if (!same) await ignoreChanges(changes, options, budget);
    const changed = changes.some(edit => edit.kind !== " " && !edit.ignored);
    different ||= changed;
    if (!changed && pair.nested && options.suppressCommon) { await reportSame(); continue; }
    if (pair.nested && !options.brief && (changed || options.format === "side")) {
      await append(label(["diff", ...options.optionArgs.map(quoteDiffArgument), quoteDiffName(options.labels[0] ?? left), quoteDiffName(options.labels[1] ?? right)].join(" ")) + "\n");
    }
    if (options.brief) { if (changed) await append(diffMessage`Files ${options.labels[0] ?? left} and ${options.labels[1] ?? right} differ\n`); }
    else if (options.format === "side") await sideBySide(changes, options, budget, append);
    else if (options.format === "ifdef") await ifdef(changes, label(options.symbol), budget, append);
    else if (options.format === "custom") {
      const groups = (async function* () {
        let oldStart = 0, newStart = 0;
        for (let index = 0; index < changes.length;) {
          budget.step();
          const checkpoint = budget.checkpoint(); if (checkpoint) await checkpoint;
          if (changes[index]!.kind === " ") { oldStart++; newStart++; index++; continue; }
          let oldCount = 0, newCount = 0, ignored = false;
          while (index < changes.length && changes[index]!.kind !== " ") {
            const edit = changes[index++]!;
            if (edit.kind === "-") oldCount++; else newCount++;
            ignored = !!edit.ignored;
            budget.step();
            const checkpoint = budget.checkpoint(); if (checkpoint) await checkpoint;
          }
          yield { oldStart, newStart, oldCount, newCount, ignored };
          oldStart += oldCount; newStart += newCount;
        }
      })();
      await customFormat(groups, oldLines.length, newLines.length, options, budget, appendBytes, async (side, position, omitNewline) => {
        let line = (side === "old" ? oldLines : newLines)[position]!;
        if (omitNewline && line.endsWith("\n")) line = line.slice(0, -1);
        budget.step(line.length);
        await append(options.expand ? expandTabs(line, "", options.tabsize, budget.limits.maxOutputBytes) : line);
      });
    }
    else if (changed) {
      if (options.format === "normal") {
        await normal(changes, budget, append, options);
      }
      else if (options.format === "ed" || options.format === "forward-ed" || options.format === "rcs") await script(changes, options.format, budget, append);
      else await contextual(changes, options.format, label(options.labels[0] ?? fileHeader(quoteDiffName(left), leftStat?.mtimeNs)), label(options.labels[1] ?? fileHeader(quoteDiffName(right), rightStat?.mtimeNs)), options.context, budget, append, options, options.functions.length ? async position => {
        for (let index = position - 1; index >= 0; index--) {
          for (const pattern of options.functions) if (await pattern.find(oldLines[index]!, budget)) return oldLines[index]!.replace(/\n$/u, "").slice(0, 40);
          budget.step();
          { const c = budget.checkpoint(); if (c) await c; }
        }
        return "";
      } : undefined);
    }
    if (!changed) await reportSame();
  }
  const output = (async function* () {
    for (let position = 0; position < outputSize; position += 16384) {
      yield await storage.read(8 + position, Math.min(16384, outputSize - position));
    }
  })();
  if (options.paginate && outputSize) {
    const title = ["diff", ...context.args].join(" ");
    const argumentValues = createCommandArguments(["-f", "-h", title]);
    const pages = new PagedStorage(context);
    context.registerCleanup?.(() => pages.close());
    let pageBytes = 0;
    try {
      const result = await createPrCommand({ limits: { maxInputBytes: budget.limits.maxOutputBytes, maxOutputBytes: budget.limits.maxOutputBytes, maxWork: Math.max(1, budget.remainingWork) } }).execute({
        ...context, command: "pr", args: argumentValues.args, argumentValues, stdin: output,
        stdout: { async write(chunk) {
          for (let offset = 0; offset < chunk.length; offset += 16384) {
            context.signal.throwIfAborted();
            await pages.append(chunk.subarray(offset, offset + 16384));
          }
          pageBytes += chunk.length;
        } },
      });
      if (result.exitCode) return 2;
      for (let position = 0; position < pageBytes; position += 16384) {
        const bytes = await pages.read(8 + position, Math.min(16384, pageBytes - position));
        await writeBytes(context.stdout, bytes, context.signal);
      }
    } finally { await pages.close(); }
  } else for await (const bytes of output) await writeBytes(context.stdout, bytes, context.signal);
  return trouble ? 2 : different ? 1 : 0;
}


async function ignoreChanges(changes: Edit[], options: DiffFlags, budget: Budget): Promise<void> {
  if (!options.ignoreBlank && !options.ignorePatterns.length) return;
  let scan = 0;
  while (scan < changes.length) {
    budget.step();
    { const c = budget.checkpoint(); if (c) await c; }
    if (changes[scan]!.kind === " ") { scan++; continue; }
    const start = scan;
    let ignored = true;
    while (scan < changes.length && changes[scan]!.kind !== " ") {
      const edit = changes[scan++]!;
      const body = edit.line.endsWith("\n") ? edit.line.slice(0, -1) : edit.line;
      let matches = options.ignoreBlank && (body === "" || options.whitespace !== "exact" && /^[ \t\v\f\r]*$/u.test(body));
      for (const pattern of options.ignorePatterns) if (await pattern.find(body, budget)) { matches = true; break; }
      ignored &&= matches;
      budget.step(1 + body.length);
      { const c = budget.checkpoint(); if (c) await c; }
    }
    if (ignored) for (let index = start; index < scan; index++) changes[index] = { ...changes[index]!, ignored: true };
  }
}

export function diffCommand(options: DiffPatchOptions = {}) { return definition("diff", options, run); }
