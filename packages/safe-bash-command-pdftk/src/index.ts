import { askPdftk, bufferedPdftkAnswers, confirmPdftkOverwrite, drainPdftkSteps, PdftkInteractionError, PdftkStdin, pdftkProgress } from "./interaction.js";
import type { PdftkArguments } from "./arguments.js";
import { radioExportSteps } from "./radio-export.js";
import { fdfString } from "./fdf-string.js";
import { fieldReportSteps } from "./field-report.js";
import { assembleStructure, type StructurePage } from "./assembly-structure.js";
import { compareAttachmentPaths } from "./attachment-order.js";
import { decodePdftkEntities, encodePdftkCharacter, hexToBytes } from "./info-text.js";
import { formatBurstFilename } from "./burst-filename.js";
import { executeRetainedPdftk } from "./retained.js";
import { parsePdftkArgumentsSteps } from "./arguments.js";
import { InputByteBudget } from "safe-bash-contracts/io";
import {
  commandRuntimeIdentity,
  getCommandArguments,
  type CommandContext,
  type CommandDefinition,
} from "safe-bash-contracts/command";
import { writeBytes } from "safe-bash-contracts/io";
import { createOutputOperation } from "safe-bash-contracts/output";
import type { VirtualShellPlugin } from "safe-bash-contracts/plugin";
import {
  PdfDocument,
  PdfMemoryBudget,
  PdfError,
  PdfPasswordError,
  cosArray,
  cosRef,
  cosDict,
  cosHexString,
  cosName,
  cosNumber,
  cosStream,
  cosString,
  decodePdfString,
  dictDelete,
  dictGet,
  dictSet,
  flattenDocumentFormFields,
  getDocumentFormFields,
  parseFormDataBytes,
  resolveDestinationPageIndex,
  serializeCosNodeBytes,
  setDocumentFormField,
  type PdfCosDict,
  type PdfCosNode,
  type PdfCosRef,
} from "@poe-code/pdf-ast";

export interface PdftkLimits {
  readonly maxMemoryBytes?: number;
  readonly maxInputBytes: number;
}

export interface PdftkCommandOptions {
  readonly limits?: Partial<PdftkLimits>;
  readonly replace?: boolean;
}

export interface PdftkCliOptions {
  /** Newline-delimited prompt answers. PDF/data stdin remains files.get("-"). */
  readonly stdin?: string;
  readonly limits?: Pick<PdftkLimits, "maxMemoryBytes">;
  readonly memoryBudget?: Pick<PdfMemoryBudget, "reserve">;
}

export interface PdftkCliResult {
  readonly exitCode: number;
  readonly stdout: string;
  readonly stderr: string;
  readonly stdoutBytes?: Uint8Array | undefined;
}


interface RotationSpec {
  readonly kind: "absolute" | "relative";
  readonly degrees: number;
}

function parseRotationSuffix(raw: string): { rest: string; rotation?: RotationSpec | undefined } {
  const lower = raw.toLowerCase();
  const wordRotations: Array<[string, RotationSpec]> = [
    ["north", { kind: "absolute", degrees: 0 }],
    ["east", { kind: "absolute", degrees: 90 }],
    ["south", { kind: "absolute", degrees: 180 }],
    ["west", { kind: "absolute", degrees: 270 }],
    ["right", { kind: "relative", degrees: 90 }],
    ["left", { kind: "relative", degrees: -90 }],
    ["down", { kind: "relative", degrees: 180 }],
  ];
  for (const [word, spec] of wordRotations) {
    if (lower.endsWith(word) && raw.length >= word.length) {
      return { rest: raw.slice(0, -word.length), rotation: spec };
    }
  }
  if (lower === "end" || lower === "rend" || lower.endsWith("-end") || lower.endsWith("-rend") || lower.endsWith("~end") || lower.endsWith("~rend") || lower.endsWith("odd") || lower.endsWith("even")) {
    return { rest: raw };
  }
  const lastChar = raw[raw.length - 1];
  if (lastChar) {
    const singleMap: Record<string, RotationSpec> = {
      N: { kind: "absolute", degrees: 0 },
      E: { kind: "absolute", degrees: 90 },
      S: { kind: "absolute", degrees: 180 },
      W: { kind: "absolute", degrees: 270 },
      R: { kind: "relative", degrees: 90 },
      L: { kind: "relative", degrees: -90 },
      D: { kind: "relative", degrees: 180 },
    };
    const spec = singleMap[lastChar.toUpperCase()];
    if (spec) {
      return { rest: raw.slice(0, -1), rotation: spec };
    }
  }
  return { rest: raw };
}

class PdftkPageRangeError extends Error {}

function resolvePageEndpoint(endpoint: string, totalPages: number, token: string, bound: "start" | "end"): number {
  const lower = endpoint.toLowerCase();
  if (lower === "end") return totalPages;
  if (lower === "rend") return 1;
  const reverse = lower.startsWith("r");
  const digits = reverse ? lower.slice(1) : lower;
  for (const char of digits) {
    if (char < "0" || char > "9") throw new PdftkPageRangeError(`Error: Invalid page range: ${token}\n`);
  }
  const page = Number(digits);
  if (!Number.isSafeInteger(page) || page < 1) throw new PdftkPageRangeError(`Error: Invalid page range: ${token}\n`);
  if (page > totalPages) {
    throw new PdftkPageRangeError(`Error: Range ${bound} page number exceeds size of PDF\n   here: ${endpoint}\n   input PDF has: ${totalPages} pages.\n   Exiting.\nErrors encountered.  No output created.\nDone.  Input errors, so no output created.\n`);
  }
  return reverse ? totalPages - page + 1 : page;
}

export interface ExpandedPageSelection {
  readonly handle: string;
  readonly pageNumber: number;
  readonly rotation?: RotationSpec | undefined;
}

export function parsePdftkRangeToken(token: string, handles: ReadonlyMap<string, { readonly pageCount: number }>, defaultHandle: string): ExpandedPageSelection[] {
  return Array.from(iteratePdftkRangeToken(token, handles, defaultHandle));
}

export function* iteratePdftkRangeToken(
  token: string,
  handles: ReadonlyMap<string, { readonly pageCount: number }>,
  defaultHandle: string
): Generator<ExpandedPageSelection> {
  let work = token.trim();
  let handle = defaultHandle;

  const sortedHandleKeys = [...handles.keys()].sort((a, b) => b.length - a.length);
  for (const hKey of sortedHandleKeys) {
    if (hKey && work.startsWith(hKey)) {
      const after = work.slice(hKey.length);
      const afterLower = after.toLowerCase();
      const withoutQualifier = afterLower.endsWith("even") ? after.slice(0, -4)
        : afterLower.endsWith("odd") ? after.slice(0, -3) : after;
      const rotationOnly = parseRotationSuffix(withoutQualifier);
      if (
        after.length === 0 ||
        after.startsWith("~") ||
        (after[0]! >= "0" && after[0]! <= "9") ||
        afterLower.startsWith("end") ||
        afterLower.startsWith("r") ||
        afterLower.startsWith("even") ||
        afterLower.startsWith("odd") ||
        (rotationOnly.rotation !== undefined && rotationOnly.rest.length === 0)
      ) {
        handle = hKey;
        work = after;
        break;
      }
    }
  }

  const doc = handles.get(handle);
  const totalPages = Math.max(1, doc?.pageCount ?? 1);

  let qualifier: "even" | "odd" | undefined;
  if (work.toLowerCase().endsWith("even")) {
    qualifier = "even";
    work = work.slice(0, -4);
  } else if (work.toLowerCase().endsWith("odd")) {
    qualifier = "odd";
    work = work.slice(0, -3);
  }

  const { rest: afterRot, rotation } = parseRotationSuffix(work);
  work = afterRot;

  if (work.toLowerCase().endsWith("even")) {
    if (qualifier) throw new PdftkPageRangeError(`Error: Invalid page range: ${token}\n`);
    qualifier = "even";
    work = work.slice(0, -4);
  } else if (work.toLowerCase().endsWith("odd")) {
    if (qualifier) throw new PdftkPageRangeError(`Error: Invalid page range: ${token}\n`);
    qualifier = "odd";
    work = work.slice(0, -3);
  }

  let excludedStart = 0;
  let excludedEnd = 0;
  const exclusionIndex = work.indexOf("~");
  if (exclusionIndex !== -1) {
    const excluded = work.slice(exclusionIndex + 1);
    work = work.slice(0, exclusionIndex);
    const dashIndex = excluded.indexOf("-");
    const first = resolvePageEndpoint(dashIndex === -1 ? excluded : excluded.slice(0, dashIndex), totalPages, token, "start");
    const last = dashIndex === -1 ? first : resolvePageEndpoint(excluded.slice(dashIndex + 1), totalPages, token, "end");
    excludedStart = Math.min(first, last);
    excludedEnd = Math.max(first, last);
  }

  let startPage = 1;
  let endPage = totalPages;
  if (work.length > 0) {
    const dashIdx = work.indexOf("-");
    if (dashIdx === -1) {
      startPage = resolvePageEndpoint(work, totalPages, token, "start");
      endPage = startPage;
    } else {
      startPage = resolvePageEndpoint(work.slice(0, dashIdx), totalPages, token, "start");
      endPage = resolvePageEndpoint(work.slice(dashIdx + 1), totalPages, token, "end");
    }
  }

  const step = startPage <= endPage ? 1 : -1;
  for (let pageNumber = startPage; step > 0 ? pageNumber <= endPage : pageNumber >= endPage; pageNumber += step) {
    if (pageNumber >= excludedStart && pageNumber <= excludedEnd) continue;
    if (qualifier === "even" && pageNumber % 2 !== 0 || qualifier === "odd" && pageNumber % 2 !== 1) continue;
    yield { handle, pageNumber, rotation };
  }
}

function encodePdftkText(str: string, utf8: boolean): string {
  if (utf8) return str;
  let out = "";
  for (const ch of str) {
    out += encodePdftkCharacter(ch);
  }
  return out;
}

function formatDumpDataFields(doc: PdfDocument, utf8 = true, memoryBudget?: PdfMemoryBudget): string {
  const steps = fieldReportSteps(doc.cos.rootRef!, utf8, 128, memoryBudget);
  let output = "", resolved: PdfCosNode | undefined;
  try {
    for (;;) {
      const next = steps.next(resolved); if (next.done) return output;
      resolved = undefined;
      if (typeof next.value === "string") output += next.value;
      else resolved = doc.cos.resolve(next.value);
    }
  } finally { steps.return(); }
}

function formatDumpDataAnnots(doc: PdfDocument, utf8 = false): string {
  const lines: string[] = [];
  lines.push(`NumberOfPages: ${doc.pageCount}`);

  for (let p = 0; p < doc.pageCount; p++) {
    const pageDict = doc.getPage(p).pageDict;
    const annotsArr = doc.cos.resolveArray(dictGet(pageDict, "Annots"));
    if (!annotsArr) continue;
    for (const item of annotsArr.items) {
      const annotDict = doc.cos.resolveDict(item);
      if (!annotDict) continue;
      const subNode = doc.cos.resolve(dictGet(annotDict, "Subtype"));
      const subtype = subNode?.kind === "name" ? subNode.decoded : "Annot";
      const rectArr = doc.cos.resolveArray(dictGet(annotDict, "Rect"));
      const rectNums = rectArr
        ? rectArr.items.map(it => {
            const r = doc.cos.resolve(it);
            return r?.kind === "number" ? r.value : 0;
          })
        : [0, 0, 0, 0];
      lines.push("---");
      lines.push(`AnnotSubtype: ${subtype}`);
      lines.push(`AnnotRect: ${rectNums.slice(0, 4).map(number => Number.isInteger(number) ? number.toFixed(1) : String(number)).join(" ")}`);
      lines.push(`AnnotPageNumber: ${p + 1}`);

      const emitActionChain = (aNode: PdfCosNode | undefined, visited = new Set<number>()) => {
        if (!aNode) return;
        if (aNode.kind === "ref") {
          if (visited.has(aNode.objectNumber)) return;
          visited.add(aNode.objectNumber);
        }
        const aArr = doc.cos.resolveArray(aNode);
        if (aArr) {
          for (const item of aArr.items) emitActionChain(item, visited);
          return;
        }
        const actionDict = doc.cos.resolveDict(aNode);
        if (!actionDict) return;
        const sNode = doc.cos.resolve(dictGet(actionDict, "S"));
        const sType = sNode?.kind === "name" ? sNode.decoded : "";
        if (sType === "URI") {
          lines.push("AnnotActionSubtype: URI");
          const uriNode = doc.cos.resolve(dictGet(actionDict, "URI"));
          if (uriNode?.kind === "string") {
            lines.push(`AnnotActionURI: ${encodePdftkText(decodePdfString(uriNode), utf8)}`);
          }
        }
        emitActionChain(dictGet(actionDict, "Next"), visited);
      };

      const rawA = dictGet(annotDict, "A");
      if (rawA) {
        emitActionChain(rawA);
      }
    }
  }

  return lines.join("\n") + "\n";
}

function copyPrimaryMetadata(srcDoc: PdfDocument, dstDoc: PdfDocument): void {
  const meta = srcDoc.getMetadata();
  if (meta.title) dstDoc.setTitle(meta.title);
  if (meta.author) dstDoc.setAuthor(meta.author);
  if (meta.subject) dstDoc.setSubject(meta.subject);
  if (meta.keywords) dstDoc.setKeywords(meta.keywords);
  if (meta.creator) dstDoc.setCreator(meta.creator);
  if (meta.producer) dstDoc.setProducer(meta.producer);
}

const PAGE_LABEL_STYLE_TO_PDF: Record<string, string> = {
  DecimalArabicNumerals: "D",
  UppercaseRomanNumerals: "R",
  LowercaseRomanNumerals: "r",
  UppercaseLetters: "A",
  LowercaseLetters: "a",
};

const PDF_TO_PAGE_LABEL_STYLE: Record<string, string> = {
  D: "DecimalArabicNumerals",
  R: "UppercaseRomanNumerals",
  r: "LowercaseRomanNumerals",
  A: "UppercaseLetters",
  a: "LowercaseLetters",
};

function collectOutlineBookmarks(
  doc: PdfDocument,
  firstNode: PdfCosNode | undefined,
  level: number,
  out: Array<{ title: string; level: number; pageNumber: number }>,
  visited = new Set<number>()
): void {
  let curr = firstNode;
  while (curr) {
    if (curr.kind === "ref") {
      if (visited.has(curr.objectNumber)) break;
      visited.add(curr.objectNumber);
    }
    const dict = doc.cos.resolveDict(curr);
    if (!dict) break;
    const titleNode = doc.cos.resolve(dictGet(dict, "Title"));
    const title =
      titleNode?.kind === "string"
        ? decodePdfString(titleNode)
        : titleNode?.kind === "name"
          ? titleNode.decoded
          : "";
    const resolvedIdx = resolveDestinationPageIndex(doc, dictGet(dict, "Dest") ?? dictGet(dict, "A"));
    const pageNumber = resolvedIdx !== undefined ? resolvedIdx + 1 : 0;
    if (title) {
      out.push({ title, level, pageNumber });
    }
    const childFirst = dictGet(dict, "First");
    if (childFirst) {
      collectOutlineBookmarks(doc, childFirst, level + 1, out, visited);
    }
    curr = dictGet(dict, "Next");
  }
}

function collectNameTreePairs(
  doc: PdfDocument,
  nodeOrRef: PdfCosNode | undefined,
  out: Array<{ name: string; value: PdfCosNode }>,
  visited = new Set<number>()
): void {
  if (!nodeOrRef) return;
  if (nodeOrRef.kind === "ref") {
    if (visited.has(nodeOrRef.objectNumber)) return;
    visited.add(nodeOrRef.objectNumber);
  }
  const dict = doc.cos.resolveDict(nodeOrRef);
  if (!dict) return;
  const namesArr = doc.cos.resolveArray(dictGet(dict, "Names"));
  if (namesArr) {
    for (let i = 0; i + 1 < namesArr.items.length; i += 2) {
      const k = doc.cos.resolve(namesArr.items[i]);
      const v = namesArr.items[i + 1]!;
      const name = k?.kind === "string" ? decodePdfString(k) : "attachment.bin";
      out.push({ name, value: v });
    }
  }
  const kidsArr = doc.cos.resolveArray(dictGet(dict, "Kids"));
  if (kidsArr) {
    for (const kid of kidsArr.items) {
      collectNameTreePairs(doc, kid, out, visited);
    }
  }
}

function collectNumberTreePairs(
  doc: PdfDocument,
  nodeOrRef: PdfCosNode | undefined,
  out: Array<{ num: number; value: PdfCosNode }>,
  visited = new Set<number>()
): void {
  if (!nodeOrRef) return;
  if (nodeOrRef.kind === "ref") {
    if (visited.has(nodeOrRef.objectNumber)) return;
    visited.add(nodeOrRef.objectNumber);
  }
  const dict = doc.cos.resolveDict(nodeOrRef);
  if (!dict) return;
  const numsArr = doc.cos.resolveArray(dictGet(dict, "Nums"));
  if (numsArr) {
    for (let i = 0; i + 1 < numsArr.items.length; i += 2) {
      const k = doc.cos.resolve(numsArr.items[i]);
      const v = numsArr.items[i + 1]!;
      if (k?.kind === "number") {
        out.push({ num: k.value, value: v });
      }
    }
  }
  const kidsArr = doc.cos.resolveArray(dictGet(dict, "Kids"));
  if (kidsArr) {
    for (const kid of kidsArr.items) {
      collectNumberTreePairs(doc, kid, out, visited);
    }
  }
}

function bytesToHexLower(bytes: Uint8Array): string {
  let hex = "";
  for (const b of bytes) {
    hex += b.toString(16).padStart(2, "0");
  }
  return hex;
}

function formatDumpData(doc: PdfDocument, utf8 = true): string {
  const meta = doc.getMetadata();
  const lines: string[] = [];
  const emittedKeys = new Set<string>();
  const infoEntries: Array<[string, string | undefined]> = [
    ["Title", meta.title],
    ["Author", meta.author],
    ["Subject", meta.subject],
    ["Keywords", meta.keywords],
    ["Creator", meta.creator],
    ["Producer", meta.producer],
  ];
  for (const [key, val] of infoEntries) {
    if (val !== undefined && val !== "") {
      emittedKeys.add(key);
      lines.push(
        "InfoBegin",
        `InfoKey: ${encodePdftkText(key, utf8)}`,
        `InfoValue: ${encodePdftkText(val, utf8)}`
      );
    }
  }
  if (doc.cos.infoRef) {
    const infoDict = doc.cos.resolveDict(doc.cos.infoRef);
    if (infoDict) {
      for (const entry of infoDict.entries) {
        const k = entry.key.decoded;
        if (emittedKeys.has(k)) continue;
        const r = doc.cos.resolve(entry.value);
        if (r?.kind === "string") {
          const val = decodePdfString(r);
          if (val) {
            emittedKeys.add(k);
            lines.push(
              "InfoBegin",
              `InfoKey: ${encodePdftkText(k, utf8)}`,
              `InfoValue: ${encodePdftkText(val, utf8)}`
            );
          }
        }
      }
    }
  }
  const id0Node = doc.cos.idArray?.items[0] ? doc.cos.resolve(doc.cos.idArray.items[0]) : undefined;
  const id1Node = doc.cos.idArray?.items[1] ? doc.cos.resolve(doc.cos.idArray.items[1]) : undefined;
  const id0Hex = id0Node?.kind === "string" ? bytesToHexLower(id0Node.bytes) : "00000000000000000000000000000000";
  const id1Hex = id1Node?.kind === "string" ? bytesToHexLower(id1Node.bytes) : "00000000000000000000000000000000";
  lines.push(`PdfID0: ${id0Hex}`);
  lines.push(`PdfID1: ${id1Hex}`);
  lines.push(`NumberOfPages: ${doc.pageCount}`);

  const catalog = doc.cos.resolveDict(doc.cos.rootRef);
  const outlinesDict = catalog ? doc.cos.resolveDict(dictGet(catalog, "Outlines")) : undefined;
  if (outlinesDict) {
    const bookmarks: Array<{ title: string; level: number; pageNumber: number }> = [];
    collectOutlineBookmarks(doc, dictGet(outlinesDict, "First"), 1, bookmarks);
    for (const bm of bookmarks) {
      lines.push(
        "BookmarkBegin",
        `BookmarkTitle: ${encodePdftkText(bm.title, utf8)}`,
        `BookmarkLevel: ${bm.level}`,
        `BookmarkPageNumber: ${bm.pageNumber}`
      );
    }
  }

  for (let i = 0; i < doc.pageCount; i++) {
    const page = doc.getPage(i);
    const { width, height } = page.getSize();
    const rot = page.getRotation();
    const mbArr = doc.cos.resolveArray(dictGet(page.pageDict, "MediaBox"));
    const dimensions = [width, height].map(value => Number(value.toFixed(3))).join(" ");
    let mbRectStr = `0 0 ${dimensions}`;
    if (mbArr && mbArr.items.length >= 4) {
      const mbNums = mbArr.items.slice(0, 4).map(item => {
        const r = doc.cos.resolve(item);
        return r?.kind === "number" ? r.value : 0;
      });
      mbRectStr = mbNums.map(value => Number(value.toFixed(3))).join(" ");
    }
    lines.push(
      "PageMediaBegin",
      `PageMediaNumber: ${i + 1}`,
      `PageMediaRotation: ${rot}`,
      `PageMediaRect: ${mbRectStr}`,
      `PageMediaDimensions: ${dimensions}`
    );
    const cbArr = doc.cos.resolveArray(dictGet(page.pageDict, "CropBox"));
    if (cbArr && cbArr.items.length >= 4) {
      const nums = cbArr.items.slice(0, 4).map(item => {
        const r = doc.cos.resolve(item);
        return r?.kind === "number" ? r.value : 0;
      });
      lines.push(`PageMediaCropBox: ${nums[0]} ${nums[1]} ${nums[2]} ${nums[3]}`);
      lines.push(`PageMediaCropRect: ${nums[0]} ${nums[1]} ${nums[2]} ${nums[3]}`);
    }
  }

  const pageLabelsPairs: Array<{ num: number; value: PdfCosNode }> = [];
  if (catalog) {
    collectNumberTreePairs(doc, dictGet(catalog, "PageLabels"), pageLabelsPairs);
  }
  for (const pair of pageLabelsPairs) {
    const lblDict = doc.cos.resolveDict(pair.value);
    if (lblDict) {
      const newIndex = Math.max(1, pair.num + 1);
      const stNode = doc.cos.resolve(dictGet(lblDict, "St"));
      const startNum = stNode?.kind === "number" ? stNode.value : 1;
      const pNode = doc.cos.resolve(dictGet(lblDict, "P"));
      const prefix = pNode?.kind === "string" ? decodePdfString(pNode) : undefined;
      const sNode = doc.cos.resolve(dictGet(lblDict, "S"));
      const styleCode = sNode?.kind === "name" ? sNode.decoded : "";
      const numStyle = PDF_TO_PAGE_LABEL_STYLE[styleCode] ?? "NoNumber";
      lines.push(
        "PageLabelBegin",
        `PageLabelNewIndex: ${newIndex}`,
        `PageLabelStart: ${startNum}`
      );
      if (prefix !== undefined && prefix !== "") {
        lines.push(`PageLabelPrefix: ${encodePdftkText(prefix, utf8)}`);
      }
      lines.push(`PageLabelNumStyle: ${numStyle}`);
    }
  }

  return lines.join("\n") + "\n";
}

function formatGenerateFdf(doc: PdfDocument): string {
  const fields = getDocumentFormFields(doc.cos);
  const byFullName = new Map(fields.map(f => [f.name, f]));
  const formatFieldVal = (fullName: string, dict: PdfCosDict): string => {
    const steps = radioExportSteps(dict, 128);
    let step = steps.next();
    while (!step.done) step = steps.next(doc.cos.resolve(step.value));
    if (step.value !== undefined) return Array.from(fdfString(step.value)).join("");
    const f = byFullName.get(fullName);
    if (f) {
      if (typeof f.value === "boolean") {
        const onState = f.stateValue ?? (f.options ?? []).find(o => o !== "Off") ?? "Yes";
        return new TextDecoder().decode(serializeCosNodeBytes(cosName(f.value ? onState : "Off")));
      }
      if (f.selectedValues && f.selectedValues.length > 1) {
        return `[ ${f.selectedValues.map(sv => Array.from(fdfString(sv)).join("")).join(" ")} ]`;
      }
      return Array.from(fdfString(String(f.value ?? ""))).join("");
    }
    const vNode = doc.cos.resolve(dictGet(dict, "V"));
    if (vNode?.kind === "name") return new TextDecoder().decode(serializeCosNodeBytes(vNode));
    if (vNode?.kind === "string") return Array.from(fdfString(decodePdfString(vNode))).join("");
    return "()";
  };

  const serializeCosFieldNode = (nodeOrRef: PdfCosNode, prefix: string): string | undefined => {
    const dict = doc.cos.resolveDict(nodeOrRef);
    if (!dict) return undefined;
    const tNode = doc.cos.resolve(dictGet(dict, "T"));
    const partialName = tNode?.kind === "string" ? decodePdfString(tNode) : "";
    const fullName = prefix && partialName ? `${prefix}.${partialName}` : partialName || prefix;
    const kidsArr = doc.cos.resolveArray(dictGet(dict, "Kids"));
    const namedKids: string[] = [];
    if (kidsArr) {
      for (const k of kidsArr.items) {
        const kDict = doc.cos.resolveDict(k);
        if (kDict && dictGet(kDict, "T")) {
          const serializedKid = serializeCosFieldNode(k, fullName);
          if (serializedKid) namedKids.push(serializedKid);
        }
      }
    }
    if (namedKids.length > 0) {
      return `<< /T ${Array.from(fdfString(partialName || fullName)).join("")} /Kids [ ${namedKids.join(" ")} ] >>`;
    }
    if (!partialName && !fullName) return undefined;
    return `<< /T ${Array.from(fdfString(partialName || fullName)).join("")} /V ${formatFieldVal(fullName, dict)} >>`;
  };

  const entries: string[] = [];
  const catalog = doc.cos.resolveDict(doc.cos.rootRef);
  const acroForm = catalog ? doc.cos.resolveDict(dictGet(catalog, "AcroForm")) : undefined;
  const fieldsArr = acroForm ? doc.cos.resolveArray(dictGet(acroForm, "Fields")) : undefined;
  if (fieldsArr && fieldsArr.items.length > 0) {
    for (const item of fieldsArr.items) {
      const s = serializeCosFieldNode(item, "");
      if (s) entries.push(s);
    }
  } else {
    for (const f of fields) {
      entries.push(`<< /T ${Array.from(fdfString(f.name)).join("")} /V ${formatFieldVal(f.name, cosDict({}))} >>`);
    }
  }

  return `%FDF-1.2
1 0 obj
<< /FDF << /Fields [
${entries.map(e => "  " + e).join("\n")}
] >> >>
endobj
trailer
<< /Root 1 0 R >>
%%EOF
`;
}

function setDocumentBookmarks(
  doc: PdfDocument,
  bookmarks: ReadonlyArray<{ title: string; level: number; pageNumber: number }>
): void {
  if (bookmarks.length === 0 || doc.pageCount === 0) return;
  const catalog = doc.cos.resolveDict(doc.cos.rootRef);
  if (!catalog) return;
  const outlinesDict = cosDict({ Type: cosName("Outlines") });
  const outlinesRef = doc.cos.allocateObject(outlinesDict);
  dictSet(catalog, "Outlines", outlinesRef);

  interface OutlineParentState {
    ref: ReturnType<typeof doc.cos.allocateObject>;
    dict: PdfCosDict;
    children: Array<{ ref: ReturnType<typeof doc.cos.allocateObject>; dict: PdfCosDict }>;
  }
  const stack: OutlineParentState[] = [{ ref: outlinesRef, dict: outlinesDict, children: [] }];

  for (const bm of bookmarks) {
    const targetLevel = Math.max(1, bm.level);
    while (stack.length > targetLevel) {
      stack.pop();
    }
    while (stack.length < targetLevel) {
      const top = stack[stack.length - 1]!;
      const lastChild = top.children[top.children.length - 1];
      if (lastChild) {
        stack.push({ ref: lastChild.ref, dict: lastChild.dict, children: [] });
      } else {
        break;
      }
    }
    const parentState = stack[stack.length - 1]!;
    const itemDict = cosDict({ Title: cosString(bm.title), Parent: parentState.ref });
    if (bm.pageNumber !== 0) {
      const pageIdx = Math.max(0, Math.min(doc.pageCount - 1, bm.pageNumber - 1));
      dictSet(itemDict, "Dest", cosArray([doc.getPage(pageIdx).ref, cosName("XYZ"), { kind: "null" }, { kind: "null" }, { kind: "null" }]));
    }
    const itemRef = doc.cos.allocateObject(itemDict);
    const prevSibling = parentState.children[parentState.children.length - 1];
    if (prevSibling) {
      dictSet(prevSibling.dict, "Next", itemRef);
      dictSet(itemDict, "Prev", prevSibling.ref);
    } else {
      dictSet(parentState.dict, "First", itemRef);
    }
    dictSet(parentState.dict, "Last", itemRef);
    parentState.children.push({ ref: itemRef, dict: itemDict });
    dictSet(parentState.dict, "Count", cosNumber(parentState.children.length));
  }
}

function applyUpdateInfoText(doc: PdfDocument, text: string, utf8: boolean): void {
  const lines = text.replaceAll("\r\n", "\n").split("\n");
  let mode: "none" | "info" | "bookmark" | "pagelabel" | "pagemedia" = "none";
  let curKey = "";
  let bmTitle = "";
  let bmLevel: number | undefined;
  let bmPage: number | undefined;
  const bookmarks: Array<{ title: string; level: number; pageNumber: number }> = [];

  let plNewIndex: number | undefined;
  let plStart: number | undefined;
  let plPrefix = "";
  let plStyle = "";
  const pageLabels = new Map<number, { start: number; prefix: string; style: string }>();

  let pmNumber = 0;
  let pmRotation: number | undefined;
  let pmMediaRect: [number, number, number, number] | undefined;
  let pmDimensions: [number, number] | undefined;
  let pmCropBox: [number, number, number, number] | undefined;
  const pageRotations = new Map<number, number>();
  const pageMediaRects = new Map<number, [number, number, number, number]>();
  const pageDimensions = new Map<number, [number, number]>();
  const pageCropBoxes = new Map<number, [number, number, number, number]>();
  let pdfId0Hex: string | undefined;
  let pdfId1Hex: string | undefined;

  const flushStanza = () => {
    if (mode === "bookmark" && bmTitle && bmLevel !== undefined && bmLevel > 0 && bmPage !== undefined && bmPage >= 0) {
      bookmarks.push({ title: bmTitle, level: bmLevel, pageNumber: bmPage });
    } else if (mode === "pagelabel" && plNewIndex !== undefined && plNewIndex > 0 && plStart !== undefined && plStart > 0 && (plStyle === "NoNumber" || Object.hasOwn(PAGE_LABEL_STYLE_TO_PDF, plStyle))) {
      pageLabels.set(plNewIndex - 1, {
        start: plStart,
        prefix: plPrefix,
        style: plStyle,
      });
    } else if (mode === "pagemedia" && pmNumber >= 1) {
      if (pmRotation !== undefined) pageRotations.set(pmNumber, pmRotation);
      if (pmMediaRect !== undefined) pageMediaRects.set(pmNumber, pmMediaRect);
      if (pmDimensions !== undefined) pageDimensions.set(pmNumber, pmDimensions);
      if (pmCropBox !== undefined) pageCropBoxes.set(pmNumber, pmCropBox);
    }
    bmTitle = "";
    bmLevel = undefined;
    bmPage = undefined;
    plNewIndex = undefined;
    plStart = undefined;
    plPrefix = "";
    plStyle = "";
    pmNumber = 0;
    pmRotation = undefined;
    pmMediaRect = undefined;
    pmDimensions = undefined;
    pmCropBox = undefined;
  };

  for (const raw of lines) {
    const line = raw.trim();
    if (line === "InfoBegin") {
      flushStanza();
      mode = "info";
      curKey = "";
    } else if (line === "BookmarkBegin") {
      flushStanza();
      mode = "bookmark";
    } else if (line === "PageLabelBegin") {
      flushStanza();
      mode = "pagelabel";
    } else if (line === "PageMediaBegin") {
      flushStanza();
      mode = "pagemedia";
    } else if (line.startsWith("PdfID0:")) {
      pdfId0Hex = line.slice("PdfID0:".length).trim();
    } else if (line.startsWith("PdfID1:")) {
      pdfId1Hex = line.slice("PdfID1:".length).trim();
    } else if (line.startsWith("InfoKey:")) {
      flushStanza();
      mode = "info";
      curKey = line.slice("InfoKey:".length).trim();
      if (!utf8) curKey = decodePdftkEntities(curKey);
    } else if (mode === "info" && line.startsWith("InfoValue:") && curKey) {
      const payload = raw.trimStart().slice("InfoValue:".length);
      const value = payload.startsWith(" ") ? payload.slice(1) : payload;
      const val = utf8 ? value : decodePdftkEntities(value);
      if (curKey === "Title") doc.setTitle(val);
      else if (curKey === "Author") doc.setAuthor(val);
      else if (curKey === "Subject") doc.setSubject(val);
      else if (curKey === "Keywords") doc.setKeywords(val);
      else if (curKey === "Creator") doc.setCreator(val);
      else if (curKey === "Producer") doc.setProducer(val);
      else {
        if (!doc.cos.infoRef) {
          doc.setTitle(doc.getMetadata().title ?? "");
        }
        const infoDict = doc.cos.infoRef ? doc.cos.resolveDict(doc.cos.infoRef) : undefined;
        if (infoDict) {
          dictSet(infoDict, curKey, cosString(val));
        }
      }
      mode = "none";
      curKey = "";
    } else if (mode === "bookmark" && line.startsWith("BookmarkTitle:")) {
      bmTitle = line.slice("BookmarkTitle:".length).trim();
      if (!utf8) bmTitle = decodePdftkEntities(bmTitle);
    } else if (mode === "bookmark" && line.startsWith("BookmarkLevel:")) {
      bmLevel = Number.parseInt(line.slice("BookmarkLevel:".length).trim(), 10);
    } else if (mode === "bookmark" && line.startsWith("BookmarkPageNumber:")) {
      bmPage = Number.parseInt(line.slice("BookmarkPageNumber:".length).trim(), 10);
    } else if (mode === "pagelabel" && line.startsWith("PageLabelNewIndex:")) {
      plNewIndex = Number.parseInt(line.slice("PageLabelNewIndex:".length).trim(), 10);
    } else if (mode === "pagelabel" && line.startsWith("PageLabelStart:")) {
      plStart = Number.parseInt(line.slice("PageLabelStart:".length).trim(), 10);
    } else if (mode === "pagelabel" && line.startsWith("PageLabelPrefix:")) {
      plPrefix = line.slice("PageLabelPrefix:".length).trim();
      if (!utf8) plPrefix = decodePdftkEntities(plPrefix);
    } else if (mode === "pagelabel" && line.startsWith("PageLabelNumStyle:")) {
      plStyle = line.slice("PageLabelNumStyle:".length).trim();
    } else if (mode === "pagemedia" && line.startsWith("PageMediaNumber:")) {
      pmNumber = Number.parseInt(line.slice("PageMediaNumber:".length).trim(), 10) || 0;
    } else if (mode === "pagemedia" && line.startsWith("PageMediaRotation:")) {
      pmRotation = Number.parseInt(line.slice("PageMediaRotation:".length).trim(), 10) || 0;
    } else if (mode === "pagemedia" && line.startsWith("PageMediaRect:")) {
      const parts = line.slice("PageMediaRect:".length).trim().split(" ").filter(Boolean).map(Number);
      if (parts.length >= 4 && parts.every(Number.isFinite)) {
        pmMediaRect = [parts[0]!, parts[1]!, parts[2]!, parts[3]!];
      }
    } else if (mode === "pagemedia" && line.startsWith("PageMediaDimensions:")) {
      const parts = line.slice("PageMediaDimensions:".length).trim().split(" ").filter(Boolean).map(Number);
      if (parts.length >= 2 && Number.isFinite(parts[0]) && Number.isFinite(parts[1])) {
        pmDimensions = [parts[0]!, parts[1]!];
      }
    } else if (
      mode === "pagemedia" &&
      (line.startsWith("PageMediaCropBox:") || line.startsWith("PageMediaCropRect:"))
    ) {
      const prefix = line.startsWith("PageMediaCropRect:") ? "PageMediaCropRect:" : "PageMediaCropBox:";
      const parts = line.slice(prefix.length).trim().split(" ").filter(Boolean).map(Number);
      if (parts.length >= 4 && parts.every(Number.isFinite)) {
        pmCropBox = [parts[0]!, parts[1]!, parts[2]!, parts[3]!];
      }
    }
  }
  flushStanza();

  if (pdfId0Hex !== undefined || pdfId1Hex !== undefined) {
    const existing0 =
      doc.cos.idArray?.items[0] && doc.cos.resolve(doc.cos.idArray.items[0])?.kind === "string"
        ? (doc.cos.resolve(doc.cos.idArray.items[0]) as { bytes: Uint8Array }).bytes
        : new Uint8Array(16);
    const existing1 =
      doc.cos.idArray?.items[1] && doc.cos.resolve(doc.cos.idArray.items[1])?.kind === "string"
        ? (doc.cos.resolve(doc.cos.idArray.items[1]) as { bytes: Uint8Array }).bytes
        : existing0;
    const b0 = pdfId0Hex !== undefined ? hexToBytes(pdfId0Hex) : existing0;
    const b1 = pdfId1Hex !== undefined ? hexToBytes(pdfId1Hex) : existing1;
    doc.cos.idArray = cosArray([cosHexString(b0), cosHexString(b1)]);
  }

  for (const [pageNum, rot] of pageRotations.entries()) {
    if (pageNum >= 1 && pageNum <= doc.pageCount) {
      doc.getPage(pageNum - 1).setRotation(normalizeQuarterTurn(rot));
    }
  }
  for (const [pageNum, [w, h]] of pageDimensions.entries()) {
    if (pageNum >= 1 && pageNum <= doc.pageCount) {
      dictSet(
        doc.getPage(pageNum - 1).pageDict,
        "MediaBox",
        cosArray([cosNumber(0), cosNumber(0), cosNumber(w), cosNumber(h)])
      );
    }
  }
  for (const [pageNum, [x0, y0, x1, y1]] of pageMediaRects.entries()) {
    if (pageNum >= 1 && pageNum <= doc.pageCount) {
      dictSet(
        doc.getPage(pageNum - 1).pageDict,
        "MediaBox",
        cosArray([cosNumber(x0), cosNumber(y0), cosNumber(x1), cosNumber(y1)])
      );
    }
  }
  for (const [pageNum, [x0, y0, x1, y1]] of pageCropBoxes.entries()) {
    if (pageNum >= 1 && pageNum <= doc.pageCount) {
      dictSet(
        doc.getPage(pageNum - 1).pageDict,
        "CropBox",
        cosArray([cosNumber(x0), cosNumber(y0), cosNumber(x1), cosNumber(y1)])
      );
    }
  }

  if (pageLabels.size > 0) {
    if (!pageLabels.has(0)) pageLabels.set(0, { start: 1, prefix: "", style: "DecimalArabicNumerals" });
    const catalog = doc.cos.resolveDict(doc.cos.rootRef);
    if (catalog) {
      const numsItems: PdfCosNode[] = [];
      for (const [index, pl] of [...pageLabels].sort(([a], [b]) => a - b)) {
        numsItems.push(cosNumber(index));
        const lblEntries: Record<string, PdfCosNode> = {
          St: cosNumber(pl.start),
        };
        if (pl.prefix) {
          lblEntries.P = cosString(pl.prefix);
        }
        const pdfStyle = PAGE_LABEL_STYLE_TO_PDF[pl.style];
        if (pdfStyle) {
          lblEntries.S = cosName(pdfStyle);
        }
        numsItems.push(cosDict(lblEntries));
      }
      const plDict = cosDict({ Nums: cosArray(numsItems) });
      dictSet(catalog, "PageLabels", doc.cos.allocateObject(plDict));
    }
  }

  setDocumentBookmarks(doc, bookmarks);
}

function attachFilesToDocument(
  doc: PdfDocument,
  filePaths: readonly string[],
  files: ReadonlyMap<string, Uint8Array>,
  toPageSpec?: string
): void {
  const catalog = doc.cos.resolveDict(doc.cos.rootRef);
  if (!catalog) return;
  const targetPageIdx =
    toPageSpec !== undefined && doc.pageCount > 0
      ? toPageSpec.toLowerCase() === "end"
        ? doc.pageCount - 1
        : Math.max(0, Math.min(doc.pageCount - 1, (Number.parseInt(toPageSpec, 10) || 1) - 1))
      : undefined;
  let namesArr: ReturnType<typeof cosArray> | undefined;
  const keys = new Set<string>();
  if (targetPageIdx === undefined) {
    let namesDict = doc.cos.resolveDict(dictGet(catalog, "Names"));
    if (!namesDict) {
      namesDict = cosDict({});
      dictSet(catalog, "Names", doc.cos.allocateObject(namesDict));
    }
    let efTree = doc.cos.resolveDict(dictGet(namesDict, "EmbeddedFiles"));
    if (!efTree) {
      efTree = cosDict({ Names: cosArray([]) });
      dictSet(namesDict, "EmbeddedFiles", doc.cos.allocateObject(efTree));
    }
    if (dictGet(efTree, "Kids")) {
      const pairs: PdfCosNode[] = [], pending: PdfCosNode[] = [efTree], visited = new Set<number>();
      while (pending.length) {
        const node = pending.pop()!;
        if (node.kind === "ref") { if (visited.has(node.objectNumber)) continue; visited.add(node.objectNumber); }
        const tree = doc.cos.resolveDict(node); if (!tree) continue;
        const names = doc.cos.resolveArray(dictGet(tree, "Names"));
        if (names) for (const item of names.items) pairs.push(item);
        const kids = doc.cos.resolveArray(dictGet(tree, "Kids"));
        if (kids) for (let i = kids.items.length - 1; i >= 0; i--) pending.push(kids.items[i]!);
      }
      dictDelete(efTree, "Kids"); dictDelete(efTree, "Limits");
      dictSet(efTree, "Names", cosArray(pairs));
    }
    namesArr = doc.cos.resolveArray(dictGet(efTree, "Names"));
    if (!namesArr) {
      namesArr = cosArray([]);
      dictSet(efTree, "Names", namesArr);
    }
  }

  if (namesArr) for (let i = 0; i + 1 < namesArr.items.length; i += 2) {
    const key = doc.cos.resolve(namesArr.items[i]);
    if (key?.kind === "string") keys.add(decodePdfString(key));
  }

  for (const fp of [...filePaths].sort(compareAttachmentPaths)) {
    const bytes = files.get(fp);
    if (!bytes) continue;
    const baseName = fp.slice(fp.lastIndexOf("/") + 1);
    const efStreamRef = doc.cos.allocateObject(
      cosStream(bytes, { memory: doc.cos.memory,
        dict: cosDict({ Type: cosName("EmbeddedFile") }),
        compress: true,
      })
    );
    const filespecRef = doc.cos.allocateObject(
      cosDict({
        Type: cosName("Filespec"),
        F: cosString(baseName),
        UF: cosString(baseName),
        EF: cosDict({ F: efStreamRef }),
      })
    );
    if (namesArr) {
      let key = baseName, suffix = 0;
      while (keys.has(key)) key = `${baseName}-${++suffix}`;
      keys.add(key);
      namesArr.items.push(cosString(key), filespecRef);
    }

    if (targetPageIdx !== undefined) {
      const pageDict = doc.getPage(targetPageIdx).pageDict;
      let annotsArr = doc.cos.resolveArray(dictGet(pageDict, "Annots"));
      if (!annotsArr) {
        annotsArr = cosArray([]);
        dictSet(pageDict, "Annots", annotsArr);
      }
      const annotRef = doc.cos.allocateObject(
        cosDict({
          Type: cosName("Annot"),
          Subtype: cosName("FileAttachment"),
          Name: cosName("PushPin"),
          Contents: cosString(baseName),
          FS: filespecRef,
          Rect: cosArray([cosNumber(20), cosNumber(20), cosNumber(40), cosNumber(40)]),
        })
      );
      annotsArr.items.push(annotRef);
    }
  }
}

function attachmentBasename(name: string): string {
  const leaf = name.split("/").at(-1)!.split("\\").at(-1)!;
  if (!leaf || leaf === "." || leaf === ".." || leaf.includes("\0")) {
    throw new Error("Invalid embedded attachment filename");
  }
  return leaf;
}

function unpackFilesFromDocument(
  doc: PdfDocument,
  outDir: string,
  files: Map<string, Uint8Array>,
  includePages = true
): void {
  const cleanDir = outDir.endsWith("/") ? outDir.slice(0, -1) : outDir;
  const writeSpecDict = (specDict: PdfCosDict, fallbackName = "attachment.bin") => {
    const ufNode = doc.cos.resolve(dictGet(specDict, "UF") ?? dictGet(specDict, "F"));
    const fileName = attachmentBasename(ufNode?.kind === "string" ? decodePdfString(ufNode) : fallbackName);
    const efDict = doc.cos.resolveDict(dictGet(specDict, "EF"));
    const fStream = efDict
      ? doc.cos.resolve(
          dictGet(efDict, "UF") ??
            dictGet(efDict, "F") ??
            dictGet(efDict, "DOS") ??
            dictGet(efDict, "Mac") ??
            dictGet(efDict, "Unix")
        )
      : undefined;
    if (fStream?.kind === "stream") {
      const decoded = doc.cos.decodeStream(fStream);
      const targetPath = cleanDir && cleanDir !== "." ? `${cleanDir}/${fileName}` : fileName;
      files.set(targetPath, decoded);
    }
  };

  const catalog = doc.cos.resolveDict(doc.cos.rootRef);
  if (catalog) {
    const namesDict = doc.cos.resolveDict(dictGet(catalog, "Names"));
    const efPairs: Array<{ name: string; value: PdfCosNode }> = [];
    if (namesDict) {
      collectNameTreePairs(doc, dictGet(namesDict, "EmbeddedFiles"), efPairs);
    }
    for (const pair of efPairs) {
      const specDict = doc.cos.resolveDict(pair.value);
      if (specDict) {
        writeSpecDict(specDict, pair.name);
      }
    }
    const rootAfArr = doc.cos.resolveArray(dictGet(catalog, "AF"));
    if (rootAfArr) {
      for (const item of rootAfArr.items) {
        const specDict = doc.cos.resolveDict(item);
        if (specDict) writeSpecDict(specDict);
      }
    }
  }

  if (!includePages) return;
  for (let p = 0; p < doc.pageCount; p++) {
    const pageAfArr = doc.cos.resolveArray(dictGet(doc.getPage(p).pageDict, "AF"));
    if (pageAfArr) {
      for (const item of pageAfArr.items) {
        const specDict = doc.cos.resolveDict(item);
        if (specDict) writeSpecDict(specDict);
      }
    }
    const annotsArr = doc.cos.resolveArray(dictGet(doc.getPage(p).pageDict, "Annots"));
    if (!annotsArr) continue;
    for (const item of annotsArr.items) {
      const annotDict = doc.cos.resolveDict(item);
      if (!annotDict) continue;
      const subNode = doc.cos.resolve(dictGet(annotDict, "Subtype"));
      if (subNode?.kind === "name" && subNode.decoded === "FileAttachment") {
        const specDict = doc.cos.resolveDict(dictGet(annotDict, "FS"));
        if (specDict) writeSpecDict(specDict);
      }
    }
  }
}


function cloneCosSubgraphInto(
  srcDoc: PdfDocument,
  dstDoc: PdfDocument,
  node: PdfCosNode | undefined,
  memo = new Map<number, PdfCosRef>()
): PdfCosNode | undefined {
  if (!node) return undefined;
  if (node.kind === "ref") {
    const cached = memo.get(node.objectNumber);
    if (cached) return cached;
    const placeholder = dstDoc.cos.allocateObject(cosDict({}));
    memo.set(node.objectNumber, placeholder);
    const resolved = srcDoc.cos.resolve(node);
    const cloned = cloneCosSubgraphInto(srcDoc, dstDoc, resolved, memo);
    if (cloned) {
      dstDoc.cos.objects.set(placeholder.objectNumber, {
        objectNumber: placeholder.objectNumber,
        generationNumber: 0,
        value: cloned,
      });
    }
    return placeholder;
  }
  if (node.kind === "array") {
    return cosArray(node.items.map(it => cloneCosSubgraphInto(srcDoc, dstDoc, it, memo)!).filter(Boolean));
  }
  if (node.kind === "dict") {
    const next = cosDict({});
    for (const entry of node.entries) {
      if (entry.key.decoded === "Parent") continue;
      const clonedVal = cloneCosSubgraphInto(srcDoc, dstDoc, entry.value, memo);
      if (clonedVal) dictSet(next, entry.key.decoded, clonedVal);
    }
    return next;
  }
  if (node.kind === "stream") {
    const clonedDict = cloneCosSubgraphInto(srcDoc, dstDoc, node.dict, memo) as PdfCosDict;
    return {
      kind: "stream",
      dict: clonedDict,
      rawBytes: new Uint8Array(node.rawBytes),
    };
  }
  return node;
}

function isPdfNameBodyChar(ch: string): boolean {
  const code = ch.charCodeAt(0);
  return (
    (code >= 48 && code <= 57) ||
    (code >= 65 && code <= 90) ||
    (code >= 97 && code <= 122) ||
    ch === "_" ||
    ch === "." ||
    ch === "+" ||
    ch === "-"
  );
}

function bytesToIso88591(bytes: Uint8Array): string {
  let out = "";
  for (let i = 0; i < bytes.length; i++) {
    out += String.fromCharCode(bytes[i]!);
  }
  return out;
}

function iso88591ToBytes(str: string): Uint8Array {
  const out = new Uint8Array(str.length);
  for (let i = 0; i < str.length; i++) {
    out[i] = str.charCodeAt(i) & 0xff;
  }
  return out;
}

function rewritePdfResourceNames(text: string, renames: ReadonlyMap<string, string>): string {
  let out = "";
  let i = 0;
  while (i < text.length) {
    if (text[i] === "/") {
      let end = i + 1;
      while (end < text.length && isPdfNameBodyChar(text[end]!)) {
        end++;
      }
      const name = text.slice(i + 1, end);
      const mapped = renames.get(name);
      if (mapped) {
        out += `/${mapped}`;
        i = end;
        continue;
      }
    }
    out += text[i]!;
    i++;
  }
  return out;
}

function applyOverlayToDocument(
  targetDoc: PdfDocument,
  overlayDoc: PdfDocument,
  mode: "background" | "stamp",
  multi: boolean
): void {
  if (overlayDoc.pageCount === 0) return;
  const memo = new Map<number, PdfCosRef>();

  for (let i = 0; i < targetDoc.pageCount; i++) {
    const dstPage = targetDoc.getPage(i);
    const srcIdx = multi ? Math.min(i, overlayDoc.pageCount - 1) : 0;
    const srcPage = overlayDoc.getPage(srcIdx);

    const dstRes = dstPage.getResourcesDict();
    const srcRes = srcPage.getResourcesDict();
    const renamedResources = new Map<string, string>();
    for (const subKey of ["Font", "XObject", "ExtGState", "ColorSpace", "Pattern", "Shading", "Properties"]) {
      const srcSub = overlayDoc.cos.resolveDict(dictGet(srcRes, subKey));
      if (!srcSub) continue;
      let dstSub = targetDoc.cos.resolveDict(dictGet(dstRes, subKey));
      if (!dstSub) {
        dstSub = cosDict({});
        dictSet(dstRes, subKey, dstSub);
      }
      for (const entry of srcSub.entries) {
        const origKey = entry.key.decoded;
        const cloned = cloneCosSubgraphInto(overlayDoc, targetDoc, entry.value, memo);
        if (!cloned) continue;
        if (!dictGet(dstSub, origKey)) {
          dictSet(dstSub, origKey, cloned);
        } else {
          let newKey = `Ov_${i}_${origKey}`;
          let suffix = 1;
          while (dictGet(dstSub, newKey)) {
            newKey = `Ov_${i}_${suffix++}_${origKey}`;
          }
          dictSet(dstSub, newKey, cloned);
          renamedResources.set(origKey, newKey);
        }
      }
    }

    const srcContents = dictGet(srcPage.pageDict, "Contents");
    if (!srcContents) continue;
    const rawSrcNodes: PdfCosNode[] = [];
    const resolvedSrcContents = overlayDoc.cos.resolve(srcContents);
    if (resolvedSrcContents?.kind === "array") {
      rawSrcNodes.push(...resolvedSrcContents.items);
    } else {
      rawSrcNodes.push(srcContents);
    }

    const srcList: PdfCosNode[] = [];
    for (const sNode of rawSrcNodes) {
      const resolvedStream = overlayDoc.cos.resolve(sNode);
      if (resolvedStream?.kind === "stream" && renamedResources.size > 0) {
        const rawText = bytesToIso88591(overlayDoc.cos.decodeStream(resolvedStream));
        const text = rewritePdfResourceNames(rawText, renamedResources);
        srcList.push(
          targetDoc.cos.allocateObject(
            cosStream(iso88591ToBytes(text), { compress: false, memory: targetDoc.cos.memory })
          )
        );
      } else {
        const cloned = cloneCosSubgraphInto(overlayDoc, targetDoc, sNode, memo);
        if (cloned) srcList.push(cloned);
      }
    }
    if (srcList.length === 0) continue;

    const dstContents = dictGet(dstPage.pageDict, "Contents");
    const toStreamList = (c: PdfCosNode | undefined): PdfCosNode[] => {
      if (!c) return [];
      const r = targetDoc.cos.resolve(c);
      if (r?.kind === "array") return [...r.items];
      return [c];
    };
    const dstList = toStreamList(dstContents);
    // PDFtk fits rotated CropBoxes before applying the target MediaBox rotation.
    const dst = dstPage.getCropBox(), src = srcPage.getCropBox(), media = dstPage.getMediaBox();
    const dr = dstPage.getRotation(), sr = srcPage.getRotation();
    const [dx0, dy0, dx1, dy1] = dr === 90 || dr === 270 ? [dst[1], dst[0], dst[3], dst[2]] : dst;
    const [sx0, sy0, sx1, sy1] = sr === 90 || sr === 270 ? [src[1], src[0], src[3], src[2]] : src;
    const sw = sx1 - sx0, sh = sy1 - sy0;
    let srcOpenCmd = "q\n";
    if (sw > 0 && sh > 0) {
      const scale = Math.min((dx1 - dx0) / sw, (dy1 - dy0) / sh);
      const x = dx0 - sx0 * scale + (dx1 - dx0 - sw * scale) / 2;
      const y = dy0 - sy0 * scale + (dy1 - dy0 - sh * scale) / 2;
      const [a, b, c, d, e, f] = sr === 90 ? [0, -scale, scale, 0, x, y + sh * scale]
        : sr === 180 ? [-scale, 0, 0, -scale, x + sw * scale, y + sh * scale]
        : sr === 270 ? [0, scale, -scale, 0, x + sw * scale, y]
        : [scale, 0, 0, scale, x, y];
      const matrix = dr === 90 ? [-b, a, -d, c, media[2] - f, e]
        : dr === 180 ? [-a, -b, -c, -d, media[2] - e, media[3] - f]
        : dr === 270 ? [b, -a, d, -c, f, media[3] - e]
        : [a, b, c, d, e, f];
      if (!matrix.every((n, i) => n === [1, 0, 0, 1, 0, 0][i])) srcOpenCmd += `${matrix.map((n, i) => Number(n.toFixed(i < 4 ? 6 : 4))).join(" ")} cm\n`;
    }
    const qOpenDst = targetDoc.cos.allocateObject(cosStream(new TextEncoder().encode("q\n"), { compress: false }));
    const qOpenSrc = targetDoc.cos.allocateObject(cosStream(new TextEncoder().encode(srcOpenCmd), { compress: false }));
    const qClose = targetDoc.cos.allocateObject(cosStream(new TextEncoder().encode("\nQ\n"), { compress: false }));
    const combined =
      mode === "background"
        ? [qOpenSrc, ...srcList, qClose, qOpenDst, ...dstList, qClose]
        : [qOpenDst, ...dstList, qClose, qOpenSrc, ...srcList, qClose];
    dictSet(dstPage.pageDict, "Contents", cosArray(combined));
  }
}

function normalizeQuarterTurn(degrees: number): 0 | 90 | 180 | 270 {
  const mod = (((Math.round(degrees / 90) * 90) % 360) + 360) % 360;
  if (mod === 90 || mod === 180 || mod === 270) return mod;
  return 0;
}

function* runPdftkCliSteps(argv: readonly string[], files: Map<string, Uint8Array>, signal?: AbortSignal, memoryBudget?: PdfMemoryBudget): Generator<void | string, PdftkCliResult, string | undefined> {
    const parsed = yield* parsePdftkArgumentsSteps(argv);
    if (parsed.result) return parsed.result;
    const options = parsed.options;
    const staged = options.doAsk ? new Map(files) : files;
    const result = yield* executePdftkCliSteps(options, staged, signal, memoryBudget);
    if (result.exitCode === 0 && options.doAsk) {
        for (const [path, bytes] of staged) {
            if (files.has(path) && files.get(path) !== bytes) yield* confirmPdftkOverwrite(path);
        }
        for (const [path, bytes] of staged) files.set(path, bytes);
    }
    return options.verbose ? { ...result, stderr: pdftkProgress(options) + result.stderr + (result.exitCode === 0 ? "Done.\n" : "Failed.\n") } : result;
}

function* executePdftkCliSteps(options: PdftkArguments, files: Map<string, Uint8Array>, signal?: AbortSignal, memoryBudget?: PdfMemoryBudget): Generator<void | string, PdftkCliResult, string | undefined> {
    let cooperativeWork = 63;
    const { inputs, operation, opArgs, outputTarget, shouldFlatten, needAppearances, dropXfa, dropXmp, replacementFont, keepFirstId, keepFinalId, uncompressStreams, compressStreams, encryption } = options;
    const handles = new Map<string, PdfDocument>();
    const orderedDocs: { handle: string; doc: PdfDocument }[] = [];
    for (const input of inputs) {
        signal?.throwIfAborted();
        if (++cooperativeWork % 64 === 0) yield;
        const pdfBytes = files.get(input.file);
        if (!pdfBytes) return { exitCode: 1, stdout: "", stderr: `Error: Unable to find file '${input.file}'\n` };
        let doc: PdfDocument;
        while (true) {
            try { doc = PdfDocument.load(pdfBytes, { memoryBudget, ...(input.password ? { password: input.password } : {}) }); break; }
            catch (error) {
                if (error instanceof PdfError && error.code === "E_LIMIT") throw error;
                if (options.doAsk && error instanceof PdfPasswordError) {
                    input.password = yield* askPdftk(`Input PDF password for '${input.file}': `);
                    continue;
                }
                return { exitCode: 1, stdout: "", stderr: `Error: Failed to open PDF '${input.file}': ${(error as Error).message}\n` };
            }
        }
        handles.set(input.handle, doc);
        if (!handles.has("")) handles.set("", doc);
        orderedDocs.push({ handle: input.handle, doc });
    }
    const primaryDoc = orderedDocs[0]!.doc, primaryHandle = orderedDocs[0]!.handle;
    if (operation === "dump_data_fields" || operation === "dump_data_fields_utf8") {
        const text = formatDumpDataFields(primaryDoc, operation === "dump_data_fields_utf8", memoryBudget);
        if (outputTarget && outputTarget !== "-") {
            files.set(outputTarget, new TextEncoder().encode(text));
            return { exitCode: 0, stdout: "", stderr: "" };
        }
        return { exitCode: 0, stdout: text, stderr: "" };
    }
    if (operation === "dump_data" || operation === "dump_data_utf8") {
        const text = formatDumpData(primaryDoc, operation === "dump_data_utf8");
        if (outputTarget && outputTarget !== "-") {
            files.set(outputTarget, new TextEncoder().encode(text));
            return { exitCode: 0, stdout: "", stderr: "" };
        }
        return { exitCode: 0, stdout: text, stderr: "" };
    }
    if (operation === "dump_data_annots" || operation === "dump_data_annots_utf8") {
        const text = formatDumpDataAnnots(primaryDoc, operation === "dump_data_annots_utf8");
        if (outputTarget && outputTarget !== "-") {
            files.set(outputTarget, new TextEncoder().encode(text));
            return { exitCode: 0, stdout: "", stderr: "" };
        }
        return { exitCode: 0, stdout: text, stderr: "" };
    }
    if (operation === "burst") {
        const pattern = outputTarget ?? "pg_%04d.pdf";
        for (let p = 1; p <= primaryDoc.pageCount; p++) {
            yield;
            const singleDoc = PdfDocument.create({ memoryBudget });
            copyPrimaryMetadata(primaryDoc, singleDoc);
            singleDoc.cos.idArray = cosArray([0, 1].map(() => cosHexString(crypto.getRandomValues(new Uint8Array(16)))));
            const copy = singleDoc.copyPagesFromSteps(primaryDoc, [p - 1], { preserveCatalog: true });
            try { while (!copy.next().done) yield; }
            finally { copy.return([]); }
            if (shouldFlatten) {
                flattenDocumentFormFields(singleDoc.cos);
            }
            if (uncompressStreams || compressStreams) {
                for (const obj of singleDoc.cos.objects.values()) {
                    if (++cooperativeWork % 64 === 0)
                        yield;
                    if (obj.value.kind !== "stream")
                        continue;
                    const raw = singleDoc.cos.decodeStream(obj.value);
                    dictDelete(obj.value.dict, "Filter");
                    dictDelete(obj.value.dict, "DecodeParms");
                    singleDoc.cos.objects.set(obj.objectNumber, {
                        ...obj,
                        value: cosStream(raw, {
                            memory: singleDoc.cos.memory, dict: obj.value.dict,
                            compress: !uncompressStreams && compressStreams
                        })
                    });
                }
            }
            const outName = formatBurstFilename(pattern, p);
            files.set(outName, singleDoc.save(encryption ? { encrypt: encryption } : {}));
        }
        const lastSlash = pattern.lastIndexOf("/");
        const docDataPath = lastSlash !== -1 ? `${pattern.slice(0, lastSlash + 1)}doc_data.txt` : "doc_data.txt";
        files.set(docDataPath, new TextEncoder().encode(formatDumpData(primaryDoc, false)));
        return { exitCode: 0, stdout: "", stderr: "" };
    }
    if (operation === "generate_fdf") {
        const fdfText = formatGenerateFdf(primaryDoc);
        if (outputTarget && outputTarget !== "-") {
            files.set(outputTarget, new TextEncoder().encode(fdfText));
            return { exitCode: 0, stdout: "", stderr: "" };
        }
        return { exitCode: 0, stdout: fdfText, stderr: "" };
    }
    if (operation === "unpack_files") {
        unpackFilesFromDocument(primaryDoc, outputTarget ?? ".", files);
        return { exitCode: 0, stdout: "", stderr: "" };
    }
    let resultDoc = primaryDoc;
    if (operation === "update_info" || operation === "update_info_utf8") {
        const infoFile = opArgs[0] ?? "-";
        const infoBytes = files.get(infoFile);
        if (!infoBytes) {
            return { exitCode: 1, stdout: "", stderr: `Error: Unable to open info file '${infoFile}'\n` };
        }
        applyUpdateInfoText(resultDoc, new TextDecoder().decode(infoBytes), operation === "update_info_utf8");
    }
    else if (operation === "attach_files") {
        const filesToAttach: string[] = [];
        let toPageSpec: string | undefined;
        for (let k = 0; k < opArgs.length; k++) {
            if (++cooperativeWork % 64 === 0)
                yield;
            if (opArgs[k]?.toLowerCase() === "to_page") {
                toPageSpec = opArgs[++k];
                continue;
            }
            filesToAttach.push(opArgs[k]!);
        }
        attachFilesToDocument(resultDoc, filesToAttach, files, toPageSpec);
    }
    else if (operation === "fill_form") {
        const dataFile = opArgs[0] ?? "-";
        const dataBytes = files.get(dataFile);
        if (!dataBytes) {
            return { exitCode: 1, stdout: "", stderr: `Error: Unable to open form data file '${dataFile}'\n` };
        }
        try {
            const fieldValues = parseFormDataBytes(dataBytes);
            for (const [k, v] of fieldValues.entries()) {
                if (++cooperativeWork % 64 === 0)
                    yield;
                setDocumentFormField(resultDoc.cos, k, v, replacementFont);
            }
        } catch (error) {
            signal?.throwIfAborted();
            if (!(error instanceof PdfError) || (error.code !== "E_CAPABILITY" && error.code !== "E_PARSE")) throw error;
            return { exitCode: 1, stdout: "", stderr: `Error: ${error.message}\n` };
        }
        if (shouldFlatten) {
            flattenDocumentFormFields(resultDoc.cos);
        }
    }
    else if (operation === "flatten") {
        flattenDocumentFormFields(resultDoc.cos);
    }
    else if (operation === "cat" || operation === "shuffle") {
        resultDoc = PdfDocument.create({ memoryBudget });
        copyPrimaryMetadata(primaryDoc, resultDoc);
        const selections: ExpandedPageSelection[] = [];
        if (opArgs.length === 0 && operation !== "shuffle") {
            for (const item of orderedDocs) {
                if (++cooperativeWork % 64 === 0)
                    yield;
                for (let p = 1; p <= item.doc.pageCount; p++) {
                    yield;
                    selections.push({ handle: item.handle, pageNumber: p });
                }
            }
        }
        else if (operation === "shuffle") {
            const ranges = opArgs.length ? opArgs : orderedDocs.filter(item => item.doc.pageCount > 0).map(item => item.handle);
            const groups = ranges.map(arg => parsePdftkRangeToken(arg, handles, primaryHandle));
            const maxLen = Math.max(0, ...groups.map(g => g.length));
            for (let k = 0; k < maxLen; k++) {
                if (++cooperativeWork % 64 === 0)
                    yield;
                for (const g of groups) {
                    if (++cooperativeWork % 64 === 0)
                        yield;
                    if (k < g.length)
                        selections.push(g[k]!);
                }
            }
        }
        else {
            for (const arg of opArgs) {
                if (++cooperativeWork % 64 === 0)
                    yield;
                selections.push(...parsePdftkRangeToken(arg, handles, primaryHandle));
            }
        }
        const bookmarksByDoc = new Map<PdfDocument, Array<{
            title: string;
            level: number;
            pageNumber: number;
        }>>();
        const getDocBookmarks = (d: PdfDocument) => {
            let cached = bookmarksByDoc.get(d);
            if (!cached) {
                cached = [];
                const cat = d.cos.resolveDict(d.cos.rootRef);
                const outDict = cat ? d.cos.resolveDict(dictGet(cat, "Outlines")) : undefined;
                if (outDict) {
                    collectOutlineBookmarks(d, dictGet(outDict, "First"), 1, cached);
                }
                bookmarksByDoc.set(d, cached);
            }
            return cached;
        };
        const remappedBookmarks: Array<{
            title: string;
            level: number;
            pageNumber: number;
        }> = [];
        const destinations = new Map<PdfDocument, Map<number, number>>();
        for (const [position, sel] of selections.entries()) {
            if (++cooperativeWork % 64 === 0) yield;
            const source = handles.get(sel.handle) ?? primaryDoc;
            let map = destinations.get(source);
            if (!map) { map = new Map(); destinations.set(source, map); }
            if (!map.has(sel.pageNumber - 1)) map.set(sel.pageNumber - 1, position);
        }
        const labelsByDoc = new Map<PdfDocument, Array<{ num: number; value: PdfCosNode }>>();
        const pageLabels: PdfCosNode[] = [];
        for (const source of destinations.keys()) {
            const labels: Array<{ num: number; value: PdfCosNode }> = [];
            collectNumberTreePairs(source, dictGet(source.cos.resolveDict(source.cos.rootRef)!, "PageLabels"), labels);
            labels.sort((a, b) => a.num - b.num);
            labelsByDoc.set(source, labels);
        }
        const pageReferences = new Map<number, ReturnType<typeof cosRef>>();
        const pageReference = (position: number) => {
            let reference = pageReferences.get(position);
            if (!reference) { reference = resultDoc.cos.allocateObject({ kind: "null" }); pageReferences.set(position, reference); }
            return reference;
        };
        type Occurrence = { source: PdfDocument; fields: Map<number, ReturnType<typeof cosRef>>; pages: Map<number, number> };
        const groups: Occurrence[] = [];
        const fieldCopies = new Map<PdfDocument, { layers: Map<number, PdfCosRef>; occurrences: Map<number, number>; forms: Map<number, Occurrence> }>();
        for (let sIdx = 0; sIdx < selections.length; sIdx++) {
            if (++cooperativeWork % 64 === 0)
                yield;
            const sel = selections[sIdx]!;
            const srcDoc = handles.get(sel.handle) ?? primaryDoc;
            const labels = labelsByDoc.get(srcDoc)!;
            if (labels.length || pageLabels.length) {
                if (!pageLabels.length && sIdx) pageLabels.push(cosNumber(0), cosDict({ S: cosName("D") }));
                const index = sel.pageNumber - 1;
                let low = 0, high = labels.length;
                while (low < high) {
                    const middle = Math.floor((low + high) / 2);
                    if (labels[middle]!.num <= index) low = middle + 1; else high = middle;
                }
                const range = labels[low - 1];
                const original = range ? srcDoc.cos.resolveDict(range.value) : undefined;
                const label = cosDict({});
                for (const key of ["S", "P"]) {
                    const value = srcDoc.cos.resolve(original && dictGet(original, key));
                    if (value) dictSet(label, key, value);
                }
                if (!range) dictSet(label, "S", cosName("D"));
                if (dictGet(label, "S")) {
                    const start = srcDoc.cos.resolve(original && dictGet(original, "St"));
                    dictSet(label, "St", cosNumber((start?.kind === "number" ? start.value : 1) + index - (range?.num ?? 0)));
                }
                pageLabels.push(cosNumber(sIdx), label);
            }
            let state = fieldCopies.get(srcDoc);
            if (!state) { state = { layers: new Map(), occurrences: new Map(), forms: new Map() }; fieldCopies.set(srcDoc, state); }
            const occurrence = state.occurrences.get(sel.pageNumber) ?? 0;
            state.occurrences.set(sel.pageNumber, occurrence + 1);
            let group = state.forms.get(occurrence);
            if (!group) { group = { source: srcDoc, fields: new Map(), pages: new Map() }; state.forms.set(occurrence, group); groups.push(group); }
            group.pages.set(sel.pageNumber, sIdx + 1);
            const copyOptions = { formState: group.fields, layerState: state.layers, pageReferences: [pageReference(sIdx)], pageDestination: (index: number) => { const position = destinations.get(srcDoc)!.get(index); return position === undefined ? undefined : pageReference(position); } };
            const copy = resultDoc.copyPagesFromSteps(srcDoc, [sel.pageNumber - 1], copyOptions);
            let step;
            try {
                step = copy.next();
                while (!step.done) { yield; step = copy.next(); }
            } finally { copy.return([]); }
            const [copied] = step.value;
            if (copied && sel.rotation) {
                const currentRot = copied.getRotation();
                const rawRot = sel.rotation.kind === "absolute"
                    ? sel.rotation.degrees
                    : currentRot + sel.rotation.degrees;
                copied.setRotation(normalizeQuarterTurn(rawRot));
            }
        }
        for (const group of groups) {
            const pages: StructurePage[] = [];
            for (const [number, position] of group.pages) {
                memoryBudget?.reserve(128);
                pages.push({ source: group.source.getPage(number - 1).ref, target: resultDoc.getPage(position - 1).ref });
            }
            const structure = assembleStructure(group.source.cos.resolveDict(group.source.cos.rootRef)!, resultDoc.cos.rootRef, pages);
            let step = structure.next();
            while (!step.done) {
                signal?.throwIfAborted();
                if (++cooperativeWork % 64 === 0) yield;
                memoryBudget?.reserve(256);
                const request = step.value;
                if ("source" in request) step = structure.next((request.source ? group.source : resultDoc).cos.resolve(request.node));
                else {
                    const ref = request.reference ?? resultDoc.cos.allocateObject(request.value);
                    if (request.reference) resultDoc.cos.setObject(ref.objectNumber, request.value, ref.generationNumber);
                    step = structure.next(ref);
                }
            }
            const ancestorLevels: number[] = [0];
            for (const bm of getDocBookmarks(group.source)) {
                if (++cooperativeWork % 64 === 0) yield;
                const parentLevel = ancestorLevels[bm.level - 1] ?? 0;
                const pageNumber = group.pages.get(bm.pageNumber);
                const level = parentLevel + (pageNumber === undefined ? 0 : 1);
                ancestorLevels[bm.level] = level;
                if (pageNumber !== undefined) remappedBookmarks.push({ title: bm.title, level, pageNumber });
            }
        }
        if (pageLabels.length) dictSet(resultDoc.cos.resolveDict(resultDoc.cos.rootRef)!, "PageLabels", resultDoc.cos.allocateObject(cosDict({ Nums: cosArray(pageLabels) })));
        setDocumentBookmarks(resultDoc, remappedBookmarks);
        const usedDocs = new Set<PdfDocument>();
        for (const sel of selections) {
            if (++cooperativeWork % 64 === 0)
                yield;
            const d = handles.get(sel.handle) ?? primaryDoc;
            usedDocs.add(d);
        }
        // Page attachments already travel with the copied pages; merge only catalog files.
        const unpackedMap = new Map<string, Uint8Array>();
        for (const d of usedDocs) {
            if (++cooperativeWork % 64 === 0)
                yield;
            unpackFilesFromDocument(d, ".", unpackedMap, false);
        }
        if (unpackedMap.size > 0) {
            attachFilesToDocument(resultDoc, [...unpackedMap.keys()], unpackedMap);
        }
        if (shouldFlatten) {
            flattenDocumentFormFields(resultDoc.cos);
        }
    }
    else if (operation === "rotate") {
        const rotByPage = new Map<number, RotationSpec>();
        for (const arg of opArgs) {
            if (++cooperativeWork % 64 === 0)
                yield;
            for (const sel of parsePdftkRangeToken(arg, handles, primaryHandle)) {
                if (++cooperativeWork % 64 === 0)
                    yield;
                if (sel.rotation)
                    rotByPage.set(sel.pageNumber, sel.rotation);
            }
        }
        for (let p = 1; p <= resultDoc.pageCount; p++) {
            yield;
            const spec = rotByPage.get(p);
            if (spec) {
                const page = resultDoc.getPage(p - 1);
                const rawRot = spec.kind === "absolute"
                    ? spec.degrees
                    : page.getRotation() + spec.degrees;
                page.setRotation(normalizeQuarterTurn(rawRot));
            }
        }
    }
    else if (operation === "background" ||
        operation === "multibackground" ||
        operation === "stamp" ||
        operation === "multistamp") {
        const overlayPath = opArgs[0] ?? "-";
        const overlayBytes = overlayPath ? files.get(overlayPath) : undefined;
        if (!overlayBytes) {
            return { exitCode: 1, stdout: "", stderr: `Error: Unable to open '${overlayPath ?? ""}'\n` };
        }
        const overlayDoc = PdfDocument.load(overlayBytes, { memoryBudget });
        applyOverlayToDocument(resultDoc, overlayDoc, operation.includes("background") ? "background" : "stamp", operation.startsWith("multi"));
        if (shouldFlatten) {
            flattenDocumentFormFields(resultDoc.cos);
        }
    }
    else if (operation === "output") {
        if (shouldFlatten) {
            flattenDocumentFormFields(resultDoc.cos);
        }
    }
    if (dropXfa) {
        const root = resultDoc.cos.resolveDict(resultDoc.cos.rootRef);
        const acroForm = root ? resultDoc.cos.resolveDict(dictGet(root, "AcroForm")) : undefined;
        if (acroForm)
            dictDelete(acroForm, "XFA");
    }
    if (dropXmp) {
        const root = resultDoc.cos.resolveDict(resultDoc.cos.rootRef);
        if (root)
            dictDelete(root, "Metadata");
    }
    if (operation === "fill_form" && !shouldFlatten) {
        const root = resultDoc.cos.resolveDict(resultDoc.cos.rootRef);
        const acroForm = root ? resultDoc.cos.resolveDict(dictGet(root, "AcroForm")) : undefined;
        if (acroForm) {
            dictSet(acroForm, "NeedAppearances", { kind: "boolean", value: needAppearances });
        }
    }
    else if (needAppearances && !shouldFlatten) {
        const root = resultDoc.cos.resolveDict(resultDoc.cos.rootRef);
        if (root) {
            const acroForm = resultDoc.cos.resolveDict(dictGet(root, "AcroForm"));
            if (acroForm) {
                dictSet(acroForm, "NeedAppearances", { kind: "boolean", value: true });
            }
        }
    }
    const handleDocs = [...handles.values()];
    if (keepFinalId) {
        const lastInput = handleDocs[handleDocs.length - 1];
        if (lastInput?.cos.idArray) {
            resultDoc.cos.idArray = cosArray([...lastInput.cos.idArray.items]);
        }
    }
    else if (!keepFirstId && (operation === "cat" || operation === "shuffle")) {
        resultDoc.cos.idArray = cosArray([0, 1].map(() => cosHexString(crypto.getRandomValues(new Uint8Array(16)))));
    }
    else if (keepFirstId || !resultDoc.cos.idArray) {
        const firstInput = handleDocs[0];
        if (firstInput?.cos.idArray) {
            resultDoc.cos.idArray = cosArray([...firstInput.cos.idArray.items]);
        }
    }
    if (uncompressStreams || compressStreams) {
        for (const obj of resultDoc.cos.objects.values()) {
            if (++cooperativeWork % 64 === 0)
                yield;
            if (obj.value.kind !== "stream")
                continue;
            const raw = resultDoc.cos.decodeStream(obj.value);
            dictDelete(obj.value.dict, "Filter");
            dictDelete(obj.value.dict, "DecodeParms");
            resultDoc.cos.objects.set(obj.objectNumber, {
                ...obj,
                value: cosStream(raw, {
                    memory: resultDoc.cos.memory, dict: obj.value.dict,
                    compress: !uncompressStreams && compressStreams,
                }),
            });
        }
    }
    const savedBytes = resultDoc.save(encryption ? { encrypt: encryption } : {});
    if (!outputTarget || outputTarget === "-") {
        return { exitCode: 0, stdout: "", stderr: "", stdoutBytes: savedBytes };
    }
    files.set(outputTarget, savedBytes);
    return { exitCode: 0, stdout: "", stderr: "" };
}
export async function runPdftkCli(argv: readonly string[], files: Map<string, Uint8Array>, signal?: AbortSignal, options: PdftkCliOptions = {}): Promise<PdftkCliResult> {
    const memoryBudget = options.limits?.maxMemoryBytes !== undefined || options.memoryBudget
        ? new PdfMemoryBudget(options.limits?.maxMemoryBytes, options.memoryBudget) : undefined;
    const answers = bufferedPdftkAnswers(options.stdin);
    try {
        memoryBudget?.reserve(files.size * 128);
        const staged = memoryBudget ? new Map(files) : files;
        const result = await drainPdftkSteps(runPdftkCliSteps(argv, staged, signal, memoryBudget), answers.prompt.bind(answers), signal);
        if (result.exitCode === 0) for (const [path, bytes] of staged) files.set(path, bytes);
        return { ...result, stderr: answers.stderr + result.stderr };
    } catch (error) {
        if (!(error instanceof PdftkInteractionError) && !(error instanceof PdftkPageRangeError) && !(error instanceof PdfError && error.code === "E_CAPABILITY")) throw error;
        return { exitCode: 1, stdout: "", stderr: answers.stderr + error.message };
    } finally { memoryBudget?.close(); }
}
export function runPdftkCliSync(argv: readonly string[], files: Map<string, Uint8Array>, signal?: AbortSignal, options: PdftkCliOptions = {}): PdftkCliResult {
    const memoryBudget = options.limits?.maxMemoryBytes !== undefined || options.memoryBudget
        ? new PdfMemoryBudget(options.limits?.maxMemoryBytes, options.memoryBudget) : undefined;
    const answers = bufferedPdftkAnswers(options.stdin);
    try {
        memoryBudget?.reserve(files.size * 128);
        const staged = memoryBudget ? new Map(files) : files;
        const steps = runPdftkCliSteps(argv, staged, signal, memoryBudget);
        let next = steps.next();
        while (!next.done) {
            signal?.throwIfAborted();
            next = steps.next(typeof next.value === "string" ? answers.prompt(next.value) : undefined);
        }
        if (next.value.exitCode === 0) for (const [path, bytes] of staged) files.set(path, bytes);
        return { ...next.value, stderr: answers.stderr + next.value.stderr };
    } catch (error) {
        if (!(error instanceof PdftkInteractionError) && !(error instanceof PdftkPageRangeError) && !(error instanceof PdfError && error.code === "E_CAPABILITY")) throw error;
        return { exitCode: 1, stdout: "", stderr: answers.stderr + error.message };
    } finally { memoryBudget?.close(); }
}

async function executePdftk(context: CommandContext, retainedContext: CommandContext, memoryBudget: PdfMemoryBudget | undefined): Promise<{ exitCode: number }> {
  const invocation = createOutputOperation(context, { write: async () => {} });
  const stdin = new PdftkStdin({ ...retainedContext, signal: invocation.signal, ...(memoryBudget ? { memoryBudget } : {}) });
  try {
    const parsed = await drainPdftkSteps(parsePdftkArgumentsSteps([...getCommandArguments(context).args]), stdin.prompt.bind(stdin), invocation.signal);
    if (parsed.options) {
      if (parsed.options.verbose) await writeBytes(context.stderr, new TextEncoder().encode(pdftkProgress(parsed.options)), invocation.signal);
      const result = await executeRetainedPdftk({ ...retainedContext, stdin: stdin.remaining(), signal: invocation.signal, stdout: invocation.child(context.stdout).output }, parsed.options, stdin, memoryBudget);
      if (parsed.options.verbose) await writeBytes(context.stderr, new TextEncoder().encode(result.exitCode === 0 ? "Done.\n" : "Failed.\n"), invocation.signal);
      return result;
    }
    context.inputBudget?.check(0);
    if (parsed.result.stderr) await writeBytes(context.stderr, new TextEncoder().encode(parsed.result.stderr), invocation.signal);
    if (parsed.result.stdout) await writeBytes(invocation.child(context.stdout).output, new TextEncoder().encode(parsed.result.stdout), invocation.signal);
    return { exitCode: parsed.result.exitCode };
  } catch (error) {
    if (!(error instanceof PdftkInteractionError) && !(error instanceof PdftkPageRangeError) && !(error instanceof PdfError && error.code === "E_CAPABILITY")) throw error;
    await writeBytes(context.stderr, new TextEncoder().encode(error.message), invocation.signal);
    return { exitCode: 1 };
  } finally { try { await stdin.close(); } finally { try { await invocation.close(); } finally { memoryBudget?.close(); } } }
}

export function createPdftkCommand(options: PdftkCommandOptions = {}): CommandDefinition {
  const maxInputBytes = InputByteBudget.limit(options.limits?.maxInputBytes);
  const maxMemoryBytes = InputByteBudget.limit(options.limits?.maxMemoryBytes);
  return Object.freeze({
    name: "pdftk",
    runtimeIdentity: commandRuntimeIdentity,
    description: "Manipulate PDF documents, fill/flatten AcroForms, and assemble pages via @poe-code/pdf-ast",
    execute(context: CommandContext) {
      // Retained sources account unique input sizes before reads; replaying ranges
      // and caller staging must not charge the source budget again.
      const memoryBudget = maxMemoryBytes === Infinity
        ? context.memoryBudget ? new PdfMemoryBudget(undefined, context.memoryBudget) : undefined
        : new PdfMemoryBudget(maxMemoryBytes, context.memoryBudget);
      return new InputByteBudget(maxInputBytes).run(context, limited => executePdftk(limited, { ...context, inputBudget: limited.inputBudget! }, memoryBudget));
    },
  });
}

export const pdftkCommand: CommandDefinition = createPdftkCommand();

export function pdftkPlugin(options: PdftkCommandsOptions = {}): VirtualShellPlugin {
  const commands = createPdftkCommands(options);
  const replace = options.replace ?? false;
  return {
    name: "pdftk",
    setup(host) {
      for (const command of commands) host.commands.register(command, { replace });
    }
  };
}

export const pdftkCommands = pdftkPlugin;

export type PdftkCommandsOptions = PdftkCommandOptions;

export function createPdftkCommands(options: PdftkCommandsOptions = {}): readonly CommandDefinition[] {
  return Object.freeze([createPdftkCommand(options)]);
}


