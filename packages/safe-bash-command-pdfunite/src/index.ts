import { outputIntentWarning } from "./output-intent-warning.js";
import { outlineDestination } from "./outline-destination.js";
import { executeRetainedUnite } from "./retained.js";
import { parsePdfuniteArguments } from "./arguments.js";
import { drainCooperativeSteps as drainSteps } from "safe-bash-contracts/yield";
import { commandRuntimeIdentity, getCommandArguments, type CommandContext, type CommandDefinition } from "safe-bash-contracts/command";
import { createOutputOperation } from "safe-bash-contracts/output";
import type { VirtualShellPlugin } from "safe-bash-contracts/plugin";
import { PdfDocument, PdfError, cosArray, cosDict, cosName, cosNumber, cosStream, cosString, dictDelete, dictGet, dictSet, decodePdfString, type PdfCosNode, type PdfCosDict } from "@poe-code/pdf-ast";

export interface PdfuniteLimits {
  readonly maxInputBytes: number;
  readonly maxOutputBytes: number;
  readonly maxPages: number;
  readonly maxObjects: number;
}
export interface PdfuniteCommandsOptions {
  readonly limits?: Partial<PdfuniteLimits>;
  readonly replace?: boolean;
}
export type PdfuniteCommandOptions = PdfuniteCommandsOptions;
function resolveLimits(options: PdfuniteCommandsOptions): Partial<PdfuniteLimits> {
  const limits = { ...options.limits };
  for (const [name, value] of Object.entries(limits)) {
    if (value !== undefined && value !== Infinity && (!Number.isSafeInteger(value) || value < 0)) throw new RangeError(`Invalid ${name} limit`);
  }
  return limits;
}

interface DetachedEmbeddedFile {
  readonly key: string;
  readonly filename: PdfCosNode | undefined;
  readonly unicodeFilename: PdfCosNode | undefined;
  readonly data: Uint8Array;
  readonly description: PdfCosNode | undefined;
  readonly metadata: PdfCosDict;
}

function collectEmbeddedAttachments(doc: PdfDocument): DetachedEmbeddedFile[] {
  const cos = doc.cos;
  const results: DetachedEmbeddedFile[] = [];
  const seenKeys = new Set<string>();
  const seenFilespecs = new Set<PdfCosDict>();

  function copyMetadata(node: PdfCosNode): PdfCosNode {
    if (node.kind === "ref") return copyMetadata(cos.resolve(node) ?? { kind: "null" });
    if (node.kind === "array") return cosArray(node.items.map(item => copyMetadata(item)));
    if (node.kind === "dict") return cosDict(Object.fromEntries(node.entries.map(entry => [entry.key.decoded, copyMetadata(entry.value)])));
    return node;
  }

  const extractFromFilespec = (fsDict: PdfCosDict | undefined, fallbackName: string, treeKey?: string) => {
    if (!fsDict) return;
    if (treeKey === undefined && seenFilespecs.has(fsDict)) return;
    seenFilespecs.add(fsDict);
    const filename = dictGet(fsDict, "F"), unicodeFilename = dictGet(fsDict, "UF");
    const preferred = cos.resolve(unicodeFilename);
    const nameNode = preferred?.kind === "string" ? preferred : cos.resolve(filename);
    const name = nameNode?.kind === "string" ? decodePdfString(nameNode) : fallbackName;
    const key = treeKey ?? name;
    const efDict = cos.resolveDict(dictGet(fsDict, "EF"));
    const streamNode = efDict
      ? cos.resolve(
          dictGet(efDict, "UF") ??
            dictGet(efDict, "F") ??
            dictGet(efDict, "DOS") ??
            dictGet(efDict, "Mac") ??
            dictGet(efDict, "Unix")
        )
      : undefined;
    if (streamNode?.kind === "stream" && !seenKeys.has(key)) {
      seenKeys.add(key);
      const description = dictGet(fsDict, "Desc"), metadata = cosDict({ Type: cosName("EmbeddedFile") });
      for (const field of ["Subtype", "Params"]) {
        const value = dictGet(streamNode.dict, field);
        if (value) dictSet(metadata, field, copyMetadata(value));
      }
      results.push({ key, filename: filename && copyMetadata(filename), unicodeFilename: unicodeFilename && copyMetadata(unicodeFilename), data: cos.decodeStream(streamNode), description: description && copyMetadata(description), metadata });
    }
  };

  const extractFromAfNode = (afNode: PdfCosNode | undefined, prefix: string) => {
    if (!afNode) return;
    const afArr = cos.resolveArray(afNode);
    if (afArr) {
      for (let idx = 0; idx < afArr.items.length; idx++) {
        extractFromFilespec(cos.resolveDict(afArr.items[idx]), `${prefix}_af_${idx + 1}`);
      }
    } else {
      extractFromFilespec(cos.resolveDict(afNode), `${prefix}_af`);
    }
  };

  const walkNameTree = (node: PdfCosDict | undefined, visited = new Set<number>()) => {
    if (!node) return;
    const namesArr = cos.resolveArray(dictGet(node, "Names"));
    if (namesArr) {
      for (let i = 0; i + 1 < namesArr.items.length; i += 2) {
        const keyNode = cos.resolve(namesArr.items[i]);
        const fallback = keyNode?.kind === "string" ? decodePdfString(keyNode) : `attachment_${results.length + 1}`;
        extractFromFilespec(cos.resolveDict(namesArr.items[i + 1]), fallback, fallback);
      }
    }
    const kidsArr = cos.resolveArray(dictGet(node, "Kids"));
    if (kidsArr) {
      for (const kid of kidsArr.items) {
        if (kid.kind === "ref") {
          if (visited.has(kid.objectNumber)) continue;
          visited.add(kid.objectNumber);
        }
        walkNameTree(cos.resolveDict(kid), visited);
      }
    }
  };

  const root = cos.resolveDict(cos.rootRef);
  const namesDict = root ? cos.resolveDict(dictGet(root, "Names")) : undefined;
  walkNameTree(namesDict ? cos.resolveDict(dictGet(namesDict, "EmbeddedFiles")) : undefined);
  if (root) {
    extractFromAfNode(dictGet(root, "AF"), "catalog");
  }

  for (let p = 0; p < doc.pageCount; p++) {
    const page = doc.getPage(p);
    extractFromAfNode(dictGet(page.pageDict, "AF"), `page${p + 1}`);
    const annots = cos.resolveArray(dictGet(page.pageDict, "Annots"));
    if (!annots) continue;
    for (const item of annots.items) {
      const annot = cos.resolveDict(item);
      if (!annot) continue;
      const subtype = cos.resolve(dictGet(annot, "Subtype"));
      if (subtype?.kind === "name" && subtype.decoded === "FileAttachment") {
        extractFromFilespec(cos.resolveDict(dictGet(annot, "FS")), `page${p + 1}_attachment`);
      }
    }
  }
  return results;
}

function* runPdfuniteCliSteps(argv: readonly string[], files: Map<string, Uint8Array>, signal?: AbortSignal, options: PdfuniteCommandsOptions = {}): Generator<void, {
    exitCode: number;
    stdout: string;
    stderr: string;
}, void> {
    const limits = resolveLimits(options);
    let inputBytes = 0;
    const chargedPaths = new Set<string>();
    let outputBytes = 0;
    let warnings = "";
    let cooperativeWork = 63;
    const parsed = yield* parsePdfuniteArguments(argv);
    if (!("paths" in parsed)) return parsed;
    const positionals = parsed.paths;
    const destPath = positionals[positionals.length - 1]!;
    const sourcePaths = positionals.slice(0, -1);
    const merged = PdfDocument.create();
    merged.cos.resolveDict(merged.cos.infoRef)!.entries.length = 0;
    merged.cos.infoRef = undefined;
    const mergedOutlineItems: Array<{
        title: string;
        targetPageIdx: number | undefined;
        view: PdfCosNode[];
        level: number;
        flags?: PdfCosNode;
        color?: PdfCosNode[];
        collapsed: boolean;
    }> = [];
    const mergedAttachments: DetachedEmbeddedFile[] = [];
    const seenAttachmentKeys = new Set<string>();
    const mergedPageLabelNums: PdfCosNode[] = [];
    let pageOffset = 0;
    for (const srcPath of sourcePaths) {
        if (++cooperativeWork % 64 === 0)
            yield;
        const srcBytes = files.get(srcPath);
        if (!srcBytes) {
            return { exitCode: 255, stdout: "", stderr: `I/O Error: Couldn't open file '${srcPath}': No such file or directory.\nSyntax Error: Could not merge damaged documents ('${srcPath}')\n` };
    }
    if (!chargedPaths.has(srcPath)) { inputBytes += srcBytes.byteLength; chargedPaths.add(srcPath); }
    if (inputBytes > (limits.maxInputBytes ?? Infinity)) throw new RangeError("Input byte limit exceeded");
    let srcDoc: PdfDocument;
    try {
      srcDoc = (yield* PdfDocument.loadSteps(srcBytes, { maxObjects: limits.maxObjects, maxDecompressedBytes: limits.maxInputBytes }));
    } catch (err) {
      signal?.throwIfAborted();
      if (err instanceof PdfError && err.code === "E_LIMIT") throw err;
      return { exitCode: 255, stdout: "", stderr: `${err instanceof PdfError && (err.code === "E_PASSWORD" || err.message === "Invalid PDF password") ? "Command Line Error: Incorrect password\n" : ""}Syntax Error: Could not merge damaged documents ('${srcPath}')\n` };
        }
        if (srcDoc.cos.encryptRef || srcDoc.cos.encryption) return { exitCode: 255, stdout: "", stderr: `Unimplemented Feature: Could not merge encrypted files ('${srcPath}')\n` };
        if (pageOffset + srcDoc.pageCount > (limits.maxPages ?? Infinity)) throw new RangeError("Page limit exceeded");
        for (const att of collectEmbeddedAttachments(srcDoc)) {
            if (++cooperativeWork % 64 === 0)
                yield;
            if (!seenAttachmentKeys.has(att.key)) {
                seenAttachmentKeys.add(att.key);
                mergedAttachments.push(att);
            }
        }
        const srcCat = srcDoc.cos.resolveDict(srcDoc.cos.rootRef);
        // Attachments were detached above; the general copier owns the other trees.
        const sourceNames = srcCat && srcDoc.cos.resolveDict(dictGet(srcCat, "Names"));
        if (sourceNames) dictDelete(sourceNames, "EmbeddedFiles");
        const collectSrcPageLabels = (plNode: PdfCosDict | undefined, visited = new Set<number>()) => {
            if (!plNode)
                return;
            const numsArr = srcDoc.cos.resolveArray(dictGet(plNode, "Nums"));
            if (numsArr) {
                for (let idx = 0; idx + 1 < numsArr.items.length; idx += 2) {
                    const kNode = srcDoc.cos.resolve(numsArr.items[idx]);
                    const vDict = srcDoc.cos.resolveDict(numsArr.items[idx + 1]);
                    if (kNode?.kind === "number" && vDict) {
                        const clonedEntries: Record<string, PdfCosNode> = {};
                        const sNode = srcDoc.cos.resolve(dictGet(vDict, "S"));
                        const stNode = srcDoc.cos.resolve(dictGet(vDict, "St"));
                        const pNode = srcDoc.cos.resolve(dictGet(vDict, "P"));
                        if (sNode?.kind === "name")
                            clonedEntries.S = cosName(sNode.decoded);
                        if (stNode?.kind === "number")
                            clonedEntries.St = cosNumber(stNode.value);
                        if (pNode?.kind === "string")
                            clonedEntries.P = { kind: "string", bytes: new Uint8Array(pNode.bytes), format: pNode.format };
                        mergedPageLabelNums.push(cosNumber(pageOffset + kNode.value), cosDict(clonedEntries));
                    }
                }
            }
            const kidsArr = srcDoc.cos.resolveArray(dictGet(plNode, "Kids"));
            if (kidsArr) {
                for (const kid of kidsArr.items) {
                    if (kid.kind === "ref") {
                        if (visited.has(kid.objectNumber))
                            continue;
                        visited.add(kid.objectNumber);
                    }
                    collectSrcPageLabels(srcDoc.cos.resolveDict(kid), visited);
                }
            }
        };
        if (srcCat) {
            collectSrcPageLabels(srcDoc.cos.resolveDict(dictGet(srcCat, "PageLabels")));
        }
        const srcOutlines = srcCat ? srcDoc.cos.resolveDict(dictGet(srcCat, "Outlines")) : undefined;
        const collectOutlinesFromSrc = (nodeOrRef: PdfCosNode | undefined, level = 1, visited = new Set<number>()) => {
            let cur = nodeOrRef;
            while (cur) {
                if (cur.kind === "ref") {
                    if (visited.has(cur.objectNumber))
                        break;
                    visited.add(cur.objectNumber);
                }
                const d = srcDoc.cos.resolveDict(cur);
                if (!d)
                    break;
                const tNode = srcDoc.cos.resolve(dictGet(d, "Title"));
                const title = tNode?.kind === "string" ? decodePdfString(tNode) : "";
                const destination = outlineDestination(srcDoc, dictGet(d, "Dest") ?? dictGet(d, "A"));
                if (title) {
                    const flags = srcDoc.cos.resolve(dictGet(d, "F")), count = srcDoc.cos.resolve(dictGet(d, "Count"));
                    const sourceColor = srcDoc.cos.resolveArray(dictGet(d, "C"));
                    const color = sourceColor?.items.length === 3 ? sourceColor.items.map(item => srcDoc.cos.resolve(item)) : undefined;
                    mergedOutlineItems.push({ title, targetPageIdx: destination === undefined ? undefined : pageOffset + destination.pageIndex, view: destination?.view ?? [], level,
                        ...(flags?.kind === "number" && Number.isInteger(flags.value) && flags.value >= 0 && flags.value <= 3 ? { flags } : {}),
                        ...(color?.every((value): value is PdfCosNode => value?.kind === "number" && value.value >= 0 && value.value <= 1) ? { color } : {}),
                        collapsed: count?.kind === "number" && count.value < 0 });
                }
                const firstChild = dictGet(d, "First");
                if (firstChild)
                    collectOutlinesFromSrc(firstChild, level + 1, visited);
                cur = dictGet(d, "Next");
            }
        };
        if (srcOutlines)
            collectOutlinesFromSrc(dictGet(srcOutlines, "First"));
        const indices = Array.from({ length: srcDoc.pageCount }, (_, idx) => idx);
        yield* merged.copyPagesFromSteps(srcDoc, indices, { includeNames: true, omitXfa: true, includeOutputIntents: true,
            outputIntentWarning: warning => { warnings += outputIntentWarning(warning, srcPath); } });
        pageOffset += srcDoc.pageCount;
    }
    if (mergedOutlineItems.length > 0 && merged.pageCount > 0) {
        const dstCat = merged.cos.resolveDict(merged.cos.rootRef);
        if (dstCat) {
            const outlinesDict = cosDict({});
            const outlinesRef = merged.cos.allocateObject(outlinesDict);
            type Frame = { ref: ReturnType<typeof merged.cos.allocateObject>; dict: PdfCosDict; last?: ReturnType<typeof merged.cos.allocateObject>; count: number; collapsed?: boolean };
            const stack: Frame[] = [{ ref: outlinesRef, dict: outlinesDict, count: 0 }];
            const ascend = () => {
                const child = stack.pop()!;
                if (child.count) dictSet(child.dict, "Count", cosNumber(child.collapsed ? -child.count : child.count));
                if (!child.collapsed) stack[stack.length - 1]!.count += child.count;
            };
            for (const bm of mergedOutlineItems) {
                if (++cooperativeWork % 64 === 0)
                    yield;
                while (stack.length > bm.level) ascend();
                const parent = stack[stack.length - 1]!;
                const iDict = cosDict({ Title: cosString(bm.title), Parent: parent.ref });
                if (bm.flags) dictSet(iDict, "F", bm.flags);
                if (bm.color) dictSet(iDict, "C", cosArray(bm.color));
                if (bm.targetPageIdx !== undefined) dictSet(iDict, "Dest", cosArray([merged.getPage(bm.targetPageIdx).ref, ...bm.view]));
                const iRef = merged.cos.allocateObject(iDict);
                if (parent.last) {
                    dictSet(merged.cos.resolveDict(parent.last)!, "Next", iRef);
                    dictSet(iDict, "Prev", parent.last);
                } else dictSet(parent.dict, "First", iRef);
                dictSet(parent.dict, "Last", iRef); parent.last = iRef; parent.count++;
                stack.push({ ref: iRef, dict: iDict, count: 0, collapsed: bm.collapsed });
            }
            while (stack.length > 1) ascend();
            dictSet(outlinesDict, "Count", cosNumber(stack[0]!.count));
            dictSet(dstCat, "Outlines", outlinesRef);
        }
    }
    const finalDstCat = merged.cos.resolveDict(merged.cos.rootRef);
    if (finalDstCat) {
        if (mergedAttachments.length > 0) {
            const namesPairs: { key: ReturnType<typeof cosString>; value: PdfCosNode }[] = [];
            for (const att of mergedAttachments) {
                if (++cooperativeWork % 64 === 0)
                    yield;
                const efRef = merged.cos.allocateObject(cosStream(att.data, {
                    dict: att.metadata,
                    compress: true,
                }));
                const filespec = cosDict({
                    Type: cosName("Filespec"),
                    EF: cosDict({ F: efRef, UF: efRef }),
                });
                if (att.filename) dictSet(filespec, "F", att.filename);
                if (att.unicodeFilename) dictSet(filespec, "UF", att.unicodeFilename);
                if (att.description) dictSet(filespec, "Desc", att.description);
                const fsRef = merged.cos.allocateObject(filespec);
                namesPairs.push({ key: cosString(att.key), value: fsRef });
            }
            namesPairs.sort((left, right) => {
                const a = left.key.bytes, b = right.key.bytes;
                for (let i = 0; i < Math.min(a.length, b.length); i++) if (a[i] !== b[i]) return a[i]! - b[i]!;
                return a.length - b.length;
            });
            const efTreeRef = merged.cos.allocateObject(cosDict({ Names: cosArray(namesPairs.flatMap(({ key, value }) => [key, value])) }));
            const names = merged.cos.resolveDict(dictGet(finalDstCat, "Names")) ?? cosDict({});
            dictSet(names, "EmbeddedFiles", efTreeRef);
            dictSet(finalDstCat, "Names", merged.cos.allocateObject(names));
        }
        if (mergedPageLabelNums.length > 0) {
            finalDstCat.entries.push({
                key: cosName("PageLabels"),
                value: merged.cos.allocateObject(cosDict({ Nums: cosArray(mergedPageLabelNums) })),
            });
        }
    }
    const bytes = yield* merged.saveSteps();
    outputBytes += bytes.byteLength;
    if (outputBytes > (limits.maxOutputBytes ?? Infinity)) throw new RangeError("Output byte limit exceeded");
    files.set(destPath, bytes);
    return { exitCode: 0, stdout: "", stderr: warnings };
}
export async function runPdfuniteCli(argv: readonly string[], files: Map<string, Uint8Array>, signal?: AbortSignal, options: PdfuniteCommandsOptions = {}): Promise<{
    exitCode: number;
    stdout: string;
    stderr: string;
}> {
    try { return await drainSteps(runPdfuniteCliSteps(argv, files, signal, options), signal); }
    catch (error) {
      signal?.throwIfAborted();
      if (error instanceof PdfError && error.code === "E_CAPABILITY") return { exitCode: 255, stdout: "", stderr: `pdfunite: ${error.message}\n` };
      throw error;
    }
}

export function createPdfuniteCommand(options: PdfuniteCommandsOptions = {}): CommandDefinition {
  const limits = resolveLimits(options);
  return Object.freeze({
    name: "pdfunite",
    runtimeIdentity: commandRuntimeIdentity,
    description: "Merge multiple PDF documents into a single PDF via @poe-code/pdf-ast",
    async execute(context: CommandContext) {
      const operation = createOutputOperation(context, { write: async () => {} });
      let failed = false;
      try { return await executeRetainedUnite(context, getCommandArguments(context).args, limits, operation.signal); }
      catch (error) { failed = true; throw error; }
      finally { await operation.close().catch(error => { if (!failed) throw error; }); }
    }
  });
}
export const pdfuniteCommand = createPdfuniteCommand();
export function createPdfuniteCommands(options: PdfuniteCommandsOptions = {}): readonly CommandDefinition[] {
  return Object.freeze([createPdfuniteCommand(options)]);
}
export function pdfuniteCommands(options: PdfuniteCommandsOptions = {}): VirtualShellPlugin {
  const commands = createPdfuniteCommands(options);
  return { name: "pdfunite", setup(host) {
    for (const command of commands) host.commands.register(command, { replace: options.replace ?? false });
  } };
}
