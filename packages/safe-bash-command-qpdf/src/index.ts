import { jsonHelp, jsonHelpV1 } from "./json-help.js";
import { saveDeterministicDocumentSteps } from "./deterministic-id.js";
import { checkRecoveryWarning, jobArguments, jobJsonHelp, qpdfHelp } from "./cli-control.js";
import { comparePdfVersions, outputPdfVersion, setPdfExtension } from "./pdf-version.js";
import { sharedResources } from "./shared-resources.js";
import { decodeHexKey, encryptionPassword } from "./encryption-password.js";
import { encodeBase64 as encodeBytesBase64 } from "safe-bash-byte-codec-engine";
import { optimizeImages } from "./optimize-images.js";
import { reachableFormFields, checkPageWidgets } from "./check-widgets.js";
import { attachmentDetails, emptyAttachmentTreeWarning } from "./attachments.js";
import { copySelectedPageLabels } from "./selection-labels.js";
import { qpdfJsonAttachment } from "./json-attachments.js";
import { qpdfJsonEncryption } from "./json-encryption.js";
import { linearizationAssignments } from "./linearization-assignments.js";
import { checkLinearization } from "./linearization-check.js";
import { linearizationReport } from "./linearization-report.js";
import { encryptionReport } from "./encryption-report.js";
import { checkPageTree } from "./check-page-tree.js";
import { qpdfDocumentError } from "./document-validation.js";
import { qpdfJsonField } from "./json-acroform.js";
import { qpdfJsonOutlines } from "./json-outlines.js";
import { qpdfJsonPage } from "./json-pages.js";
import { jsonName, jsonString, type JsonValue } from "./json-output.js";
import { parseQpdfPageLabels } from "./page-labels.js";
import { formatSplitName } from "./split.js";
import { iterateQpdfPageRange, parseQpdfPageRange, QpdfPageRangeError } from "./page-range.js";
export { parseQpdfPageRange, iterateQpdfPageRange } from "./page-range.js";
import { displayNodeParts } from "./display.js";
import { executeRetainedQpdf } from "./retained.js";
import { resolvePath } from "safe-bash-contracts/path";
import { yieldTurn } from "safe-bash-contracts/yield";
import {
  commandRuntimeIdentity,
  getCommandArguments,
  type CommandContext,
  type CommandDefinition
} from "safe-bash-contracts/command";
import { readBytes, writeBytes } from "safe-bash-contracts/io";
import { createOutputOperation } from "safe-bash-contracts/output";
import type { VirtualShellPlugin } from "safe-bash-contracts/plugin";
import {
  PdfDocument,
  PdfMemoryBudget,
  PdfMemoryArena,
  parseContentStream,
  serializeContentAst,
  CosByteLexer,
  PdfError,
  PdfPasswordError,
  retainedStampTransform,
  PdfFileSource,
  parseCosDocumentSteps,
  serializeCosDocumentSteps,
  encryptCosDocumentSteps,
  generateDocumentFormAppearancesSteps,
  decodePdfString,
  decodePdfStreamChunks,
  decodeStreamObject,
  canDecodePdfFilters,
  type ParsedCosDocument,
  type PdfCosStream,
  cosDict,
  cosNumber,
  cosNull,
  cosArray,
  cosName,
  cosString,
  cosHexString,
  cosStream,
  dictGet,
  dictSet,
  dictDelete,
  type EncryptPdfOptions,
  type PdfCosNode,
  type PdfCosDict,
  type PdfCosRef,
  type PdfDictEntry
} from "@poe-code/pdf-ast";

const asDict = (n: PdfCosNode | undefined): PdfCosDict | undefined => (n?.kind === "dict" ? n : undefined);
const asArray = (n: PdfCosNode | undefined) => (n?.kind === "array" ? n : undefined);
const asNumber = (n: PdfCosNode | undefined) => (n?.kind === "number" ? n : undefined);
const asName = (n: PdfCosNode | undefined) => (n?.kind === "name" ? n : undefined);
const asRef = (n: PdfCosNode | undefined) => (n?.kind === "ref" ? n : undefined);

function isPdfDelimiterOrSpace(ch: string | undefined): boolean {
  if (!ch) return true;
  return (
    ch === " " ||
    ch === "\t" ||
    ch === "\n" ||
    ch === "\r" ||
    ch === "/" ||
    ch === "<" ||
    ch === ">" ||
    ch === "[" ||
    ch === "]" ||
    ch === "(" ||
    ch === ")"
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

function replacePdfNameToken(content: string, oldName: string, newName: string): string {
  const needle = `/${oldName}`;
  let out = "";
  let i = 0;
  while (i < content.length) {
    const idx = content.indexOf(needle, i);
    if (idx === -1) {
      out += content.slice(i);
      break;
    }
    const afterChar = content[idx + needle.length];
    if (isPdfDelimiterOrSpace(afterChar)) {
      out += content.slice(i, idx) + `/${newName}`;
      i = idx + needle.length;
    } else {
      out += content.slice(i, idx + needle.length);
      i = idx + needle.length;
    }
  }
  return out;
}

export interface QpdfLimits {
  readonly maxMemoryBytes?: number;
  readonly maxInputBytes: number;
  readonly maxOutputBytes: number;
  readonly maxArgumentBytes: number;
}

function resolveLimits(options: QpdfCommandOptions): QpdfLimits {
  const limits = { maxInputBytes: Infinity, maxOutputBytes: Infinity, maxArgumentBytes: Infinity, ...options.limits };
  for (const [name, value] of Object.entries(limits)) {
    if (value !== undefined && value !== Infinity && (!Number.isSafeInteger(value) || value < 0)) throw new RangeError(`${name} limit must be a nonnegative safe integer or Infinity`);
  }
  return limits;
}

export interface QpdfCommandOptions {
  readonly limits?: Partial<QpdfLimits>;
  readonly replace?: boolean;
}

export interface QpdfCliOptions {
  readonly limits?: Pick<QpdfLimits, "maxMemoryBytes">;
  readonly memoryBudget?: Pick<PdfMemoryBudget, "reserve">;
}

export interface QpdfCliResult {
  readonly exitCode: number;
  readonly stdout: string;
  readonly stdoutBytes?: Uint8Array | undefined;
  readonly stderr: string;
}



function cosNodeToJson(node: PdfCosNode | undefined, version = 2): unknown {
  if (!node) return null;
  switch (node.kind) {
    case "null":
      return null;
    case "boolean":
      return node.value;
    case "number":
      return node.value;
    case "name":
      return jsonName(node, version);
    case "string":
      return jsonString(node, version);
    case "ref":
      return `${node.objectNumber} ${node.generationNumber} R`;
    case "array":
      return node.items.map(item => cosNodeToJson(item, version));
    case "dict": {
      const obj: Record<string, unknown> = {};
      for (const entry of node.entries) {
        obj[jsonName(entry.key, version)] = cosNodeToJson(entry.value, version);
      }
      return obj;
    }
    case "stream":
      return {
        dict: cosNodeToJson(node.dict, version),
        length: node.rawBytes.byteLength
      };
  }
}

interface PageSelectionSpec {
  file: string;
  password?: string | Uint8Array;
  range: string;
}

interface RotateSpec {
  angle: 0 | 90 | 180 | 270;
  relative: boolean;
  sign: 1 | -1;
  range: string;
}

interface StampSpec {
  mode: "overlay" | "underlay";
  file: string;
  password?: string | Uint8Array;
  fromRange: string;
  toRange: string;
  repeatRange?: string;
}

interface AddAttachmentSpec {
  file: string;
  key: string;
  filename: string;
  description?: string;
  mimetype?: string;
  creationdate?: string;
  moddate?: string;
  replace?: boolean;
}

interface CopyAttachmentsSpec {
  file: string;
  prefix: string;
  password?: string | Uint8Array;
}

const BASE64_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

function decodeBytesBase64(b64: string): Uint8Array {
  b64 = b64.replaceAll(" ", "").replaceAll("-", "+").replaceAll("_", "/");
  if (b64.length % 4 === 1) throw new Error("base64 decode: invalid input");
  b64 = b64.padEnd(Math.ceil(b64.length / 4) * 4, "=");
  const end = b64.length - (b64.endsWith("==") ? 2 : b64.endsWith("=") ? 1 : 0);
  for (let i = 0; i < end; i++) {
    if (BASE64_ALPHABET.indexOf(b64[i]!) < 0) throw new Error("base64 decode: invalid input");
  }
  return Uint8Array.from(atob(b64), char => char.charCodeAt(0));
}

function hexStrToBytes(hex: string): Uint8Array {
  const clean = hex.trim();
  const len = Math.floor(clean.length / 2);
  const out = new Uint8Array(len);
  for (let i = 0; i < len; i++) {
    const v = Number.parseInt(clean.slice(i * 2, i * 2 + 2), 16);
    out[i] = Number.isNaN(v) ? 0 : v;
  }
  return out;
}

function parseJsonRefToken(raw: string): PdfCosRef | undefined {
  const trimmed = raw.startsWith("obj:") ? raw.slice(4).trim() : raw.trim();
  const parts = trimmed.split(" ").filter((p) => p.length > 0);
  if (parts.length !== 3 || (parts[2] !== "R" && parts[2] !== "obj")) return undefined;
  const sel = parseStrictJsonObjectSelector(`${parts[0]},${parts[1]}`);
  if (!sel || sel.kind !== "obj") return undefined;
  return { kind: "ref", objectNumber: sel.objNum, generationNumber: sel.genNum };
}

function jsonToCosName(value: string) {
  if (value.startsWith("n:/")) {
    const token = new CosByteLexer(new TextEncoder().encode(value.slice(2))).nextToken();
    if (token?.kind !== "name") throw new Error("Invalid JSON PDF name");
    return cosName(token.decoded, token.rawBytes);
  }
  return cosName(value.slice(value.startsWith("/") ? 1 : value.startsWith("n:") ? 2 : 0));
}

function jsonToCosNode(val: unknown): PdfCosNode {
  if (val === null || val === undefined) return { kind: "null" };
  if (typeof val === "boolean") return { kind: "boolean", value: val };
  if (typeof val === "number") return cosNumber(val);
  if (typeof val === "string") {
    if (val.startsWith("n:") || val.startsWith("/")) return jsonToCosName(val);
    if (val.startsWith("u:")) return cosString(val.slice(2));
    if (val.startsWith("b:")) return cosHexString(hexStrToBytes(val.slice(2)));
    const maybeRef = parseJsonRefToken(val);
    if (maybeRef) return maybeRef;
    return cosString(val);
  }
  if (Array.isArray(val)) {
    return cosArray(val.map(jsonToCosNode));
  }
  if (typeof val === "object") {
    const entries = new Map<string, PdfDictEntry>();
    for (const [k, v] of Object.entries(val as Record<string, unknown>)) {
      const key = k.startsWith("n:/") ? jsonToCosName(k) : cosName(k.startsWith("/") ? k.slice(1) : k);
      entries.set(jsonName(key), { key, value: jsonToCosNode(v) });
    }
    return cosDict([...entries.values()]);
  }
  return { kind: "null" };
}

function applyQpdfJsonObjects(
  targetObjects: Map<number, { objectNumber: number; generationNumber: number; value: PdfCosNode }>,
  parsedJson: unknown,
  files: ReadonlyMap<string, Uint8Array>
): { rootRef?: PdfCosRef | undefined; infoRef?: PdfCosRef | undefined; trailer?: PdfCosDict | undefined } {
  if (typeof parsedJson !== "object" || parsedJson === null) {
    throw new Error("Invalid QPDF JSON root");
  }
  const rootObj = parsedJson as Record<string, unknown>;
  let objectsSection: Record<string, unknown> | undefined;
  if (Array.isArray(rootObj.qpdf) && rootObj.qpdf.length >= 2 && typeof rootObj.qpdf[1] === "object") {
    objectsSection = rootObj.qpdf[1] as Record<string, unknown>;
  } else if (typeof rootObj.objects === "object" && rootObj.objects !== null) {
    objectsSection = rootObj.objects as Record<string, unknown>;
  }
  if (!objectsSection) {
    throw new Error("Missing QPDF JSON objects section");
  }

  let rootRef: PdfCosRef | undefined;
  let infoRef: PdfCosRef | undefined;
  let trailer: PdfCosDict | undefined;

  for (const [objKey, rawEntry] of Object.entries(objectsSection)) {
    if (typeof rawEntry !== "object" || rawEntry === null) continue;
    const entry = rawEntry as Record<string, unknown>;
    if (objKey === "trailer") {
      const trVal = jsonToCosNode(entry.value);
      if (trVal.kind === "dict") {
        trailer = trVal;
        const rNode = dictGet(trVal, "Root");
        if (rNode?.kind === "ref") rootRef = rNode;
        const iNode = dictGet(trVal, "Info");
        if (iNode?.kind === "ref") infoRef = iNode;
      }
      continue;
    }
    const ref = parseJsonRefToken(objKey);
    if (!ref) continue;
    if ("stream" in entry && typeof entry.stream === "object" && entry.stream !== null) {
      const stObj = entry.stream as Record<string, unknown>;
      for (const name of ["data", "datafile"])
        if (Object.hasOwn(stObj, name) && typeof stObj[name] !== "string")
          throw new Error(`"stream.${name}" must be a string`);
      if (Object.hasOwn(stObj, "data") && Object.hasOwn(stObj, "datafile"))
        throw new Error('"stream" must have exactly one of "data" or "datafile"');
      const dictConverted = jsonToCosNode(stObj.dict ?? {});
      const stDict = dictConverted.kind === "dict" ? dictConverted : cosDict({});
      let streamBytes: Uint8Array;
      if (typeof stObj.data === "string") {
        streamBytes = decodeBytesBase64(stObj.data);
      } else if (typeof stObj.datafile === "string") {
        const df = files.get(stObj.datafile);
        if (!df) {
          throw new Error(`cannot open stream datafile ${stObj.datafile}`);
        }
        streamBytes = df;
      } else {
        const existing = targetObjects.get(ref.objectNumber)?.value;
        if (existing?.kind !== "stream")
          throw new Error('new "stream" must have exactly one of "data" or "datafile"');
        streamBytes = existing.rawBytes;
      }
      dictSet(stDict, "Length", cosNumber(streamBytes.byteLength));
      targetObjects.set(ref.objectNumber, {
        objectNumber: ref.objectNumber,
        generationNumber: ref.generationNumber,
        value: cosStream(streamBytes, { dict: stDict, compress: false }),
      });
    } else if ("value" in entry) {
      if (entry.value === null) {
        targetObjects.delete(ref.objectNumber);
      } else {
        targetObjects.set(ref.objectNumber, {
          objectNumber: ref.objectNumber,
          generationNumber: ref.generationNumber,
          value: jsonToCosNode(entry.value),
        });
      }
    }
  }

  if (!rootRef) {
    for (const obj of targetObjects.values()) {
      if (obj.value.kind === "dict") {
        const t = dictGet(obj.value, "Type");
        if (t?.kind === "name" && t.decoded === "Catalog") {
          rootRef = { kind: "ref", objectNumber: obj.objectNumber, generationNumber: obj.generationNumber };
          break;
        }
      }
    }
  }

  return { rootRef, infoRef, trailer };
}

function bytesToLatin1(bytes: Uint8Array): string {
  let out = "";
  for (let i = 0; i < bytes.length; i++) {
    out += String.fromCharCode(bytes[i]!);
  }
  return out;
}

function parseStrictJsonObjectSelector(
  raw: string
): { kind: "trailer" } | { kind: "obj"; objNum: number; genNum: number } | undefined {
  if (raw === "trailer") return { kind: "trailer" };
  if (raw.length === 0) return undefined;
  const commaIdx = raw.indexOf(",");
  const objStr = commaIdx >= 0 ? raw.slice(0, commaIdx) : raw;
  const genStr = commaIdx >= 0 ? raw.slice(commaIdx + 1) : "0";
  if (commaIdx >= 0 && genStr.includes(",")) return undefined;
  if (objStr.length === 0 || genStr.length === 0) return undefined;
  for (let i = 0; i < objStr.length; i++) {
    const c = objStr.charCodeAt(i);
    if (c < 0x30 || c > 0x39) return undefined;
  }
  for (let i = 0; i < genStr.length; i++) {
    const c = genStr.charCodeAt(i);
    if (c < 0x30 || c > 0x39) return undefined;
  }
  const objNum = Number.parseInt(objStr, 10);
  const genNum = Number.parseInt(genStr, 10);
  if (!Number.isSafeInteger(objNum) || objNum <= 0 || objNum > 2147483647) return undefined;
  if (!Number.isSafeInteger(genNum) || genNum < 0 || genNum > 65535) return undefined;
  return { kind: "obj", objNum, genNum };
}

function collectDocumentAttachments(doc: PdfDocument): { key: string; filename: string; reference: PdfCosRef | undefined; filespec: PdfCosNode; data: Uint8Array }[] {
  const entries: { key: string; filename: string; reference: PdfCosRef | undefined; filespec: PdfCosNode; data: Uint8Array }[] = [];
  const seenKeys = new Set<string>();
  const pushFilespec = (filespec: PdfCosNode | undefined, key: string) => {
    const fsDict = asDict(doc.cos.resolve(filespec));
    if (!fsDict || !filespec) return;
    const ufNode = doc.cos.resolve(dictGet(fsDict, "UF") ?? dictGet(fsDict, "F"));
    const fnStr = ufNode?.kind === "string" ? decodePdfString(ufNode) : key;
    if (seenKeys.has(key)) return;
    const efDict = asDict(doc.cos.resolve(dictGet(fsDict, "EF")));
    const streamReference = efDict
      ? dictGet(efDict, "UF") ?? dictGet(efDict, "F") ?? dictGet(efDict, "DOS") ?? dictGet(efDict, "Mac") ?? dictGet(efDict, "Unix")
      : undefined;
    const stNode = doc.cos.resolve(streamReference);
    if (stNode?.kind === "stream") {
      seenKeys.add(key);
      entries.push({ key, filename: fnStr, filespec, reference: asRef(streamReference), data: doc.cos.decodeStream(stNode) });
    }
  };
  const walkNames = (nodeDict: PdfCosDict | undefined, visited = new Set<number>()) => {
    if (!nodeDict) return;
    const namesArr = asArray(doc.cos.resolve(dictGet(nodeDict, "Names")));
    if (namesArr) {
      for (let idx = 0; idx + 1 < namesArr.items.length; idx += 2) {
        const kNode = doc.cos.resolve(namesArr.items[idx]);
        const keyStr = kNode?.kind === "string" ? decodePdfString(kNode) : `att_${idx}`;
        pushFilespec(namesArr.items[idx + 1], keyStr);
      }
    }
    const kidsArr = asArray(doc.cos.resolve(dictGet(nodeDict, "Kids")));
    if (kidsArr) {
      for (const kid of kidsArr.items) {
        if (kid.kind === "ref") {
          if (visited.has(kid.objectNumber)) continue;
          visited.add(kid.objectNumber);
        }
        walkNames(asDict(doc.cos.resolve(kid)), visited);
      }
    }
  };
  const rootDict = asDict(doc.cos.resolve(doc.cos.rootRef));
  const namesRoot = rootDict ? asDict(doc.cos.resolve(dictGet(rootDict, "Names"))) : undefined;
  walkNames(namesRoot ? asDict(doc.cos.resolve(dictGet(namesRoot, "EmbeddedFiles"))) : undefined);
  return entries;
}

function collectNumberTreeDicts(
  doc: PdfDocument,
  treeDict: PdfCosDict | undefined,
  visited = new Set<number>()
): { index: number; dict: PdfCosDict }[] {
  const out: { index: number; dict: PdfCosDict }[] = [];
  if (!treeDict) return out;
  const numsArr = asArray(doc.cos.resolve(dictGet(treeDict, "Nums")));
  if (numsArr) {
    for (let idx = 0; idx + 1 < numsArr.items.length; idx += 2) {
      const kNode = doc.cos.resolve(numsArr.items[idx]);
      const vDict = asDict(doc.cos.resolve(numsArr.items[idx + 1]));
      if (kNode?.kind === "number" && vDict) {
        out.push({ index: kNode.value, dict: vDict });
      }
    }
  }
  const kidsArr = asArray(doc.cos.resolve(dictGet(treeDict, "Kids")));
  if (kidsArr) {
    for (const kid of kidsArr.items) {
      if (kid.kind === "ref") {
        if (visited.has(kid.objectNumber)) continue;
        visited.add(kid.objectNumber);
      }
      out.push(...collectNumberTreeDicts(doc, asDict(doc.cos.resolve(kid)), visited));
    }
  }
  return out;
}

function decodePasswordLine(bytes: Uint8Array): string {
  const newline = bytes.indexOf(10);
  const line = new TextDecoder().decode(newline < 0 ? bytes : bytes.subarray(0, newline));
  return line.endsWith("\r") ? line.slice(0, -1) : line;
}

export async function runQpdfCli(
  argv: readonly string[],
  files: Map<string, Uint8Array>,
  readStdin?: () => Promise<void>,
  signal?: AbortSignal,
  options: QpdfCliOptions = {}
): Promise<QpdfCliResult> {
  signal?.throwIfAborted();
  const argumentsParser = parseQpdfArguments(argv, options.limits);
  let argument = argumentsParser.next();
  let stdinRead = false;
  while (!argument.done) {
    if (typeof argument.value !== "string" && argument.value.read === "-" && readStdin && !stdinRead) { await readStdin(); stdinRead = true; }
    signal?.throwIfAborted();
    argument = argumentsParser.next(typeof argument.value === "string" ? files.has(argument.value) : files.has(argument.value.read) ? new TextDecoder().decode(files.get(argument.value.read)!) : undefined);
  }
  const parsed = argument.value;
  if (parsed.result) return parsed.result;
  const { inputFile, pageSpecs, stampSpecs, addAttachmentSpecs, copyAttachmentsSpecs, updateFromJsonFile } = parsed.options;
  const usesStdin = parsed.options.passwordFile === "-" || inputFile === "-" || parsed.options.copyEncryption === "-" || updateFromJsonFile === "-" ||
    [...pageSpecs, ...stampSpecs, ...addAttachmentSpecs, ...copyAttachmentsSpecs].some(spec => spec.file === "-");
  if (readStdin && usesStdin && !stdinRead) await readStdin();
  const warnings = new Set<string>();
  const memoryBudget = options.limits?.maxMemoryBytes !== undefined || options.memoryBudget
    ? new PdfMemoryBudget(options.limits?.maxMemoryBytes, options.memoryBudget) : undefined;
  let steps: ReturnType<typeof executeQpdfCli> | undefined;
  try {
    memoryBudget?.reserve(files.size * 128);
    const staged = memoryBudget || parsed.options.recompressFlate || parsed.options.optimizeImages || parsed.options.compressionLevel !== undefined ? new Map(files) : files;
    steps = executeQpdfCli(parsed.options, staged, warnings, memoryBudget);
    let step = steps.next();
    while (!step.done) {
      await yieldTurn(signal);
      signal?.throwIfAborted();
      if (step.value) {
        const { cos, stream, rejectInvalidDistances } = step.value;
        try {
          const resolveParameter = (node: PdfCosNode): PdfCosNode => {
            const resolved = cos.resolve(node) ?? cosNull();
            return resolved.kind === "dict" ? { ...resolved, entries: resolved.entries.map(entry => ({ ...entry, value: cos.resolve(entry.value) ?? cosNull() })) } : resolved;
          };
          const entries = [];
          for (const key of ["Filter", "F", "DecodeParms", "DP"]) {
            const value = cos.resolve(dictGet(stream.dict, key));
            if (value) entries.push({ key: cosName(key), value: value.kind === "array" ? cosArray(value.items.map(resolveParameter)) : resolveParameter(value) });
          }
          for await (const chunk of decodePdfStreamChunks({ kind: "dict", entries }, async function* () { yield stream.rawBytes; }, { ...(memoryBudget ? { memoryBudget } : {}), ...(signal ? { signal } : {}), maxDecodedBytes: cos.maxDecompressedBytes, stopBeforeImageCodec: true, rejectInvalidDistances })) void chunk;
        } catch (error) { step = steps.throw(error); continue; }
      }
      step = steps.next();
    }
    const result = { ...step.value };
    if (warnings.size) {
      if (!parsed.options.noWarn) {
        result.stderr = [...warnings].join("") + result.stderr;
        if (!result.stderr.endsWith("qpdf: operation succeeded with warnings\n") && result.exitCode !== 2) result.stderr += "qpdf: operation succeeded with warnings\n";
      }
      if (result.exitCode === 0 && !parsed.options.warningExit0) result.exitCode = 3;
    }
    if (result.exitCode === 0 || result.exitCode === 3) for (const [path, bytes] of staged) files.set(path, bytes);
    return { ...result, stderr: parsed.stderr + result.stderr };
  } catch (error) {
    if (!(error instanceof QpdfPageRangeError) && !(error instanceof PdfError && (error.code === "E_CAPABILITY" || error.code === "E_PARSE"))) throw error;
    return { exitCode: 2, stdout: "", stderr: `${parsed.stderr}qpdf: ${error.message}\n` };
  } finally { try { steps?.return({ exitCode: 2, stdout: "", stderr: "" }); } finally { memoryBudget?.close(); } }
}

function* parseQpdfArguments(input: readonly string[], limits: Partial<QpdfLimits> = {}, expandFiles = true) {
  const argv: string[] = [];
  const encoder = new TextEncoder();
  let argumentBytes = 0, inputBytes = 0;
  const chargeArguments = (args: readonly string[]) => {
    for (const arg of args) argumentBytes += encoder.encode(arg).length + 1;
    if (argumentBytes > (limits.maxArgumentBytes ?? Infinity)) throw new RangeError("Argument byte limit exceeded");
  };
  const chargeInput = (text: string) => {
    inputBytes += encoder.encode(text).length;
    if (inputBytes > (limits.maxInputBytes ?? Infinity)) throw new RangeError("Input byte limit exceeded");
  };
  chargeArguments(input);
  for (const arg of input) {
    if (!expandFiles || !arg.startsWith("@")) { argv.push(arg); continue; }
    const path = arg.slice(1);
    const text: string | boolean | undefined = yield { read: path };
    if (typeof text !== "string") return { result: { exitCode: 2, stdout: "", stderr: `qpdf: cannot open ${path}\n` } };
    chargeInput(text);
    const lines = text.split("\n").map(line => line.endsWith("\r") ? line.slice(0, -1) : line).filter(line => line !== "");
    argumentBytes -= encoder.encode(arg).length + 1;
    chargeArguments(lines); argv.push(...lines);
  }
  const activeJobs = new Map<string, number>();
  let stderr = "";
  let check = false;
  let showNpages = false;
  let showPages = false;
  let withImages = false;
  let showEncryption = false;
  let isEncrypted = false;
  let requiresPassword = false;
  let showXref = false;
  let showObject: "trailer" | { objNum: number; genNum: number } | undefined;
  let filteredStreamData = false;
  let rawStreamData = false;
  let listAttachments = false;
  let verbose = false;
  let showAttachmentKey: string | undefined;
  let jsonVersion: number | undefined;
  let jsonOutput = false;
  const jsonKeys: string[] = [];
  const jsonObjectSelectors: Array<{ kind: "trailer" } | { kind: "obj"; objNum: number; genNum: number }> = [];
  let jsonStreamDataMode: "none" | "inline" | "file" = "none";
  let decodeLevel: "none" | "generalized" | "specialized" | "all" = "generalized";
  let jsonStreamPrefix: string | undefined;
  let jsonInput = false;
  let updateFromJsonFile: string | undefined;
  let removeInfo = false;
  let removeMetadata = false;
  let removeStructure = false;
  let removeAcroform = false;
  let emptyInput = false;
  let replaceInput = false;
  let qdf = false;
  let deterministicId = false;
  let coalesceContents = false;
  let generateAppearances = false;
  let normalizeContentFlag: boolean | undefined;
  let minVersion: string | undefined;
  let forceVersion: string | undefined;
  let objectStreamsMode: "preserve" | "disable" | "generate" = "preserve";
  let streamDataMode: "uncompress" | "compress" | "preserve" | undefined;
  let recompressFlate = false;
  let compressionLevel: number | undefined;
  let optimizeImagesFlag = false, keepInlineImages = false;
  let oiMinWidth = 128, oiMinHeight = 128, oiMinArea = 16384;
  let decrypt = false;
  let password: string | undefined;
  let passwordFile: string | undefined;
  let splitPagesGroup: number | undefined;
  let collateCounts: number[] | undefined;
  let linearize = false;
  let showLinearization: false | "show" | "check" | "both" = false;
  let flattenAnnotations: false | "all" | "print" | "screen" = false;
  let flattenRotation = false;
  let removeUnreferencedResources: "no" | "yes" | "auto" = "auto";
  let preserveUnreferenced = false;
  let externalizeInlineImages = false;
  let iiMinBytes = 1024;
  let removePageLabels = false;
  const pageLabelSpecs: string[] = [];
  const removeAttachmentKeys: string[] = [];
  const addAttachmentSpecs: AddAttachmentSpec[] = [];
  const copyAttachmentsSpecs: CopyAttachmentsSpec[] = [];
  const pageSpecs: PageSelectionSpec[] = [];
  const rotateSpecs = new Map<string, RotateSpec>();
  const stampSpecs: StampSpec[] = [];
  let encryptConfig: EncryptPdfOptions | undefined;
  let allowWeakCrypto = false;
  let copyEncryption: string | undefined;
  let encryptionFilePassword: string | Uint8Array | undefined;
  let passwordMode = "auto";
  let passwordIsHexKey = false;
  let showEncryptionKey = false;
  let warningExit0 = false;
  let noWarn = false;
  let suppressRecovery = false;
  let progress = false;
  const positional: string[] = [];

  for (let i = 0; i < argv.length; i++) {
    for (const [path, end] of activeJobs) if (i >= end) activeJobs.delete(path);
    const arg = argv[i]!;
    if (arg === "--help" || arg === "-h" || arg.startsWith("--help=")) return { result: qpdfHelp(arg.startsWith("--help=") ? arg.slice(7) : "") };
    if (arg === "--job-json-help") return { result: { exitCode: 0, stdout: jobJsonHelp, stderr: "" } };
    if (arg === "--show-crypto") return { result: { exitCode: 0, stdout: "@poe-code/pdf-ast\n", stderr: "" } };
    if (arg === "--copyright") return { result: { exitCode: 0, stdout: "Safe Bash qpdf implementation: MIT license. PDF runtime: @poe-code/pdf-ast; see its THIRD_PARTY_NOTICES.md for component licenses.\n", stderr: "" } };
    if (arg.startsWith("--job-json-file=")) {
      const path = arg.slice(16);
      if (activeJobs.has(path)) return { result: { exitCode: 2, stdout: "", stderr: `qpdf: recursive job JSON file ${path}\n` } };
      const text: string | boolean | undefined = yield { read: path };
      if (typeof text !== "string") return { result: { exitCode: 2, stdout: "", stderr: `qpdf: cannot open ${path}\n` } };
      chargeInput(text);
      try {
        const args = jobArguments(text);
        chargeArguments(args);
        for (const [file, end] of activeJobs) activeJobs.set(file, end + args.length - 1);
        activeJobs.set(path, i + args.length);
        argv.splice(i, 1, ...args); i--; continue;
      }
      catch (error) { if (error instanceof RangeError) throw error; return { result: { exitCode: 2, stdout: "", stderr: `qpdf: ${path}: ${error instanceof Error ? error.message : String(error)}\n` } }; }
    }
    if (arg === "--version") {
      return { result: {
        exitCode: 0,
        stdout: "qpdf version 11.9.1 (@poe-code/pdf-ast)\n",
        stderr: ""
      } };
    }
    if (arg === "--suppress-recovery") {
      suppressRecovery = true;
    } else if (arg === "--progress") {
      progress = true;
    } else if (arg === "--check") {
      check = true;
    } else if (arg === "--show-npages" || arg === "--npages") {
      showNpages = true;
    } else if (arg === "--show-pages") {
      showPages = true;
    } else if (arg === "--with-images") {
      withImages = true;
    } else if (arg === "--linearize") {
      linearize = true;
    } else if (arg === "--show-linearization" || arg === "--check-linearization") {
      const mode = arg === "--show-linearization" ? "show" : "check";
      showLinearization = !showLinearization || showLinearization === mode ? mode : "both";
    } else if (arg === "--collate") {
      collateCounts = [1];
    } else if (arg.startsWith("--collate=")) {
      if (arg.startsWith("--collate=,") || arg.endsWith(",")) {
        return { result: { exitCode: 2, stdout: "", stderr: "qpdf: --collate: trailing comma\n" } };
      }
      collateCounts = [];
      for (const value of arg.slice("--collate=".length).split(",")) {
        const count = Number.parseInt(value, 10);
        if (count < 0) return { result: { exitCode: 2, stdout: "", stderr: `qpdf: underflow converting ${value} to 64-bit unsigned integer\n` } };
        collateCounts.push(count === 0 ? 0 : Math.max(1, count || 1));
      }
    } else if (arg === "--flatten-rotation") {
      flattenRotation = true;
    } else if (arg === "--preserve-unreferenced") {
      preserveUnreferenced = true;
    } else if (arg === "--preserve-unreferenced-resources") {
      removeUnreferencedResources = "no";
    } else if (arg === "--remove-unreferenced-resources") {
      removeUnreferencedResources = "yes";
    } else if (arg.startsWith("--remove-unreferenced-resources=")) {
      const mode = arg.slice("--remove-unreferenced-resources=".length);
      if (mode === "yes" || mode === "auto" || mode === "no") {
        removeUnreferencedResources = mode;
      } else {
        return { result: { exitCode: 2, stdout: "", stderr: `qpdf: invalid remove-unreferenced-resources mode ${mode}\n` } };
      }
    } else if (arg === "--externalize-inline-images") {
      externalizeInlineImages = true;
    } else if (arg.startsWith("--ii-min-bytes=")) {
      const parsed = Number.parseInt(arg.slice("--ii-min-bytes=".length), 10);
      if (Number.isFinite(parsed) && parsed >= 0) {
        iiMinBytes = parsed;
      }
    } else if (arg === "--flatten-annotations") {
      flattenAnnotations = "all";
    } else if (arg.startsWith("--flatten-annotations=")) {
      const mode = arg.slice("--flatten-annotations=".length);
      if (mode !== "all" && mode !== "print" && mode !== "screen") {
        return { result: { exitCode: 2, stdout: "", stderr: "qpdf: --flatten-annotations must be given as --flatten-annotations={all,print,screen}\n" } };
      }
      flattenAnnotations = mode;
    } else if (
      arg === "--overlay" ||
      arg === "--underlay" ||
      arg.startsWith("--overlay=") ||
      arg.startsWith("--underlay=")
    ) {
      const isOverlay = arg.startsWith("--overlay");
      let stampFile = "";
      if (arg.includes("=")) {
        stampFile = arg.slice(arg.indexOf("=") + 1);
      } else if (i + 1 < argv.length) {
        stampFile = argv[++i]!;
      }
      const spec: StampSpec = {
        mode: isOverlay ? "overlay" : "underlay",
        file: stampFile,
        fromRange: "1-z",
        toRange: "1-z"
      };
      while (i + 1 < argv.length && argv[i + 1] !== "--") {
        const sub = argv[++i]!;
        if (sub.startsWith("--from=")) spec.fromRange = sub.slice("--from=".length);
        else if (sub.startsWith("--to=")) spec.toRange = sub.slice("--to=".length);
        else if (sub.startsWith("--repeat=")) spec.repeatRange = sub.slice("--repeat=".length);
        else if (sub.startsWith("--password=")) spec.password = sub.slice("--password=".length);
      }
      if (i + 1 < argv.length && argv[i + 1] === "--") {
        i++;
      }
      stampSpecs.push(spec);
    } else if (arg === "--show-encryption") {
      showEncryption = true;
    } else if (arg === "--is-encrypted") {
      isEncrypted = true;
    } else if (arg === "--requires-password") {
      requiresPassword = true;
    } else if (arg === "--show-xref") {
      showXref = true;
    } else if (arg.startsWith("--show-object=")) {
      const val = arg.slice("--show-object=".length);
      const [oStr, gStr] = val.split(",");
      showObject = val === "trailer" ? "trailer" : {
        objNum: Number.parseInt(oStr ?? "1", 10),
        genNum: Number.parseInt(gStr ?? "0", 10)
      };
    } else if (arg === "--filtered-stream-data") {
      filteredStreamData = true;
    } else if (arg === "--raw-stream-data") {
      rawStreamData = true;
    } else if (arg === "--verbose") {
      verbose = true;
    } else if (arg === "--list-attachments") {
      listAttachments = true;
    } else if (arg.startsWith("--show-attachment=")) {
      showAttachmentKey = arg.slice("--show-attachment=".length);
    } else if (arg.startsWith("--remove-attachment=")) {
      removeAttachmentKeys.push(arg.slice("--remove-attachment=".length));
    } else if (arg === "--add-attachment" || arg.startsWith("--add-attachment=")) {
      const attFile = arg.includes("=")
        ? arg.slice(arg.indexOf("=") + 1)
        : (argv[++i] ?? "");
      const baseName = attFile.slice(attFile.lastIndexOf("/") + 1) || "attachment";
      const spec: AddAttachmentSpec = {
        file: attFile,
        key: baseName,
        filename: baseName
      };
      while (i + 1 < argv.length && argv[i + 1] !== "--") {
        const sub = argv[++i]!;
        if (sub.startsWith("--key=")) {
          const k = sub.slice("--key=".length);
          spec.key = k.length > 0 ? k : baseName;
        }
        else if (sub.startsWith("--filename=")) spec.filename = sub.slice("--filename=".length);
        else if (sub.startsWith("--description=")) spec.description = sub.slice("--description=".length);
        else if (sub.startsWith("--mimetype=")) spec.mimetype = sub.slice("--mimetype=".length);
        else if (sub.startsWith("--creationdate=")) spec.creationdate = sub.slice("--creationdate=".length);
        else if (sub.startsWith("--moddate=")) spec.moddate = sub.slice("--moddate=".length);
        else if (sub === "--replace") spec.replace = true;
      }
      if (i + 1 < argv.length && argv[i + 1] === "--") i++;
      addAttachmentSpecs.push(spec);
    } else if (arg === "--copy-attachments-from" || arg.startsWith("--copy-attachments-from=")) {
      const srcFile = arg.includes("=")
        ? arg.slice(arg.indexOf("=") + 1)
        : (argv[++i] ?? "");
      const spec: CopyAttachmentsSpec = { file: srcFile, prefix: "" };
      while (i + 1 < argv.length && argv[i + 1] !== "--") {
        const sub = argv[++i]!;
        if (sub.startsWith("--prefix=")) spec.prefix = sub.slice("--prefix=".length);
        else if (sub.startsWith("--password=")) spec.password = sub.slice("--password=".length);
      }
      if (i + 1 < argv.length && argv[i + 1] === "--") i++;
      copyAttachmentsSpecs.push(spec);
    } else if (arg === "--remove-info") {
      removeInfo = true;
    } else if (arg === "--remove-metadata") {
      removeMetadata = true;
    } else if (arg === "--remove-structure") {
      removeStructure = true;
    } else if (arg === "--remove-acroform") {
      removeAcroform = true;
    } else if (arg === "--remove-page-labels") {
      removePageLabels = true;
    } else if (arg === "--set-page-labels") {
      while (i + 1 < argv.length && argv[i + 1] !== "--") {
        pageLabelSpecs.push(argv[++i]!);
      }
      if (i + 1 < argv.length && argv[i + 1] === "--") i++;
    } else if (arg === "--json-help" || arg.startsWith("--json-help=")) {
      const version = arg.includes("=") ? arg.slice(arg.indexOf("=") + 1) : "2";
      if (!["1", "2", "latest"].includes(version)) return { result: { exitCode: 2, stdout: "", stderr: `qpdf: invalid json version ${version}\n` } };
      const schema: Record<string, unknown> = version === "1" ? { ...jsonHelp, ...jsonHelpV1 } : jsonHelp;
      if (version === "1") delete schema.qpdf;
      return { result: { exitCode: 0, stdout: JSON.stringify(schema, null, 2) + "\n", stderr: "" } };
    } else if (arg === "--json-output" || arg.startsWith("--json-output=")) {
      const version = arg.includes("=") ? arg.slice(arg.indexOf("=") + 1) : "2";
      if (version !== "2" && version !== "latest") return { result: { exitCode: 2, stdout: "", stderr: `qpdf: invalid json-output version ${version}\n` } };
      jsonVersion = 2;
      jsonOutput = true;
    } else if (arg === "--json") {
      jsonVersion = 2;
    } else if (arg.startsWith("--json=")) {
      const vRaw = arg.slice("--json=".length);
      if (vRaw === "latest" || vRaw === "2") {
        jsonVersion = 2;
      } else if (vRaw === "1") {
        jsonVersion = 1;
      } else {
        return { result: { exitCode: 2, stdout: "", stderr: `qpdf: invalid json version ${vRaw}\n` } };
      }
    } else if (arg.startsWith("--json-key=")) {
      const k = arg.slice("--json-key=".length);
      const validKeys = new Set([
        "qpdf",
        "objects",
        "objectinfo",
        "pages",
        "pagelabels",
        "outlines",
        "acroform",
        "attachments",
        "encrypt"
      ]);
      if (!validKeys.has(k)) {
        return { result: { exitCode: 2, stdout: "", stderr: `qpdf: invalid json-key ${k}\n` } };
      }
      jsonKeys.push(k);
    } else if (arg.startsWith("--json-object=")) {
      const parsed = parseStrictJsonObjectSelector(arg.slice("--json-object=".length));
      if (!parsed) {
        return { result: { exitCode: 2, stdout: "", stderr: `qpdf: invalid json-object selector\n` } };
      }
      jsonObjectSelectors.push(parsed);
    } else if (arg.startsWith("--json-stream-data=")) {
      const m = arg.slice("--json-stream-data=".length);
      if (m === "none" || m === "inline" || m === "file") {
        jsonStreamDataMode = m;
      } else {
        return { result: { exitCode: 2, stdout: "", stderr: `qpdf: invalid json-stream-data mode ${m}\n` } };
      }
    } else if (arg.startsWith("--decode-level=")) {
      const level = arg.slice("--decode-level=".length);
      if (level !== "none" && level !== "generalized" && level !== "specialized" && level !== "all") {
        return { result: { exitCode: 2, stdout: "", stderr: `qpdf: invalid decode-level ${level}\n` } };
      }
      decodeLevel = level;
    } else if (arg.startsWith("--json-stream-prefix=")) {
      jsonStreamPrefix = arg.slice("--json-stream-prefix=".length);
    } else if (arg === "--json-input") {
      jsonInput = true;
    } else if (arg.startsWith("--update-from-json=")) {
      updateFromJsonFile = arg.slice("--update-from-json=".length);
    } else if (arg === "--empty") {
      emptyInput = true;
    } else if (arg === "--replace-input") {
      replaceInput = true;
    } else if (arg === "--coalesce-contents") {
      coalesceContents = true;
    } else if (arg === "--qdf") {
      qdf = true;
    } else if (arg === "--deterministic-id") {
      deterministicId = true;
    } else if (arg === "--generate-appearances") {
      generateAppearances = true;
    } else if (arg.startsWith("--normalize-content=")) {
      const v = arg.slice("--normalize-content=".length);
      if (v === "y") normalizeContentFlag = true;
      else if (v === "n") normalizeContentFlag = false;
      else return { result: { exitCode: 2, stdout: "", stderr: `qpdf: invalid normalize-content value ${v}\n` } };
    } else if (arg.startsWith("--compress-streams=")) {
      const v = arg.slice("--compress-streams=".length);
      if (v === "y") streamDataMode = "compress";
      else if (v === "n") streamDataMode = "uncompress";
      else return { result: { exitCode: 2, stdout: "", stderr: `qpdf: invalid compress-streams value ${v}\n` } };
    } else if (arg.startsWith("--min-version=") || arg.startsWith("--force-version=") || arg === "--min-version" || arg === "--force-version") {
      const separator = arg.indexOf("="), value = separator < 0 ? "" : arg.slice(separator + 1);
      const parts = value.split(".");
      if ((parts.length !== 2 && parts.length !== 3) || parts[0]!.length !== 1 || parts[0]! < "1" || parts[0]! > "9" || parts[1]!.length !== 1 || parts[1]! < "0" || parts[1]! > "9" || (parts[2] !== undefined && (!parts[2] || ![...parts[2]].every(char => char >= "0" && char <= "9") || !Number.isSafeInteger(Number(parts[2]))))) {
        return { result: { exitCode: 2, stdout: "", stderr: `qpdf: ${arg.split("=")[0]} requires a PDF version in major.minor[.extension-level] form\n` } };
      }
      if (arg.startsWith("--min-version=")) minVersion = value;
      else forceVersion = value;
    } else if (arg.startsWith("--object-streams=")) {
      const v = arg.slice("--object-streams=".length);
      if (v !== "preserve" && v !== "disable" && v !== "generate") {
        return { result: { exitCode: 2, stdout: "", stderr: `qpdf: invalid object-streams mode ${v}\n` } };
      }
      objectStreamsMode = v;
    } else if (arg === "--optimize-images") {
      optimizeImagesFlag = true;
    } else if (arg === "--keep-inline-images") {
      keepInlineImages = true;
    } else if (["--compression-level=", "--oi-min-width=", "--oi-min-height=", "--oi-min-area="].some(prefix => arg.startsWith(prefix))) {
      const equal = arg.indexOf("="), name = arg.slice(0, equal), text = arg.slice(equal + 1), value = Number(text);
      if (!text || ![...text].every(char => char >= "0" && char <= "9") || !Number.isSafeInteger(value) || (name === "--compression-level" && value > 9)) return { result: { exitCode: 2, stdout: "", stderr: `qpdf: invalid value for ${name}: ${text}\n` } };
      if (name === "--compression-level") compressionLevel = value;
      else if (name === "--oi-min-width") oiMinWidth = value;
      else if (name === "--oi-min-height") oiMinHeight = value;
      else oiMinArea = value;
    } else if (arg === "--recompress-flate") {
      recompressFlate = true;
    } else if (arg.startsWith("--stream-data=")) {
      const m = arg.slice("--stream-data=".length);
      if (m !== "uncompress" && m !== "compress" && m !== "preserve") {
        return { result: { exitCode: 2, stdout: "", stderr: `qpdf: invalid stream-data mode ${m}\n` } };
      }
      streamDataMode = m;
    } else if (arg === "--decrypt") {
      decrypt = true;
      copyEncryption = undefined;
    } else if (arg === "--no-warn") {
      noWarn = true;
    } else if (arg === "--warning-exit-0") {
      warningExit0 = true;
    } else if (arg.startsWith("--password-file=")) {
      passwordFile = arg.slice("--password-file=".length);
    } else if (arg.startsWith("--password=")) {
      passwordFile = undefined;
      password = arg.slice("--password=".length);
    } else if (arg === "--split-pages") {
      splitPagesGroup = 1;
    } else if (arg.startsWith("--split-pages=")) {
      const group = Number.parseInt(arg.slice("--split-pages=".length) || "1", 10);
      if (group < 0) {
        return { result: { exitCode: 2, stdout: "", stderr: `qpdf: integer out of range converting ${group} from a 4-byte signed type to a 8-byte unsigned type\n` } };
      }
      splitPagesGroup = group || undefined;
    } else if (arg.startsWith("--rotate=")) {
      const spec = arg.slice("--rotate=".length);
      const firstColon = spec.indexOf(":");
      const rawAngle = firstColon === -1 ? spec : spec.slice(0, firstColon);
      const rangePart = firstColon === -1 ? "1-z" : spec.slice(firstColon + 1);
      const relative = rawAngle.startsWith("+") || rawAngle.startsWith("-");
      const sign: 1 | -1 = rawAngle.startsWith("-") ? -1 : 1;
      const absDeg = Math.abs(Number.parseInt(rawAngle, 10) || 0) % 360;
      if (absDeg % 90 !== 0) {
        return { result: { exitCode: 2, stdout: "", stderr: `qpdf: invalid parameter to rotate (angle must be a multiple of 90): ${spec}\n` } };
      }
      rotateSpecs.set(rangePart || "1-z", {
        angle: absDeg as 0 | 90 | 180 | 270,
        relative,
        sign,
        range: rangePart || "1-z"
      });
    } else if (arg === "--pages") {
      i++;
      while (i < argv.length && argv[i] !== "--") {
        const fileToken = argv[i]!.startsWith("--file=") ? argv[i]!.slice("--file=".length) : argv[i]!;
        let filePw: string | undefined;
        let rangeToken = "1-z";
        if (i + 1 < argv.length && argv[i + 1]!.startsWith("--password=")) {
          filePw = argv[++i]!.slice("--password=".length);
        }
        if (argv[i + 1]?.startsWith("--range=")) {
          rangeToken = argv[++i]!.slice("--range=".length);
        } else if (i + 1 < argv.length && argv[i + 1] !== "--" && argv[i + 1] !== "." && !argv[i + 1]!.startsWith("--file=")) {
          const candidate = argv[i + 1]!;
          let isFile = false;
          try {
            // QPDF tries range syntax before checking whether a file can open.
            iterateQpdfPageRange(candidate, undefined).next();
          } catch (error) {
            if (!(error instanceof QpdfPageRangeError)) throw error;
            const exists: boolean | string | undefined = yield candidate;
            isFile = exists === true;
          }
          if (!isFile) rangeToken = argv[++i]!;
        }
        if (argv[i + 1]?.startsWith("--password=")) {
          filePw = argv[++i]!.slice("--password=".length);
        }
        pageSpecs.push({
          file: fileToken,
          ...(filePw !== undefined ? { password: filePw } : {}),
          range: rangeToken || "1-z"
        });
        i++;
      }
    } else if (arg.startsWith("--copy-encryption=")) {
      copyEncryption = arg.slice("--copy-encryption=".length);
      encryptConfig = undefined;
      decrypt = false;
    } else if (arg.startsWith("--encryption-file-password=")) {
      encryptionFilePassword = arg.slice("--encryption-file-password=".length);
    } else if (arg.startsWith("--password-mode=")) {
      passwordMode = arg.slice("--password-mode=".length);
      if (!["auto", "unicode", "bytes", "hex-bytes"].includes(passwordMode)) return { result: { exitCode: 2, stdout: "", stderr: "qpdf: --password-mode must be auto, unicode, bytes, or hex-bytes\n" } };
    } else if (arg === "--password-is-hex-key") {
      passwordIsHexKey = true;
    } else if (arg === "--show-encryption-key") {
      showEncryptionKey = true;
    } else if (arg === "--allow-weak-crypto") {
      allowWeakCrypto = true;
    } else if (arg === "--encrypt") {
      let userPassword = "", ownerPassword = "", bits: string | undefined;
      const next = argv[i + 1] ?? "";
      if (next.startsWith("--user-password=") || next.startsWith("--owner-password=") || next.startsWith("--bits=")) {
        while (i + 1 < argv.length) {
          const sub = argv[i + 1]!;
          if (sub.startsWith("--user-password=")) userPassword = sub.slice("--user-password=".length);
          else if (sub.startsWith("--owner-password=")) ownerPassword = sub.slice("--owner-password=".length);
          else break;
          i++;
        }
        if (argv[i + 1]?.startsWith("--bits=")) bits = argv[++i]!.slice("--bits=".length);
      } else {
        userPassword = argv[++i] ?? "";
        ownerPassword = argv[++i] ?? "";
        bits = argv[++i];
      }
      if (bits !== "40" && bits !== "128" && bits !== "256") {
        return { result: { exitCode: 2, stdout: "", stderr: "qpdf: encryption key length must be 40, 128, or 256\n" } };
      }
      const cfg = {
        revision: (bits === "40" ? 2 : bits === "128" ? 3 : 6) as 2 | 3 | 6,
        encryptMetadata: true,
        userPassword,
        ownerPassword,
        permissions: {
          print: true,
          printHighRes: true,
          modify: true,
          copy: true,
          addNotes: true,
          fillForms: true,
          assemble: true,
          extractAccessibility: true
        }
      };
      i++;
      while (i < argv.length && argv[i] !== "--") {
        const sub = argv[i]!;
        if (bits === "40" && (sub === "--print=y" || sub === "--print=n")) cfg.permissions.print = sub === "--print=y";
        else if (bits === "40" && (sub === "--modify=y" || sub === "--modify=n")) cfg.permissions.modify = sub === "--modify=y";
        else if (["--print=none", "--print=low", "--print=full"].includes(sub)) {
          cfg.permissions.print = sub !== "--print=none";
          cfg.permissions.printHighRes = sub === "--print=full";
        } else if (["--modify=none", "--modify=assembly", "--modify=form", "--modify=annotate", "--modify=all"].includes(sub)) {
          cfg.permissions.modify = sub === "--modify=all";
          cfg.permissions.addNotes = sub === "--modify=annotate" || sub === "--modify=all";
          cfg.permissions.fillForms = sub !== "--modify=none" && sub !== "--modify=assembly";
          cfg.permissions.assemble = sub !== "--modify=none";
        } else if (sub === "--modify-other=n" || sub === "--modify-other=y") cfg.permissions.modify = sub === "--modify-other=y";
        else if (sub === "--accessibility=n" || sub === "--accessibility=y") {
          if (cfg.revision === 6) {
            if (sub === "--accessibility=n") stderr += "qpdf: -accessibility=n is ignored for modern encryption formats\n";
          } else cfg.permissions.extractAccessibility = sub === "--accessibility=y";
        } else if (sub === "--extract=n" || sub === "--extract=y") cfg.permissions.copy = sub === "--extract=y";
        else if (sub === "--annotate=n" || sub === "--annotate=y") cfg.permissions.addNotes = sub === "--annotate=y";
        else if (sub === "--assemble=n" || sub === "--assemble=y") cfg.permissions.assemble = sub === "--assemble=y";
        else if (sub === "--form=n" || sub === "--form=y") cfg.permissions.fillForms = sub === "--form=y";
        else if (sub === "--cleartext-metadata") cfg.encryptMetadata = false;
        else {
          return { result: { exitCode: 2, stdout: "", stderr: `qpdf: unrecognized argument ${sub} (${bits}-bit-encryption options must be terminated with --)\n` } };
        }
        i++;
      }
      encryptConfig = cfg;
      copyEncryption = undefined;
      decrypt = false;
    } else if (!arg.startsWith("-") || arg === "-") {
      positional.push(arg);
    } else {
      return { result: { exitCode: 2, stdout: "", stderr: `qpdf: unrecognized argument ${arg}\n` } };
    }
  }

  if (positional.length > 2) {
    return { result: { exitCode: 2, stdout: "", stderr: `qpdf: unknown argument ${positional[2]}\n` } };
  }

  if (jsonOutput) {
    if (!argv.some(arg => arg.startsWith("--decode-level="))) decodeLevel = "none";
    if (!argv.some(arg => arg.startsWith("--json-stream-data="))) jsonStreamDataMode = "inline";
    if (!jsonKeys.includes("qpdf")) jsonKeys.push("qpdf");
  }

  if (passwordMode === "hex-bytes") {
    try {
      for (const spec of [...pageSpecs, ...stampSpecs, ...copyAttachmentsSpecs]) if (typeof spec.password === "string") spec.password = decodeHexKey(spec.password);
      if (typeof encryptionFilePassword === "string") encryptionFilePassword = decodeHexKey(encryptionFilePassword);
    } catch (error) {
      if (!(error instanceof PdfError)) throw error;
      return { result: { exitCode: 2, stdout: "", stderr: `qpdf: ${error.message}\n` } };
    }
  }
  if (encryptConfig) {
    try {
      encryptConfig = { ...encryptConfig, userPassword: encryptionPassword(String(encryptConfig.userPassword ?? ""), passwordMode, encryptConfig.revision ?? 6), ownerPassword: encryptionPassword(String(encryptConfig.ownerPassword ?? ""), passwordMode, encryptConfig.revision ?? 6) };
    } catch (error) {
      if (!(error instanceof PdfError)) throw error;
      return { result: { exitCode: 2, stdout: "", stderr: `qpdf: ${error.message}\n` } };
    }
  }
  if (encryptConfig && encryptConfig.revision !== 6 && !allowWeakCrypto) {
    return { result: { exitCode: 2, stdout: "", stderr: "qpdf: refusing to write a file with RC4, a weak cryptographic algorithm; use --allow-weak-crypto to enable weak encryption\n" } };
  }

  if (collateCounts !== undefined && collateCounts.length > 1 && collateCounts.length !== pageSpecs.length) {
    return { result: { exitCode: 2, stdout: "", stderr: "qpdf: --pages: if --collate has more than one value, it must have one value per page specification\n" } };
  }
  if (collateCounts?.every(count => count === 0)) collateCounts = undefined;

  if (forceVersion && comparePdfVersions(forceVersion, "1.5") < 0) objectStreamsMode = "disable";
  // AES-256 requires PDF 1.7 extensions or PDF 2.0. Plain older versions
  // disable incompatible encryption, as native qpdf does.
  if (forceVersion && encryptConfig && comparePdfVersions(forceVersion, encryptConfig.revision === 2 ? "1.3" : encryptConfig.revision === 3 ? "1.4" : "1.7.8") < 0) encryptConfig = undefined;

  const inputFile = emptyInput ? undefined : positional[0];
  const outputFile = emptyInput ? positional[0] : positional[1];

  if (splitPagesGroup !== undefined) {
    if (replaceInput) return { result: { exitCode: 2, stdout: "", stderr: "qpdf: --split-pages may not be used with --replace-input\n" } };
    if (outputFile === "-") return { result: { exitCode: 2, stdout: "", stderr: "qpdf: --split-pages may not be used when writing to standard output\n" } };
  }

  return { stderr, options: {
    copyEncryption,
    encryptionFilePassword,
    passwordIsHexKey,
    passwordMode,
    showEncryptionKey,
    check,
    showNpages,
    showPages,
    withImages,
    showEncryption,
    isEncrypted,
    requiresPassword,
    showXref,
    showObject,
    filteredStreamData,
    rawStreamData,
    listAttachments,
    verbose,
    showAttachmentKey,
    jsonVersion,
    jsonOutput,
    jsonKeys,
    jsonObjectSelectors,
    jsonStreamDataMode,
    decodeLevel,
    jsonStreamPrefix,
    jsonInput,
    updateFromJsonFile,
    removeInfo,
    removeMetadata,
    removeStructure,
    removeAcroform,
    emptyInput,
    replaceInput,
    qdf,
    deterministicId,
    generateAppearances,
    normalizeContentFlag,
    coalesceContents,
    objectStreamsMode,
    minVersion,
    forceVersion,
    streamDataMode: streamDataMode ?? (qdf ? "uncompress" : "compress"),
    recompressFlate,
    compressionLevel,
    optimizeImages: optimizeImagesFlag, oiMinWidth, oiMinHeight, oiMinArea,
    decrypt,
    passwordFile,
    password,
    splitPagesGroup,
    collateCounts,
    linearize,
    showLinearization: showLinearization as false | "show" | "check" | "both",
    flattenAnnotations,
    flattenRotation,
    removeUnreferencedResources,
    preserveUnreferenced,
    externalizeInlineImages: externalizeInlineImages || (optimizeImagesFlag && !keepInlineImages),
    iiMinBytes,
    removePageLabels,
    pageLabelSpecs,
    removeAttachmentKeys,
    addAttachmentSpecs,
    copyAttachmentsSpecs,
    pageSpecs,
    // QPDF keeps the last option for each range text, then applies sorted keys.
    rotateSpecs: [...rotateSpecs.keys()].sort().map(range => rotateSpecs.get(range)!),
    stampSpecs,
    encryptConfig,
    warningExit0,
    suppressRecovery,
    progress,
    noWarn,
    inputFile,
    outputFile
  } };
}

export function runQpdfCliSync(
  argv: readonly string[],
  files: Map<string, Uint8Array>,
  options: QpdfCliOptions = {}
): QpdfCliResult {
  const argumentsParser = parseQpdfArguments(argv, options.limits);
  let argument = argumentsParser.next();
  while (!argument.done) argument = argumentsParser.next(typeof argument.value === "string" ? files.has(argument.value) : files.has(argument.value.read) ? new TextDecoder().decode(files.get(argument.value.read)!) : undefined);
  const parsed = argument.value;
  if (parsed.result) return parsed.result;
  const warnings = new Set<string>();
  const memoryBudget = options.limits?.maxMemoryBytes !== undefined || options.memoryBudget
    ? new PdfMemoryBudget(options.limits?.maxMemoryBytes, options.memoryBudget) : undefined;
  let steps: ReturnType<typeof executeQpdfCli> | undefined;
  try {
    memoryBudget?.reserve(files.size * 128);
    const staged = memoryBudget || parsed.options.recompressFlate || parsed.options.optimizeImages || parsed.options.compressionLevel !== undefined ? new Map(files) : files;
    steps = executeQpdfCli(parsed.options, staged, warnings, memoryBudget);
    let step = steps.next();
    while (!step.done) {
      if (step.value) {
        const { cos, stream, rejectInvalidDistances } = step.value;
        try { decodeStreamObject(stream, cos.maxDecompressedBytes, node => cos.resolve(node), rejectInvalidDistances, cos.memory); }
        catch (error) { step = steps.throw(error); continue; }
      }
      step = steps.next();
    }
    const result = { ...step.value };
    if (warnings.size) {
      if (!parsed.options.noWarn) {
        result.stderr = [...warnings].join("") + result.stderr;
        if (!result.stderr.endsWith("qpdf: operation succeeded with warnings\n") && result.exitCode !== 2) result.stderr += "qpdf: operation succeeded with warnings\n";
      }
      if (result.exitCode === 0 && !parsed.options.warningExit0) result.exitCode = 3;
    }
    if (result.exitCode === 0 || result.exitCode === 3) for (const [path, bytes] of staged) files.set(path, bytes);
    return { ...result, stderr: parsed.stderr + result.stderr };
  } catch (error) {
    if (!(error instanceof QpdfPageRangeError) && !(error instanceof PdfError && (error.code === "E_CAPABILITY" || error.code === "E_PARSE"))) throw error;
    return { exitCode: 2, stdout: "", stderr: `${parsed.stderr}qpdf: ${error.message}\n` };
  } finally { try { steps?.return({ exitCode: 2, stdout: "", stderr: "" }); } finally { memoryBudget?.close(); } }
}

type QpdfArguments = ReturnType<typeof parseQpdfArguments> extends Generator<unknown, infer Result, never> ? Result : never;

function* executeQpdfCli(
  options: NonNullable<QpdfArguments["options"]>,
  files: Map<string, Uint8Array>,
  warnings: Set<string>,
  memoryBudget?: PdfMemoryBudget
): Generator<void | { cos: ParsedCosDocument; stream: PdfCosStream; rejectInvalidDistances: boolean }, QpdfCliResult> {
  const {
    check,
    showNpages,
    showPages,
    withImages,
    showEncryption,
    isEncrypted,
    requiresPassword,
    showXref,
    showObject,
    filteredStreamData,
    rawStreamData,
    listAttachments,
    verbose,
    showAttachmentKey,
    jsonVersion,
    jsonOutput,
    jsonKeys,
    jsonObjectSelectors,
    jsonStreamDataMode,
    decodeLevel,
    jsonStreamPrefix,
    jsonInput,
    updateFromJsonFile,
    removeInfo,
    removeMetadata,
    removeStructure,
    removeAcroform,
    emptyInput,
    replaceInput,
    qdf,
    deterministicId,
    generateAppearances,
    normalizeContentFlag,
    coalesceContents,
    objectStreamsMode,
    minVersion,
    forceVersion,
    streamDataMode,
    recompressFlate,
    compressionLevel,
    decrypt,
    splitPagesGroup,
    collateCounts,
    linearize,
    showLinearization,
    flattenAnnotations,
    flattenRotation,
    removeUnreferencedResources,
    preserveUnreferenced,
    externalizeInlineImages,
    iiMinBytes,
    removePageLabels,
    pageLabelSpecs,
    removeAttachmentKeys,
    addAttachmentSpecs,
    copyAttachmentsSpecs,
    pageSpecs,
    rotateSpecs,
    stampSpecs,
    encryptConfig,
    warningExit0,
    noWarn,
    inputFile,
    outputFile
  } = options;

  let password: string | Uint8Array | undefined = options.password;
  if (options.passwordFile !== undefined) {
    const bytes = files.get(options.passwordFile);
    if (!bytes) return { exitCode: 2, stdout: "", stderr: `qpdf: cannot open ${options.passwordFile}\n` };
    password = decodePasswordLine(bytes);
  }

  const encryptionKey = options.passwordIsHexKey ? decodeHexKey(password ?? "") : undefined;
  if (options.passwordMode === "hex-bytes" && !options.passwordIsHexKey && password !== undefined) password = decodeHexKey(password);
  const memory = memoryBudget ? new PdfMemoryArena(memoryBudget) : undefined;
  const loadBytes = (filePath: string): Uint8Array | undefined => {
    if (filePath === "." && inputFile) return files.get(inputFile);
    return files.get(filePath);
  };

  // Handle predicates first
  if (isEncrypted || requiresPassword) {
    if (!inputFile) {
      return { exitCode: 2, stdout: "", stderr: "qpdf: an input file is required\n" };
    }
    const raw = loadBytes(inputFile);
    if (!raw) {
      return { exitCode: 2, stdout: "", stderr: `qpdf: cannot open ${inputFile}\n` };
    }
    try {
      const document = yield* parseCosDocumentSteps(raw, { memoryBudget, encryptionKey, password: password ?? "", onWarning: message => checkRecoveryWarning(message, options.suppressRecovery), recovery: options.suppressRecovery ? "strict" : "repair", streamRecovery: "qpdf", xrefMode: "qpdf" });
      return { exitCode: document.encryption ? (isEncrypted ? 0 : 3) : 2, stdout: "", stderr: "" };
    } catch (error) {
      if (error instanceof PdfError && error.code === "E_LIMIT") throw error;
      if (error instanceof PdfPasswordError) return { exitCode: 0, stdout: "", stderr: "" };
      if (error instanceof PdfError && error.code !== "E_LIMIT") return { exitCode: 2, stdout: "", stderr: `qpdf: ${inputFile}: ${error.message}\n` };
      throw error;
    }
  }

  let baseDoc: PdfDocument;
  const onWarning = (message: string, file = inputFile ?? "empty") => { checkRecoveryWarning(message, options.suppressRecovery); warnings.add(`WARNING: ${file}: ${message}\n`); };

  if (emptyInput) {
    baseDoc = PdfDocument.create({ memoryBudget });
  } else {
    if (!inputFile) {
      return { exitCode: 2, stdout: "", stderr: "qpdf: an input file is required\n" };
    }
    const raw = loadBytes(inputFile);
    if (!raw) {
      return { exitCode: 2, stdout: "", stderr: `qpdf: cannot open ${inputFile}\n` };
    }
    if (jsonInput) {
      try {
        memoryBudget?.reserve(raw.length * 256);
        const parsedJson = JSON.parse(new TextDecoder().decode(raw));
        const objectsMap = new Map<number, { objectNumber: number; generationNumber: number; value: PdfCosNode }>();
        const { rootRef, infoRef, trailer } = applyQpdfJsonObjects(objectsMap, parsedJson, files);
        const id = trailer && dictGet(trailer, "ID");
        if (!rootRef) {
          return { exitCode: 2, stdout: "", stderr: `qpdf: ${inputFile}: missing trailer /Root\n` };
        }
        const rebuiltBytes = (yield* serializeCosDocumentSteps({
      memory,
          objects: [...objectsMap.values()],
          rootRef,
          infoRef,
          trailer,
          idArray: id?.kind === "array" ? id : undefined,
        }));
        baseDoc = (yield* PdfDocument.loadSteps(rebuiltBytes, { memoryBudget }));
      } catch (err) {
      if (err instanceof PdfError && err.code === "E_LIMIT") throw err;
        const msg = err instanceof Error ? err.message : String(err);
        return { exitCode: 2, stdout: "", stderr: `qpdf: ${inputFile}: ${msg}\n` };
      }
    } else {
      try {
        baseDoc = (yield* PdfDocument.loadSteps(raw, { memoryBudget, encryptionKey, recovery: options.suppressRecovery ? "strict" : "repair", xrefMode: "qpdf", streamRecovery: "qpdf", onWarning, ...(password !== undefined ? { password } : {}) }));
      } catch (error) {
      if (error instanceof PdfError && error.code === "E_LIMIT") throw error;
        if (options.suppressRecovery && error instanceof PdfError && error.code === "E_PARSE") return { exitCode: 2, stdout: "", stderr: `qpdf: ${inputFile}: ${error.message}\n` };
        if (showEncryption && !check && !showNpages && error instanceof PdfPasswordError) {
          return { exitCode: 0, stdout: encryptionReport(error), stderr: "" };
        }
        try {
          baseDoc = (yield* PdfDocument.loadSteps(raw, { memoryBudget,
            encryptionKey,
            ...(password !== undefined ? { password } : {}),
            onWarning, recovery: options.suppressRecovery ? "strict" : "repair", streamRecovery: "qpdf", xrefMode: "qpdf"
          }));
          onWarning("Recovered damaged PDF");
        } catch (err) {
      if (err instanceof PdfError && err.code === "E_LIMIT") throw err;
          if (showEncryption && !check && !showNpages && err instanceof PdfPasswordError) {
            return { exitCode: 0, stdout: encryptionReport(err), stderr: "" };
          }
          const msg = err instanceof PdfPasswordError ? "invalid password" : err instanceof Error ? err.message : String(err);
          return { exitCode: 2, stdout: "", stderr: `qpdf: ${inputFile}: ${msg}\n` };
        }
      }
    }
  }

  const documentError = qpdfDocumentError(baseDoc);
  if (documentError) return { exitCode: 2, stdout: "", stderr: `qpdf: ${inputFile ?? "empty"}: ${documentError}\n` };

  if (updateFromJsonFile !== undefined) {
    const jsonRaw = loadBytes(updateFromJsonFile);
    if (!jsonRaw) {
      return { exitCode: 2, stdout: "", stderr: `qpdf: cannot open ${updateFromJsonFile}\n` };
    }
    try {
      memoryBudget?.reserve(jsonRaw.length * 256);
      const parsedJson = JSON.parse(new TextDecoder().decode(jsonRaw));
      const { rootRef, infoRef, trailer } = applyQpdfJsonObjects(baseDoc.cos.objects, parsedJson, files);
      if (trailer) {
        baseDoc.cos.trailer = trailer;
        const id = dictGet(trailer, "ID");
        baseDoc.cos.idArray = id?.kind === "array" ? id : undefined;
      }
      if (rootRef) baseDoc.cos.rootRef = rootRef;
      if (infoRef) baseDoc.cos.infoRef = infoRef;
    } catch (err) {
      if (err instanceof PdfError && err.code === "E_LIMIT") throw err;
      const msg = err instanceof Error ? err.message : String(err);
      return { exitCode: 2, stdout: "", stderr: `qpdf: ${updateFromJsonFile}: ${msg}\n` };
    }
    const updatedBytes = (yield* serializeCosDocumentSteps({
      memory,
      objects: [...baseDoc.cos.objects.values()],
      trailer: baseDoc.cos.trailer,
      idArray: baseDoc.cos.idArray,
      rootRef: baseDoc.cos.rootRef,
      infoRef: baseDoc.cos.infoRef,
    }));
    baseDoc = (yield* PdfDocument.loadSteps(updatedBytes, { memoryBudget }));
  }

  const effectiveStreamPrefix = jsonStreamPrefix || (outputFile && outputFile !== "-" ? outputFile : undefined);
  if (jsonVersion !== undefined && jsonStreamDataMode === "file" && !effectiveStreamPrefix) {
    return { exitCode: 2, stdout: "", stderr: "qpdf: --json-stream-data=file requires --json-stream-prefix or an output file\n" };
  }

  if (check || jsonVersion !== undefined || linearize || showPages || qdf || rotateSpecs.length || flattenAnnotations || generateAppearances || pageLabelSpecs.length) {
    for (let index = 0; index < baseDoc.getPageCount(); index++) {
      const page = baseDoc.getPage(index), visited = new Set<PdfCosDict>();
      let current: PdfCosDict | undefined = page.dict, hasMediaBox = false;
      let resources: PdfCosNode | undefined;
      while (current && !visited.has(current)) {
        visited.add(current);
        const box = baseDoc.cos.resolve(dictGet(current, "MediaBox"));
        if (box && box.kind !== "null") hasMediaBox = true;
        if (!resources || resources.kind === "null") resources = baseDoc.cos.resolve(dictGet(current, "Resources"));
        current = baseDoc.cos.resolveDict(dictGet(current, "Parent"));
      }
      if (!hasMediaBox) {
        onWarning(`page ${index + 1}: MediaBox is undefined; setting to letter / ANSI A`);
        dictSet(page.dict, "MediaBox", cosArray([0, 0, 612, 792].map(value => cosNumber(value))));
      }
      if (resources?.kind !== "dict") {
        onWarning(`page ${index + 1}: Resources is missing or invalid; repairing`);
        dictSet(page.dict, "Resources", cosDict({}));
      }
    }
  }

  // Inspection modes
  let inspection = "", linearizationOutput = "";
  let inspectionBytes: Uint8Array | undefined;
  let linearizationWarning: string | undefined;
  let isLin = false;
  if (showLinearization || check) {
    const cos = baseDoc.cos;
    let linDict: PdfCosDict | undefined;
    for (const obj of cos.objects.values()) {
      const d = asDict(obj.value);
      if (d && dictGet(d, "Linearized") !== undefined) {
        linDict = d;
        break;
      }
    }
    const headerOffset = Math.max(0, new TextDecoder("latin1").decode(cos.bytes.subarray(0, 1024)).indexOf("%PDF-"));
    const declaredLength = cos.resolve(linDict && dictGet(linDict, "L"));
    // Incremental saves leave the old linearization dictionary in the file.
    if (declaredLength?.kind !== "number" || declaredLength.value !== cos.bytes.length - headerOffset) linDict = undefined;
    isLin = linDict !== undefined;
    if (!linDict && showLinearization) {
      linearizationOutput = `${inputFile ?? "empty"} is not linearized\n`.repeat(showLinearization === "both" ? 2 : 1);
    }
    if (linDict) {
      const numVal = (k: string, fb = 0) => {
        const n = cos.resolve(dictGet(linDict!, k));
        return n?.kind === "number" ? n.value : fb;
      };
      const hArr = cos.resolveArray(dictGet(linDict, "H"));
      const hint = (index: number) => {
        const value = cos.resolve(hArr?.items[index]);
        return value?.kind === "number" ? value.value : 0;
      };
      const h0 = hint(0), h1 = hint(1);
      const values = { file_size: numVal("L"), first_page_object: numVal("O"), first_page_end: numVal("E"), npages: baseDoc.getPageCount(), xref_zero_offset: numVal("T"), first_page: numVal("P"), H_offset: h0, H_length: h1 };
      let hintStream;
      for (const object of cos.objects.values()) if (object.span?.start === h0 + headerOffset && object.value.kind === "stream") { hintStream = object.value; break; }
      const hintBytes = hintStream ? cos.decodeStream(hintStream) : new Uint8Array();
      const shared = hintStream && cos.resolve(dictGet(hintStream.dict, "S")), outline = hintStream && cos.resolve(dictGet(hintStream.dict, "O"));
      const validation = checkLinearization(values, cos.bytes.length - headerOffset, numVal("N"), hintBytes.length, shared?.kind === "number" ? shared.value : 0,
        (cos.revisions.at(-1)?.xrefOffset ?? headerOffset) - headerOffset, outline?.kind === "number" ? outline.value : undefined);
      let step = validation.next();
      const pages = baseDoc.getPages();
      while (!step.done) {
        yield;
        const request = step.value;
        let bytes: Uint8Array = new Uint8Array();
        if (!("kind" in request)) bytes = hintBytes.subarray(request.offset, request.offset + request.length);
        else if (request.kind === "file") bytes = cos.bytes.subarray(request.offset + headerOffset, request.offset + headerOffset + request.length);
        else if (request.kind === "xref") {
          for (const revision of cos.revisions) {
            let compressed = false;
            for (const entry of revision.entries.values()) {
              yield;
              if (entry.type === "compressed") compressed = true;
              else if (compressed && entry.type === "uncompressed") { request.unordered = true; break; }
            }
            if (request.unordered) break;
          }
        } else if (request.kind === "layout") {
          const root = cos.rootRef;
          if (root?.kind === "ref") {
            const assignments = linearizationAssignments(root, cos.revisions[0]?.trailer ?? cosDict({ Root: root, ...(cos.infoRef ? { Info: cos.infoRef } : {}) }), false);
            const entries = new Map(cos.revisions.flatMap(revision => [...revision.entries]).reverse());
            let assignment = assignments.next();
            while (!assignment.done) {
              yield;
              if (typeof assignment.value === "string") { assignment = assignments.next(undefined); continue; }
              const object = cos.objects.get(assignment.value.objectNumber);
              const entry = entries.get(assignment.value.objectNumber);
              assignment = assignments.next(object ? { value: object.value, container: entry?.objectStreamNumber } : undefined);
            }
            if (assignment.value) request.layout = assignment.value;
          }
        } else {
          const number = request.kind === "page" ? pages[request.number]?.ref.objectNumber : request.number;
          const object = number === undefined ? undefined : cos.objects.get(number);
          if (object?.span) { request.objectNumber = object.objectNumber; request.start = object.span.start - headerOffset; request.end = object.span.end - headerOffset; }
        }
        step = validation.next(bytes);
      }
      linearizationWarning = step.value.length ? step.value.map(message => `WARNING: ${inputFile ?? "empty"}: ${message}\n`).join("") : undefined;
      if (showLinearization === "check") linearizationOutput = linearizationWarning ? "" : `${inputFile ?? "empty"}: no linearization errors\n`;
      else if (showLinearization) {
        const report = linearizationReport(inputFile ?? "empty", values, hintBytes.length, shared?.kind === "number" ? shared.value : 0, outline?.kind === "number" ? outline.value : undefined);
        let out = showLinearization === "both" && !linearizationWarning ? `${inputFile ?? "empty"}: no linearization errors\n` : "", step = report.next();
        while (!step.done) {
          yield;
          if (typeof step.value === "string") { out += step.value; step = report.next(new Uint8Array()); }
          else step = report.next(hintBytes.subarray(step.value.offset, step.value.offset + step.value.length));
        }
        if (hintBytes.length) {
          const entries = new Map(cos.revisions.flatMap(revision => [...revision.entries]).reverse());
          // Repaired files have no revision entries. Recover compressed owners
          // from object-stream headers, matching the retained reader's index.
          if (!cos.revisions.length) for (const object of cos.objects.values()) {
            if (object.value.kind !== "stream") continue;
            const type = dictGet(object.value.dict, "Type"), count = dictGet(object.value.dict, "N");
            if (type?.kind !== "name" || type.decoded !== "ObjStm" || count?.kind !== "number") continue;
            try {
              const lexer = new CosByteLexer(cos.decodeStream(object.value));
              for (let i = 0; i < count.value; i++) {
                yield;
                const id = lexer.nextToken(), offset = lexer.nextToken();
                if (!id || !offset) break;
                if (id.kind === "number" && offset.kind === "number" && !entries.has(id.value) && cos.objects.has(id.value) && !cos.objects.get(id.value)!.span) {
                  entries.set(id.value, { objectNumber: id.value, type: "compressed", objectStreamNumber: object.objectNumber });
                }
              }
            } catch (error) {
      if (error instanceof PdfError && error.code === "E_LIMIT") throw error; if (!(error instanceof PdfError) || error.code === "E_LIMIT") throw error; }
          }
          const assignments = linearizationAssignments(cos.rootRef, cos.revisions[0]?.trailer ?? cosDict({ Root: cos.rootRef, ...(cos.infoRef ? { Info: cos.infoRef } : {}) }));
          let assignment = assignments.next();
          while (!assignment.done) {
            yield;
            if (typeof assignment.value === "string") { out += assignment.value; assignment = assignments.next(undefined); }
            else {
              const object = cos.objects.get(assignment.value.objectNumber);
              assignment = assignments.next(object ? { value: object.value, container: entries.get(object.objectNumber)?.objectStreamNumber } : undefined);
            }
          }
        }
        linearizationOutput = out;
      }
    }
  }

  if (check) {
    const tree = checkPageTree(baseDoc.cos.rootRef, Infinity);
    let branch = tree.next();
    while (!branch.done) {
      yield;
      if (branch.value?.kind === "array-item") throw new Error("Unexpected stored page tree in buffered document");
      branch = tree.next(baseDoc.cos.resolve(branch.value));
    }
    if (branch.value) return { exitCode: 2, stdout: "", stderr: `qpdf: ${inputFile ?? "empty"}: ${branch.value}\n` };
    const fields = reachableFormFields(baseDoc.cos.rootRef, onWarning);
    let field = fields.next();
    while (!field.done) { yield; field = fields.next(baseDoc.cos.resolve(field.value)); }
    for (const page of baseDoc.getPages()) {
      const contents = baseDoc.cos.resolve(dictGet(page.dict, "Contents"));
      if (contents?.kind === "array") {
        for (const [index, member] of contents.items.entries()) {
          yield;
          if (baseDoc.cos.resolve(member)?.kind !== "stream") {
            return { exitCode: 2, stdout: "", stderr: `ERROR: page ${page.index + 1}: page object ${page.ref.objectNumber} ${page.ref.generationNumber}: item index ${index} (from 0): ignoring non-stream in an array of streams\nqpdf: errors detected\n` };
          }
        }
      }
      const widgets = checkPageWidgets(page.dict, field.value, onWarning);
      let widget = widgets.next();
      while (!widget.done) { yield; widget = widgets.next(baseDoc.cos.resolve(widget.value)); }
    }
    for (const object of baseDoc.cos.objects.values()) {
      yield;
      if (object.value.kind !== "stream") continue;
      try { yield { cos: baseDoc.cos, stream: object.value, rejectInvalidDistances: true }; }
      catch (error) {
      if (error instanceof PdfError && error.code === "E_LIMIT") throw error;
        if (!(error instanceof PdfError) || (error.code !== "E_PARSE" && error.code !== "E_CAPABILITY")) throw error;
        return { exitCode: 2, stdout: "", stderr: `qpdf: ${inputFile}: object ${object.objectNumber}: ${error.message}\n` };
      }
    }
    const cos = baseDoc.cos;
    const linStatus = baseDoc.getPageCount() === 0 ? "empty" : isLin ? "linearized" : "not linearized";
    const catalog = cos.resolveDict(cos.rootRef);
    const extensions = cos.resolveDict(catalog && dictGet(catalog, "Extensions"));
    const adobe = cos.resolveDict(extensions && dictGet(extensions, "ADBE"));
    const extensionLevel = adobe && asNumber(cos.resolve(dictGet(adobe, "ExtensionLevel")))?.value;
    const version = `${cos.version}${extensionLevel ? ` extension level ${extensionLevel}` : ""}`;
    const out = `checking ${inputFile ?? "empty"}\nPDF Version: ${version}\n${encryptionReport(cos.encryption, options.showEncryptionKey)}File is ${linStatus}\n${linearizationWarning || warnings.size ? "" : "No syntax or stream encoding errors found; the file may still contain\nerrors that qpdf cannot detect\n"}`;
    inspection += out;
  }

  if (showNpages) {
    inspection += `${baseDoc.getPageCount()}\n`;
  }

  if (showEncryption) {
    inspection += encryptionReport(baseDoc.cos.encryption, options.showEncryptionKey);
  }

  inspection += linearizationOutput;

  if (showXref) {
    const headerOffset = Math.max(0, new TextDecoder("latin1").decode(baseDoc.cos.bytes.subarray(0, 1024)).indexOf("%PDF-"));
    const lines: string[] = [];
    const revEntries = new Map(baseDoc.cos.revisions.flatMap(revision => [...revision.entries]).reverse());
    for (const [objNum, obj] of [...baseDoc.cos.objects.entries()].sort((a, b) => a[0] - b[0])) {
      const xEntry = revEntries?.get(objNum);
      if (xEntry?.type === "compressed") {
        lines.push(
          `${objNum}/0: compressed; stream = ${xEntry.objectStreamNumber}, index = ${xEntry.indexInStream ?? xEntry.indexInObjectStream}`
        );
      } else {
        const offset = xEntry?.offset ?? obj.span?.start;
        lines.push(`${objNum}/${obj.generationNumber}: uncompressed; ${offset === undefined ? `type = ${obj.value.kind}` : `offset = ${offset - headerOffset}`}`);
      }
    }
    inspection += lines.join("\n") + "\n";
  }

  if (showObject && !(check && (rawStreamData || filteredStreamData)) && (showObject === "trailer" || showObject.objNum !== 0)) {
    const object = showObject === "trailer" ? undefined : baseDoc.cos.objects.get(showObject.objNum);
    const node = showObject === "trailer" ? baseDoc.cos.trailer
      : object?.generationNumber === showObject.genNum ? object.value : undefined;
    if (node?.kind === "stream" && (filteredStreamData || rawStreamData)) {
      const bytes = filteredStreamData ? baseDoc.cos.decodeStream(node) : node.rawBytes;
      const prefix = new TextEncoder().encode(inspection);
      inspectionBytes = new Uint8Array(prefix.length + bytes.length);
      inspectionBytes.set(prefix); inspectionBytes.set(bytes, prefix.length);
      inspection += bytesToLatin1(bytes);
    }
    else inspection += Array.from(displayNodeParts(node)).join("") + "\n";
  }

  if (showPages) {
    const lines: string[] = [];
    const pages = baseDoc.getPages();
    const collectImagesFromResources = (
      resDict: PdfCosDict | undefined,
      visitedForms = new Set<number>()
    ) => {
      if (!resDict) return;
      const xobjDict = asDict(baseDoc.cos.resolve(dictGet(resDict, "XObject")));
      if (!xobjDict) return;
      for (const entry of xobjDict.entries) {
        const ref = asRef(entry.value);
        const resolved = baseDoc.cos.resolve(entry.value);
        const streamDict = resolved?.kind === "stream" ? resolved.dict : asDict(resolved);
        const subtype = streamDict ? asName(dictGet(streamDict, "Subtype"))?.decoded : undefined;
        if (subtype === "Image") {
          const w = asNumber(dictGet(streamDict!, "Width"))?.value ?? 0;
          const h = asNumber(dictGet(streamDict!, "Height"))?.value ?? 0;
          const refStr = ref ? `${ref.objectNumber} ${ref.generationNumber} R` : "inline";
          lines.push(`    /${entry.key.decoded}: ${refStr}, ${w} x ${h}`);
        } else if (subtype === "Form" && streamDict) {
          if (ref && visitedForms.has(ref.objectNumber)) continue;
          if (ref) visitedForms.add(ref.objectNumber);
          const formRes = asDict(baseDoc.cos.resolve(dictGet(streamDict, "Resources")));
          collectImagesFromResources(formRes, visitedForms);
        }
      }
    };
    for (let idx = 0; idx < pages.length; idx++) {
      const p = pages[idx]!;
      lines.push(`page ${idx + 1}: ${p.ref.objectNumber} ${p.ref.generationNumber} R`);
      if (withImages) {
        const imageStart = lines.length;
        collectImagesFromResources(p.getResourcesDict());
        if (lines.length > imageStart) lines.splice(imageStart, 0, "  images:");
      }
      lines.push("  content:");
      const contentsNode = dictGet(p.dict, "Contents");
      if (contentsNode?.kind === "ref") {
        lines.push(`    ${contentsNode.objectNumber} ${contentsNode.generationNumber} R`);
      } else if (contentsNode?.kind === "array") {
        for (const item of contentsNode.items) {
          if (item.kind === "ref") {
            lines.push(`    ${item.objectNumber} ${item.generationNumber} R`);
          }
        }
      }
    }
    const text = lines.join("\n") + "\n";
    inspection += text;
    if (inspectionBytes) {
      const suffix = new TextEncoder().encode(text), bytes = new Uint8Array(inspectionBytes.length + suffix.length);
      bytes.set(inspectionBytes); bytes.set(suffix, inspectionBytes.length); inspectionBytes = bytes;
    }
  }

  if (check || showNpages || showEncryption || showLinearization || showXref || showObject || showPages) {
    return { exitCode: (warnings.size || linearizationWarning) && !warningExit0 ? 3 : 0, stdout: inspection, ...(inspectionBytes ? { stdoutBytes: inspectionBytes } : {}), stderr: linearizationWarning && !noWarn ? `${linearizationWarning}qpdf: operation succeeded with warnings\n` : "" };
  }

  if (listAttachments || showAttachmentKey !== undefined) {
    const entries = collectDocumentAttachments(baseDoc);

    const outLines: string[] = [];
    if (listAttachments) for (const entry of entries) {
      let line = `${entry.key} -> ${entry.reference?.objectNumber ?? 0},${entry.reference?.generationNumber ?? 0}`;
      if (verbose) {
        const details = attachmentDetails(entry.filespec);
        let step = details.next();
        while (!step.done) {
          yield;
          if (typeof step.value === "string") { line += step.value; step = details.next(undefined); }
          else step = details.next(baseDoc.cos.resolve(step.value));
        }
      }
      outLines.push(line);
    }
    let listing = outLines.length > 0 ? outLines.join("\n") + "\n" : "";
    if (listAttachments && !outLines.length) {
      const root = asDict(baseDoc.cos.resolve(baseDoc.cos.rootRef));
      const names = root && asDict(baseDoc.cos.resolve(dictGet(root, "Names")));
      const tree = names && asDict(baseDoc.cos.resolve(dictGet(names, "EmbeddedFiles")));
      if (!tree) listing = `${inputFile ?? ""} has no embedded files\n`;
      else {
        const warning = emptyAttachmentTreeWarning(baseDoc.cos.resolve(dictGet(tree, "Names")),
          baseDoc.cos.resolve(dictGet(tree, "Kids")), inputFile ?? "");
        if (warning) warnings.add(warning);
      }
    }
    if (showAttachmentKey !== undefined) {
      const found = entries.find((e) => e.key === showAttachmentKey);
      if (!found) {
        return { exitCode: 2, stdout: "", stderr: listing + `qpdf: attachment ${showAttachmentKey} not found\n` };
      }
      return { exitCode: 0, stdout: bytesToLatin1(found.data), stdoutBytes: found.data, stderr: listing };
    }
    return { exitCode: 0, stdout: listing, stderr: "" };
  }

  if (jsonVersion !== undefined) {
    for (const k of jsonKeys) {
      if (jsonVersion === 1 && k === "qpdf") {
        return { exitCode: 2, stdout: "", stderr: "qpdf: json-key=qpdf is not valid for json=1\n" };
      }
      if (jsonVersion === 2 && (k === "objects" || k === "objectinfo")) {
        return { exitCode: 2, stdout: "", stderr: `qpdf: json-key=${k} is only valid for json=1\n` };
      }
    }
    if (externalizeInlineImages) yield* externalizeDocumentInlineImages(baseDoc);
    const include = (key: string) => !jsonKeys.length || jsonKeys.includes(key);
    const includeObjects = include(jsonVersion === 1 ? "objects" : "qpdf");
    const objectInfo: Record<string, unknown> = {};
    const objectsMap: Record<string, unknown> = {};
    const hasSelector = jsonObjectSelectors.length > 0;
    const matchesSelector = (objNum: number, genNum: number) =>
      !hasSelector ||
      jsonObjectSelectors.some((s) => s.kind === "obj" && s.objNum === objNum && s.genNum === genNum);
    for (const [objNum, obj] of baseDoc.cos.objects.entries()) {
      if (!matchesSelector(objNum, obj.generationNumber)) continue;
      if (jsonVersion === 1 && include("objectinfo")) {
        const dict = obj.value.kind === "stream" ? obj.value.dict : undefined;
        objectInfo[`${objNum} ${obj.generationNumber} R`] = { stream: {
          filter: dict ? cosNodeToJson(baseDoc.cos.resolve(dictGet(dict, "Filter")) ?? cosNull()) : null,
          is: Boolean(dict), length: dict ? cosNodeToJson(baseDoc.cos.resolve(dictGet(dict, "Length")) ?? cosNull()) : null
        } };
      }
      if (!includeObjects) continue;
      if (jsonVersion === 1) {
        objectsMap[`${objNum} ${obj.generationNumber} R`] = cosNodeToJson(obj.value.kind === "stream" ? obj.value.dict : obj.value, 1);
        continue;
      }
      if (obj.value.kind === "stream") {
        const streamDict: PdfCosDict = { ...obj.value.dict, entries: [...obj.value.dict.entries] };
        if (jsonStreamDataMode !== "none") dictDelete(streamDict, "Length");
        const filter = baseDoc.cos.resolve(dictGet(streamDict, "Filter"));
        const filters = (filter?.kind === "array" ? filter.items : filter ? [filter] : []).map(item => baseDoc.cos.resolve(item));
        const decode = canDecodePdfFilters(filters, decodeLevel);
        if (jsonStreamDataMode !== "none" && decode) {
          dictDelete(streamDict, "Filter");
          dictDelete(streamDict, "DecodeParms");
        }
        const streamObj: Record<string, unknown> = {
          dict: cosNodeToJson(streamDict)
        };
        if (jsonStreamDataMode === "inline") {
          streamObj.data = encodeBytesBase64(!decode ? obj.value.rawBytes : decodeStreamObject(obj.value, baseDoc.cos.maxDecompressedBytes, n => baseDoc.cos.resolve(n), false, memory, decodeLevel === "all"));
        } else if (jsonStreamDataMode === "file" && effectiveStreamPrefix) {
          const streamFile = `${effectiveStreamPrefix}-${objNum}`;
          const decoded = !decode ? obj.value.rawBytes : decodeStreamObject(obj.value, baseDoc.cos.maxDecompressedBytes, n => baseDoc.cos.resolve(n), false, memory, decodeLevel === "all");
          files.set(streamFile, decoded);
          streamObj.datafile = streamFile;
        }
        objectsMap[`obj:${objNum} ${obj.generationNumber} R`] = { stream: streamObj };
      } else {
        objectsMap[`obj:${objNum} ${obj.generationNumber} R`] = {
          value: cosNodeToJson(obj.value)
        };
      }
    }
    if (!hasSelector || jsonObjectSelectors.some((s) => s.kind === "trailer")) {
      const trailer = baseDoc.cos.revisions[0]?.trailer ?? cosDict([
        { key: cosName("Size"), value: cosNumber(baseDoc.cos.maxObjectNumber + 1) },
        { key: cosName("Root"), value: baseDoc.cos.rootRef },
        ...(baseDoc.cos.infoRef ? [{ key: cosName("Info"), value: baseDoc.cos.infoRef }] : [])
      ]);
      objectsMap.trailer = jsonVersion === 1 ? cosNodeToJson(trailer, 1) : {
        value: Object.fromEntries(trailer.entries.map(({ key, value }) => [
          jsonName(key),
          key.decoded === "ID" && value.kind === "array"
            ? value.items.map(item => item.kind === "string" ? `b:${Array.from(item.bytes, byte => byte.toString(16).padStart(2, "0")).join("")}` : cosNodeToJson(item))
            : cosNodeToJson(value)
        ]))
      };
    }
    function materialize(value: JsonValue): unknown {
      if (value === null || typeof value !== "object") return value;
      if (value.kind === "array") return Array.from(value.values as Iterable<JsonValue>, materialize);
      if (value.kind === "object") return Object.fromEntries(Array.from(value.entries as Iterable<readonly [string, JsonValue]>, ([key, item]) => [key, materialize(item)]));
      throw new Error("Unexpected summary JSON value");
    }
    const attachmentsJson: Record<string, unknown> = {};
    const rootDictForJson = asDict(baseDoc.cos.resolve(baseDoc.cos.rootRef));
    for (const att of include("attachments") ? collectDocumentAttachments(baseDoc) : []) {
      const steps = qpdfJsonAttachment(att.filespec);
      let step = steps.next();
      while (!step.done) { yield; step = steps.next(baseDoc.cos.resolve(step.value)); }
      attachmentsJson[att.key] = materialize(step.value);
    }
    if (include("acroform")) {
      const fields = reachableFormFields(baseDoc.cos.rootRef, onWarning);
      let field = fields.next();
      while (!field.done) { yield; field = fields.next(baseDoc.cos.resolve(field.value)); }
      for (const page of baseDoc.getPages()) {
        const widgets = checkPageWidgets(page.dict, field.value, onWarning);
        let widget = widgets.next();
        while (!widget.done) { yield; widget = widgets.next(baseDoc.cos.resolve(widget.value)); }
      }
    }
    const acroDictJson = rootDictForJson ? asDict(baseDoc.cos.resolve(dictGet(rootDictForJson, "AcroForm"))) : undefined;
    const needAppJson = acroDictJson ? baseDoc.cos.resolve(dictGet(acroDictJson, "NeedAppearances")) : undefined;
    const acroFieldsJson: unknown[] = [];
    if (include("acroform") && acroDictJson) for (const [index, page] of baseDoc.getPages().entries()) {
      const annotations = baseDoc.cos.resolve(dictGet(page.dict, "Annots"));
      if (annotations?.kind !== "array") continue;
      for (const annotation of annotations.items) {
        const steps = qpdfJsonField(annotation, index + 1, acroDictJson, jsonVersion);
        let step = steps.next();
        while (!step.done) { yield; step = steps.next(baseDoc.cos.resolve(step.value)); }
        if (step.value !== null) acroFieldsJson.push(materialize(step.value));
      }
    }
    const acroformSection = {
      hasacroform: Boolean(acroDictJson),
      needappearances: needAppJson?.kind === "boolean" ? needAppJson.value : false,
      fields: acroFieldsJson
    };
    let outlinesJson: unknown[] = [];
    if (include("outlines")) {
      const positions = new Map(baseDoc.getPages().map((page, index) => [`${page.ref.objectNumber} ${page.ref.generationNumber} R`, index + 1]));
      const steps = qpdfJsonOutlines(rootDictForJson, positions, jsonVersion);
      let step = steps.next();
      while (!step.done) { yield; step = steps.next(baseDoc.cos.resolve(step.value)); }
      outlinesJson = step.value.map(materialize);
    }

    const pagelabelsJson: Array<{ index: number; label: Record<string, string | number> }> = [];
    const plTreeJson = rootDictForJson ? asDict(baseDoc.cos.resolve(dictGet(rootDictForJson, "PageLabels"))) : undefined;
    for (const { index: plIdx, dict: vDict } of include("pagelabels") ? collectNumberTreeDicts(baseDoc, plTreeJson) : []) {
      const stNode = baseDoc.cos.resolve(dictGet(vDict, "St"));
      const pNode = baseDoc.cos.resolve(dictGet(vDict, "P"));
      const sNode = baseDoc.cos.resolve(dictGet(vDict, "S"));
      pagelabelsJson.push({
        index: plIdx,
        label: {
          "/St": stNode?.kind === "number" ? stNode.value : 1,
          ...(pNode?.kind === "string" ? { "/P": `${jsonVersion === 1 ? "" : "u:"}${decodePdfString(pNode)}` } : {}),
          ...(sNode?.kind === "name" ? { "/S": `/${sNode.decoded}` } : {})
        }
      });
    }

    let pagesVal: unknown = baseDoc.getPageCount();
    if (include("pages")) {
      const values: unknown[] = [];
      for (const [index, page] of baseDoc.getPages().entries()) {
        const steps = qpdfJsonPage(page.dict, page.ref, index, rootDictForJson, jsonVersion);
        let step = steps.next();
        while (!step.done) { yield; step = steps.next(baseDoc.cos.resolve(step.value)); }
        values.push(materialize(step.value));
      }
      pagesVal = values;
    }

    const sections: Record<string, unknown> = {
      pages: pagesVal, pagelabels: pagelabelsJson, outlines: outlinesJson,
      acroform: acroformSection, encrypt: qpdfJsonEncryption(baseDoc.cos.encryption, jsonVersion, options.showEncryptionKey),
      attachments: attachmentsJson, objects: objectsMap, objectinfo: objectInfo,
      qpdf: [{ jsonversion: 2, pdfversion: baseDoc.cos.version, pushedinheritedpageresources: false,
        calledgetallpages: ["pages", "pagelabels", "acroform", "outlines"].some(include), maxobjectid: baseDoc.cos.maxObjectNumber }, objectsMap]
    };
    const selectedPayload: Record<string, unknown> = jsonOutput ? {} : { version: jsonVersion, parameters: { decodelevel: decodeLevel } };
    for (const key of jsonKeys.length ? jsonKeys : ["pages", "pagelabels", "acroform", "attachments", "encrypt", "outlines", ...(jsonVersion === 1 ? ["objects", "objectinfo"] : ["qpdf"])]) selectedPayload[key] = sections[key];
    const jsonOut = JSON.stringify(selectedPayload, null, 2) + "\n";
    if (outputFile && outputFile !== "-") {
      files.set(outputFile, new TextEncoder().encode(jsonOut));
      return { exitCode: 0, stdout: "", stderr: "" };
    }
    return { exitCode: 0, stdout: jsonOut, stderr: "" };
  }

  function* pruneResources(workingDoc: PdfDocument): Generator<void, void, void> {
    const collectPdfNamesFromBytes = (bytes: Uint8Array, names: Set<string>): void => {
      const str = bytesToIso88591(bytes);
      let idx = 0;
      while (idx < str.length) {
        if (str[idx] === "/") {
          idx++;
          let tok = "";
          while (idx < str.length && !isPdfDelimiterOrSpace(str[idx])) {
            if (str[idx] === "#" && idx + 2 < str.length) {
              const hex = Number.parseInt(str.slice(idx + 1, idx + 3), 16);
              if (Number.isFinite(hex)) {
                tok += String.fromCharCode(hex);
                idx += 3;
                continue;
              }
            }
            tok += str[idx]!;
            idx++;
          }
          if (tok.length > 0) names.add(tok);
        } else {
          idx++;
        }
      }
    };

    const resourceCategories = [
      "Font",
      "XObject",
      "ExtGState",
      "ColorSpace",
      "Pattern",
      "Shading",
      "Properties",
    ] as const;

    for (const page of workingDoc.getPages()) {
      yield;
      const refNames = new Set<string>();
      collectPdfNamesFromBytes(page.getRawContentStream(), refNames);

      // Also inspect annotation appearance streams on this page
      const annotsArr = asArray(workingDoc.cos.resolve(dictGet(page.dict, "Annots")));
      if (annotsArr) {
        for (const item of annotsArr.items) {
          const aDict = asDict(workingDoc.cos.resolve(item));
          const apDict = aDict ? asDict(workingDoc.cos.resolve(dictGet(aDict, "AP"))) : undefined;
          const apN = apDict ? workingDoc.cos.resolve(dictGet(apDict, "N")) : undefined;
          if (apN?.kind === "stream") {
            collectPdfNamesFromBytes(workingDoc.cos.decodeStream(apN), refNames);
          }
        }
      }

      // Prune page-local dictionaries; the original owners may also serve
      // another page or a Form with its own resource scope.
      const original = page.getResourcesDict();
      const pageRes = { ...original, entries: original.entries.slice() };
      dictSet(page.dict, "Resources", pageRes);
      // Expand page-scope references from Forms, Patterns and Type3 glyphs.
      let changed = true;
      const visitedObjs = new Set<string>();
      while (changed) {
        changed = false;
        for (const catKey of ["XObject", "Pattern", "Font"] as const) {
          const sub = asDict(workingDoc.cos.resolve(dictGet(pageRes, catKey)));
          if (!sub) continue;
          for (const entry of sub.entries) {
            const visitId = `${catKey}:${entry.key.decoded}`;
            if (refNames.has(entry.key.decoded) && !visitedObjs.has(visitId)) {
              visitedObjs.add(visitId);
              const resolved = workingDoc.cos.resolve(entry.value);
              const owner = resolved?.kind === "stream" ? resolved.dict : asDict(resolved);
              // The owner's explicit scope stays intact; its names must not
              // resolve against aliases in the page's resource dictionary.
              if (!owner || asDict(workingDoc.cos.resolve(dictGet(owner, "Resources")))) continue;
              const prevSize = refNames.size;
              if (catKey === "Font") {
                const programs = asDict(workingDoc.cos.resolve(dictGet(owner, "CharProcs")));
                for (const program of programs?.entries ?? []) {
                  yield;
                  const glyph = workingDoc.cos.resolve(program.value);
                  if (glyph?.kind === "stream") collectPdfNamesFromBytes(workingDoc.cos.decodeStream(glyph), refNames);
                }
              } else if (resolved?.kind === "stream") {
                collectPdfNamesFromBytes(workingDoc.cos.decodeStream(resolved), refNames);
              }
              if (refNames.size > prevSize) changed = true;
            }
          }
        }
      }

      for (const catKey of resourceCategories) {
        const sub = asDict(workingDoc.cos.resolve(dictGet(pageRes, catKey)));
        if (!sub) continue;
        const entries = sub.entries.filter(entry => refNames.has(entry.key.decoded));
        if (entries.length) dictSet(pageRes, catKey, { kind: "dict", entries });
        else dictDelete(pageRes, catKey);
      }
    }
  }

  function* shouldPruneResources(doc: PdfDocument): Generator<void, boolean, void> {
    if (removeUnreferencedResources !== "auto") return removeUnreferencedResources === "yes";
    const scan = sharedResources(doc.cos.rootRef, 100, memoryBudget);
    try {
      let step = scan.next();
      while (!step.done) {
        yield;
        if (step.value?.kind === "array-item") throw new Error("Unexpected stored buffered page tree");
        step = scan.next(doc.cos.resolve(step.value));
      }
      return step.value;
    } finally { scan.return(false); }
  }

  // Page selection / merging (--pages ... --)
  function effectiveVersion(doc: PdfDocument): string {
    const catalog = doc.cos.resolveDict(doc.cos.rootRef);
    const override = catalog && dictGet(catalog, "Version");
    return override?.kind === "name" && Number(override.decoded) > Number(doc.version) ? override.decoded : doc.version;
  }
  let inputVersion = effectiveVersion(baseDoc);
  let workingDoc = baseDoc;
  if (pageSpecs.length > 0) {
    const mergedDoc = PdfDocument.create({ memoryBudget });
    if (!emptyInput) {
      const memo = new Map<number, PdfCosRef>();
      function* copyInfo(node: PdfCosNode): Generator<void, PdfCosNode, void> {
        yield;
        if (node.kind === "ref") {
          const existing = memo.get(node.objectNumber);
          if (existing) return existing;
          const target = baseDoc.cos.resolve(node);
          if (!target) return cosNull();
          const ref = mergedDoc.cos.allocateObject(cosNull());
          memo.set(node.objectNumber, ref);
          mergedDoc.cos.setObject(ref.objectNumber, yield* copyInfo(target), 0);
          return ref;
        }
        if (node.kind === "array") {
          const items: PdfCosNode[] = [];
          for (const item of node.items) items.push(yield* copyInfo(item));
          return cosArray(items);
        }
        if (node.kind === "dict") {
          const entries: PdfDictEntry[] = [];
          for (const entry of node.entries) entries.push({ key: entry.key, value: yield* copyInfo(entry.value) });
          return { kind: "dict", entries };
        }
        if (node.kind === "stream") return { ...node, dict: (yield* copyInfo(node.dict)) as PdfCosDict };
        return node;
      }
      const info = baseDoc.cos.resolveDict(baseDoc.cos.infoRef);
      if (info) mergedDoc.cos.setObject(mergedDoc.cos.infoRef!.objectNumber, yield* copyInfo(info), 0);
      else mergedDoc.cos.infoRef = undefined;
    }
    const primaryPages = new Map<number, PdfCosRef>();
    const loadedSpecs: { doc: PdfDocument; indices: number[]; primary: boolean }[] = [];
    for (const spec of pageSpecs) {
      yield;
      const srcBytes = loadBytes(spec.file);
      if (!srcBytes) {
        return { exitCode: 2, stdout: "", stderr: `qpdf: cannot open ${spec.file}\n` };
      }
      const srcPw = spec.password ?? password;
      let srcDoc: PdfDocument;
      // JSON imports and updates replace the primary graph without changing
      // the original input bytes. Select from that graph, including its catalog.
      const primary = spec.file === "." || spec.file === inputFile;
      try { srcDoc = primary && (srcPw === password || jsonInput || updateFromJsonFile !== undefined) ? baseDoc : (yield* PdfDocument.loadSteps(srcBytes, { memoryBudget, onWarning: message => onWarning(message, spec.file === "." ? inputFile : spec.file), recovery: options.suppressRecovery ? "strict" : "repair", streamRecovery: "qpdf", xrefMode: "qpdf", ...(srcPw !== undefined ? { password: srcPw } : {}) })); }
      catch (error) {
      if (error instanceof PdfError && error.code === "E_LIMIT") throw error;
        if (!(error instanceof PdfPasswordError) && !(error instanceof PdfError && error.code === "E_PARSE")) throw error;
        return { exitCode: 2, stdout: "", stderr: `qpdf: ${spec.file === "." ? inputFile : spec.file}: ${error instanceof PdfPasswordError ? "invalid password" : error.message}\n` };
      }
      const documentError = qpdfDocumentError(srcDoc);
      if (documentError) return { exitCode: 2, stdout: "", stderr: `qpdf: ${spec.file === "." ? inputFile : spec.file}: ${documentError}\n` };
      if (yield* shouldPruneResources(srcDoc)) yield* pruneResources(srcDoc);
      const pageNumbers = parseQpdfPageRange(spec.range, srcDoc.getPageCount(), spec.file === "." ? inputFile : spec.file);
      const version = effectiveVersion(srcDoc);
      if (Number(version) > Number(inputVersion)) inputVersion = version;
      loadedSpecs.push({ doc: srcDoc, indices: pageNumbers.map((p) => p - 1), primary: spec.file === "." || spec.file === inputFile });
    }
    if (collateCounts !== undefined && loadedSpecs.length > 1) {
      const cursors = loadedSpecs.map(() => 0);
      let remaining = true;
      while (remaining) {
        remaining = false;
        for (let s = 0; s < loadedSpecs.length; s++) {
          const item = loadedSpecs[s]!;
          const cur = cursors[s]!;
          if (cur < item.indices.length && collateCounts[s % collateCounts.length] !== 0) {
            const slice = item.indices.slice(cur, cur + collateCounts[s % collateCounts.length]!);
            yield* copySelectedPageLabels(mergedDoc, item.doc, slice);
            yield* mergedDoc.copyPagesFromSteps(item.doc, slice, item.primary ? { pageMap: primaryPages } : {});
            cursors[s] = cur + slice.length;
            if (cursors[s]! < item.indices.length) remaining = true;
          }
        }
      }
    } else {
      for (const item of loadedSpecs) {
        yield* copySelectedPageLabels(mergedDoc, item.doc, item.indices);
        yield* mergedDoc.copyPagesFromSteps(item.doc, item.indices, item.primary ? { pageMap: primaryPages } : {});
      }
    }
    if (!emptyInput) yield* mergedDoc.copyPagesFromSteps(baseDoc, [], { pageMap: primaryPages, copyCatalog: true });
    workingDoc = mergedDoc;
  }

  // Apply rotations (--rotate=[+|-]angle:range)
  for (const rot of rotateSpecs) {
    const pageNums = parseQpdfPageRange(rot.range, workingDoc.getPageCount());
    for (const pNum of pageNums) {
      yield;
      const page = workingDoc.getPage(pNum - 1);
      if (rot.relative) {
        // QPDF skips real tokens while searching the actual Parent chain.
        let current = 0, node: PdfCosNode | undefined = page.dict;
        const visited = new Set<PdfCosNode>();
        while (node?.kind === "dict" && !visited.has(node)) {
          visited.add(node);
          const value = page.cosDoc.resolve(dictGet(node, "Rotate"), visited.size);
          if (value?.kind === "number" && value.isInteger && !value.raw.includes(".")) {
            current = value.value % 90 === 0 ? value.value % 360 : 0;
            break;
          }
          node = page.cosDoc.resolve(dictGet(node, "Parent"), visited.size);
        }
        const next = (((current + rot.sign * rot.angle) % 360) + 360) % 360;
        if (next === 0 || next === 90 || next === 180 || next === 270) {
          page.setRotation(next);
        }
      } else {
        page.setRotation(rot.angle);
      }
    }
  }

  // Apply --overlay / --underlay
  let stampResCounter = 1;
  const stampTargets = new Set<number>();
  for (const stamp of stampSpecs) {
    const stampBytes = loadBytes(stamp.file);
    if (!stampBytes) {
      return { exitCode: 2, stdout: "", stderr: `qpdf: cannot open ${stamp.file}\n` };
    }
    const stampPw = stamp.password ?? password;
    let stampDoc: PdfDocument;
    try { stampDoc = (yield* PdfDocument.loadSteps(stampBytes, { memoryBudget, onWarning, recovery: options.suppressRecovery ? "strict" : "repair", streamRecovery: "qpdf", ...(stampPw !== undefined ? { password: stampPw } : {}) })); }
    catch (error) {
      if (error instanceof PdfError && error.code === "E_LIMIT") throw error;
      if (!(error instanceof PdfPasswordError)) throw error;
      return { exitCode: 2, stdout: "", stderr: `qpdf: ${stamp.file}: invalid password\n` };
    }
    const sourceLabel = `${stamp.mode} file ${stamp.file}`;
    const fromPages = parseQpdfPageRange(stamp.fromRange, stampDoc.getPageCount(), sourceLabel);
    const toPages = parseQpdfPageRange(stamp.toRange, workingDoc.getPageCount(), `${stamp.mode} "to" pages`);
    const repeatPages = stamp.repeatRange
      ? parseQpdfPageRange(stamp.repeatRange, stampDoc.getPageCount(), sourceLabel)
      : [];

    const cloneMemo = new Map<number, PdfCosRef>();
    const cloneFromStampCos = (node: PdfCosNode): PdfCosNode => {
      if (node.kind === "ref") {
        const existing = cloneMemo.get(node.objectNumber);
        if (existing) return existing;
        const target = stampDoc.cos.getObject(node.objectNumber);
        if (!target) return { kind: "null" };
        const placeholder = workingDoc.cos.allocateObject({ kind: "null" });
        cloneMemo.set(node.objectNumber, placeholder);
        workingDoc.cos.setObject(placeholder.objectNumber, cloneFromStampCos(target), 0);
        return placeholder;
      }
      if (node.kind === "array") {
        return cosArray(node.items.map(cloneFromStampCos));
      }
      if (node.kind === "dict") {
        const entries: PdfDictEntry[] = node.entries
          .filter(e => e.key.decoded !== "Parent")
          .map(e => ({ key: { ...e.key }, value: cloneFromStampCos(e.value) }));
        return { kind: "dict", entries };
      }
      if (node.kind === "stream") {
        return {
          kind: "stream",
          dict: cloneFromStampCos(node.dict) as PdfCosDict,
          rawBytes: new Uint8Array(node.rawBytes),
          decodedBytes: node.decodedBytes ? new Uint8Array(node.decodedBytes) : undefined,
        };
      }
      return node;
    };

    if (fromPages.length > 0 || repeatPages.length > 0) {
      const enc = new TextEncoder();
      const count = repeatPages.length > 0 ? toPages.length : Math.min(toPages.length, fromPages.length);
      // Prepending underlays in reverse application order preserves source stacking.
      for (let application = 0; application < count; application++) {
        const idx = stamp.mode === "underlay" ? count - 1 - application : application;
        const targetPageNum = toPages[idx]!;
        const stampPageNum = idx < fromPages.length
          ? fromPages[idx]!
          : repeatPages[(idx - fromPages.length) % repeatPages.length]!;
        const targetPage = workingDoc.getPage(targetPageNum - 1);
        const srcStampPage = stampDoc.getPage(stampPageNum - 1);
        let targetStream = targetPage.getRawContentStream();
        if (!stampTargets.has(targetPageNum)) {
          const formDict = cosDict({ Type: cosName("XObject"), Subtype: cosName("Form"),
            BBox: cosArray(targetPage.getTrimBox().map(value => cosNumber(value))), Resources: targetPage.getResourcesDict() });
          const targetGroup = dictGet(targetPage.dict, "Group");
          if (targetGroup) dictSet(formDict, "Group", targetGroup);
          const form = workingDoc.cos.allocateObject(cosStream(targetStream, { compress: false, dict: formDict }));
          dictSet(targetPage.dict, "Resources", cosDict({ XObject: cosDict({ QTgt: form }) }));
          const [mx0, my0, mx1, my1] = targetPage.getMediaBox(), [x0, y0, x1, y1] = targetPage.getTrimBox();
          targetStream = enc.encode(`1 0 0 1 ${(mx0 + mx1 - x0 - x1) / 2} ${(my0 + my1 - y0 - y1) / 2} cm\n/QTgt Do`);
          stampTargets.add(targetPageNum);
        }
        let stampStreamStr = bytesToIso88591(srcStampPage.getRawContentStream());

        // Clone and merge Font, XObject, ExtGState from srcStampPage into targetPage
        const targetRes = targetPage.getResourcesDict();
        const srcRes = srcStampPage.getResourcesDict();
        const group = dictGet(srcStampPage.dict, "Group");
        if (group && asDict(stampDoc.cos.resolve(group))) {
          const form = workingDoc.cos.allocateObject(cosStream(iso88591ToBytes(stampStreamStr), { compress: false,
            dict: cosDict({ Type: cosName("XObject"), Subtype: cosName("Form"),
              BBox: cosArray(srcStampPage.getTrimBox().map(value => cosNumber(value))),
              Resources: cloneFromStampCos(srcRes), Group: cloneFromStampCos(group)
            }) }));
          const resources = cosDict(Object.fromEntries(targetRes.entries.map(entry => [entry.key.decoded, entry.value])));
          const existing = workingDoc.cos.resolveDict(dictGet(resources, "XObject"));
          const forms = cosDict(existing ? Object.fromEntries(existing.entries.map(entry => [entry.key.decoded, entry.value])) : {});
          let name: string;
          do { name = `QStp${stampResCounter++}`; } while (dictGet(forms, name));
          dictSet(forms, name, form); dictSet(resources, "XObject", forms); dictSet(targetPage.dict, "Resources", resources);
          stampStreamStr = `/${name} Do`;
        } else for (const catKey of ["Font", "XObject", "ExtGState", "ColorSpace", "Pattern", "Shading", "Properties"] as const) {
          const srcSub = asDict(stampDoc.cos.resolve(dictGet(srcRes, catKey)));
          if (!srcSub) continue;
          let dstSub = asDict(workingDoc.cos.resolve(dictGet(targetRes, catKey)));
          if (!dstSub) {
            dstSub = cosDict({});
            dictSet(targetRes, catKey, dstSub);
          }
          for (const entry of srcSub.entries) {
            const origKey = entry.key.decoded;
            let finalKey = origKey;
            if (dictGet(dstSub, origKey)) {
              finalKey = `QStp${stampResCounter++}_${origKey}`;
              stampStreamStr = replacePdfNameToken(stampStreamStr, origKey, finalKey);
            }
            dictSet(dstSub, finalKey, cloneFromStampCos(entry.value));
          }
        }
        const stampStream = iso88591ToBytes(stampStreamStr);

        const stampOpenStr = retainedStampTransform(
          { mediaBox: targetPage.getTrimBox(), rotation: targetPage.getRotation(),
            userUnit: asNumber(workingDoc.cos.resolve(dictGet(targetPage.dict, "UserUnit")))?.value },
          { mediaBox: srcStampPage.getTrimBox(), rotation: srcStampPage.getRotation(),
            userUnit: asNumber(stampDoc.cos.resolve(dictGet(srcStampPage.dict, "UserUnit")))?.value }
        );
        const qOpenTarget = enc.encode("q\n");
        const qOpenStamp = enc.encode(stampOpenStr);
        const qClose = enc.encode("\nQ\n");
        const firstOpen = stamp.mode === "underlay" ? qOpenStamp : qOpenTarget;
        const firstPart = stamp.mode === "underlay" ? stampStream : targetStream;
        const secondOpen = stamp.mode === "underlay" ? qOpenTarget : qOpenStamp;
        const secondPart = stamp.mode === "underlay" ? targetStream : stampStream;
        const merged = new Uint8Array(
          firstOpen.length + firstPart.length + qClose.length + secondOpen.length + secondPart.length + qClose.length
        );
        let pos = 0;
        merged.set(firstOpen, pos); pos += firstOpen.length;
        merged.set(firstPart, pos); pos += firstPart.length;
        merged.set(qClose, pos); pos += qClose.length;
        merged.set(secondOpen, pos); pos += secondOpen.length;
        merged.set(secondPart, pos); pos += secondPart.length;
        merged.set(qClose, pos);
        targetPage.setRawContentStream(merged);
      }
    }
  }

  // Apply --flatten-rotation
  if (flattenRotation) {
    const enc = new TextEncoder();
    for (const page of workingDoc.getPages()) {
      yield;
      const rot = page.getRotation();
      if (rot === 90 || rot === 180 || rot === 270) {
        const [x0, y0, x1, y1] = page.getMediaBox(), cropBox = page.getCropBox();
        const xSum = x0 + x1, ySum = y0 + y1;
        const mapPt = (x: number, y: number): [number, number] => {
          if (rot === 90) return [y, xSum - x];
          if (rot === 180) return [xSum - x, ySum - y];
          return [ySum - y, x];
        };
        const mapRectNode = (arrNode: PdfCosNode | undefined, noRotate = false): PdfCosNode | undefined => {
          const arr = asArray(workingDoc.cos.resolve(arrNode));
          if (!arr || arr.items.length < 4) return undefined;
          const nums = arr.items.slice(0, 4).map(it => {
            const r = workingDoc.cos.resolve(it);
            return r?.kind === "number" ? r.value : 0;
          });
          if (noRotate) {
            // NoRotate fixes the upper-left anchor while keeping the appearance upright.
            const [x, y] = mapPt(Math.min(nums[0]!, nums[2]!), Math.max(nums[1]!, nums[3]!));
            return cosArray([x, y - Math.abs(nums[3]! - nums[1]!), x + Math.abs(nums[2]! - nums[0]!), y].map(value => cosNumber(value)));
          }
          const [p0x, p0y] = mapPt(nums[0]!, nums[1]!);
          const [p1x, p1y] = mapPt(nums[2]!, nums[3]!);
          return cosArray([
            cosNumber(Math.min(p0x, p1x)),
            cosNumber(Math.min(p0y, p1y)),
            cosNumber(Math.max(p0x, p1x)),
            cosNumber(Math.max(p0y, p1y)),
          ]);
        };

        const appearance = (node: PdfCosNode, depth = 0): PdfCosNode => {
          const value = workingDoc.cos.resolve(node);
          if (value?.kind === "stream") {
            const copy = cosDict(Object.fromEntries(value.dict.entries.map(entry => [entry.key.decoded, entry.value])));
            const matrix = asArray(workingDoc.cos.resolve(dictGet(copy, "Matrix")));
            const values = [1, 0, 0, 1, 0, 0];
            if (matrix && matrix.items.length >= 6) {
              for (let i = 0; i < 6; i++) {
                const number = workingDoc.cos.resolve(matrix.items[i]);
                if (number?.kind === "number") values[i] = number.value;
              }
            }
            const [a, b, c, d, e, f] = values as [number, number, number, number, number, number];
            const transformed = rot === 90 ? [b, -a, d, -c, f, xSum - e]
              : rot === 180 ? [-a, -b, -c, -d, xSum - e, ySum - f] : [-b, a, -d, c, ySum - f, e];
            dictSet(copy, "Matrix", cosArray(transformed.map(value => cosNumber(value))));
            return workingDoc.cos.allocateObject(cosStream(value.rawBytes, { dict: copy, memory }));
          }
          if (value?.kind !== "dict" || depth >= 2) return node;
          // AP and state dictionaries can also be shared by other widgets.
          return cosDict(Object.fromEntries(value.entries.map(entry => [entry.key.decoded,
            depth || ["N", "R", "D"].includes(entry.key.decoded) ? appearance(entry.value, depth + 1) : entry.value])));
        };

        let cmCmd = "";
        if (rot === 90) {
          cmCmd = `q\n0 -1 1 0 0 ${xSum} cm\n`;
          dictSet(page.dict, "MediaBox", cosArray([y0, x0, y1, x1].map(value => cosNumber(value))));
        } else if (rot === 180) {
          cmCmd = `q\n-1 0 0 -1 ${xSum} ${ySum} cm\n`;
        } else if (rot === 270) {
          cmCmd = `q\n0 1 -1 0 ${ySum} 0 cm\n`;
          dictSet(page.dict, "MediaBox", cosArray([y0, x0, y1, x1].map(value => cosNumber(value))));
        }
        for (const boxKey of ["CropBox", "BleedBox", "TrimBox", "ArtBox"] as const) {
          // Resolve CropBox before changing MediaBox, including its default.
          const mapped = mapRectNode(boxKey === "CropBox" ? cosArray(cropBox.map(value => cosNumber(value))) : dictGet(page.dict, boxKey));
          if (mapped) dictSet(page.dict, boxKey, mapped);
        }
        const annotsArr = asArray(workingDoc.cos.resolve(dictGet(page.dict, "Annots")));
        if (annotsArr) {
          for (const item of annotsArr.items) {
            const aDict = asDict(workingDoc.cos.resolve(item));
            if (!aDict) continue;
            const flags = workingDoc.cos.resolve(dictGet(aDict, "F"));
            const noRotate = flags?.kind === "number" && (flags.value & 16) !== 0;
            const mappedRect = mapRectNode(dictGet(aDict, "Rect"), noRotate);
            if (mappedRect) {
              let transform = mapPt;
              if (noRotate) {
                const rect = asArray(workingDoc.cos.resolve(dictGet(aDict, "Rect")))!;
                const values = rect.items.slice(0, 4).map(item => { const value = workingDoc.cos.resolve(item); return value?.kind === "number" ? value.value : 0; });
                const x = Math.min(values[0]!, values[2]!), y = Math.max(values[1]!, values[3]!);
                const [movedX, movedY] = mapPt(x, y);
                transform = (px, py) => [px + movedX - x, py + movedY - y];
              }
              function* coordinates(node: PdfCosNode, group = 2): Generator<void, PdfCosNode> {
                const array = asArray(workingDoc.cos.resolve(node));
                if (!array || array.items.length % group) return node;
                memory?.retain(64 + array.items.length * 192);
                const items: PdfCosNode[] = [];
                for (let i = 0; i < array.items.length; i += 2) {
                  yield;
                  const x = workingDoc.cos.resolve(array.items[i]), y = workingDoc.cos.resolve(array.items[i + 1]);
                  if (x?.kind !== "number" || y?.kind !== "number") return node;
                  const [px, py] = transform(x.value, y.value);
                  items.push(cosNumber(px), cosNumber(py));
                }
                return cosArray(items);
              }
              for (const key of ["QuadPoints", "L", "Vertices"]) {
                const node = dictGet(aDict, key);
                if (node) dictSet(aDict, key, yield* coordinates(node, key === "QuadPoints" ? 8 : key === "L" ? 4 : 2));
              }
              const ink = asArray(workingDoc.cos.resolve(dictGet(aDict, "InkList")));
              if (ink) {
                memory?.retain(64 + ink.items.length * 16);
                const strokes = [];
                for (const stroke of ink.items) { yield; strokes.push(yield* coordinates(stroke)); }
                dictSet(aDict, "InkList", cosArray(strokes));
              }
              dictSet(aDict, "Rect", mappedRect);
              const ap = dictGet(aDict, "AP");
              if (ap && !noRotate) dictSet(aDict, "AP", appearance(ap));
            }
          }
        }
        let raw = page.getRawContentStream();
        const originalResources = page.getResourcesDict();
        const patterns = asDict(workingDoc.cos.resolve(dictGet(originalResources, "Pattern")));
        if (patterns?.entries.length) {
          // Preserve the default user space and shared pattern identities inside
          // one Form, including Forms that inherit the page's resources.
          const resources = cosDict(Object.fromEntries(originalResources.entries.map(entry => [entry.key.decoded, entry.value])));
          const existing = asDict(workingDoc.cos.resolve(dictGet(resources, "XObject")));
          const forms = cosDict(existing ? Object.fromEntries(existing.entries.map(entry => [entry.key.decoded, entry.value])) : {});
          memory?.retain(256 + (resources.entries.length + forms.entries.length) * 192);
          let name = "QRot", suffix = 0;
          while (dictGet(forms, name)) { yield; name = `QRot${++suffix}`; }
          const form = workingDoc.cos.allocateObject(cosStream(raw, { dict: cosDict({ Type: cosName("XObject"), Subtype: cosName("Form"),
            BBox: cosArray([x0, y0, x1, y1].map(value => cosNumber(value))), Resources: originalResources
          }), memory }));
          dictSet(forms, name, form); dictSet(resources, "XObject", forms); dictSet(page.dict, "Resources", resources);
          raw = enc.encode(`/${name} Do\n`);
        }
        const pre = enc.encode(cmCmd);
        const post = enc.encode("\nQ\n");
        const combined = new Uint8Array(pre.length + raw.length + post.length);
        combined.set(pre, 0);
        combined.set(raw, pre.length);
        combined.set(post, pre.length + raw.length);
        page.setRawContentStream(combined);
        page.setRotation(0);
      }
    }
  }

  if (generateAppearances) {
    try { yield* generateDocumentFormAppearancesSteps(workingDoc.cos); }
    catch (error) {
      if (error instanceof PdfError && error.code === "E_LIMIT") throw error;
      if (!(error instanceof PdfError) || error.code !== "E_CAPABILITY") throw error;
      return { exitCode: 2, stdout: "", stderr: `qpdf: ${inputFile}: ${error.message}\n` };
    }
  }

  // Apply --flatten-annotations
  if (flattenAnnotations !== false) {
    const catalog = workingDoc.cos.resolveDict(workingDoc.cos.rootRef);
    const form = workingDoc.cos.resolveDict(catalog && dictGet(catalog, "AcroForm"));
    const needAppearances = workingDoc.cos.resolve(form && dictGet(form, "NeedAppearances"));
    const preserveWidgets = needAppearances?.kind === "boolean" && needAppearances.value;
    if (preserveWidgets) onWarning("document does not have updated appearance streams, so form fields will not be flattened");
    const enc = new TextEncoder();
    for (const page of workingDoc.getPages()) {
      yield;
      const annotsNode = workingDoc.cos.resolve(dictGet(page.dict, "Annots"));
      const annotsArr = asArray(annotsNode);
      if (!annotsArr) continue;
      let appearancesIsolated = false, textIsolated = false;
      const survivingAnnots: PdfCosNode[] = [];
      for (const item of annotsArr.items) {
        const annotDict = asDict(workingDoc.cos.resolve(item));
        if (!annotDict) continue;
        const subtype = asName(dictGet(annotDict, "Subtype"))?.decoded;
        if (subtype === "Link" || subtype === "Popup" || (preserveWidgets && subtype === "Widget")) {
          survivingAnnots.push(item);
          continue;
        }
        const flags = asNumber(workingDoc.cos.resolve(dictGet(annotDict, "F")))?.value ?? 0;
        const isInvisibleOrHidden = (flags & 1) !== 0 || (flags & 2) !== 0;
        if (isInvisibleOrHidden) continue;
        if (flattenAnnotations === "print" && (flags & 4) === 0) {
          continue;
        }
        if (flattenAnnotations === "screen" && (flags & 32) !== 0) {
          continue;
        }
        const rectArr = asArray(workingDoc.cos.resolve(dictGet(annotDict, "Rect")));
        const rx0 = asNumber(workingDoc.cos.resolve(rectArr?.items[0]))?.value ?? 72;
        const ry0 = asNumber(workingDoc.cos.resolve(rectArr?.items[1]))?.value ?? 72;
        const rx1 = asNumber(workingDoc.cos.resolve(rectArr?.items[2]))?.value ?? rx0 + 50;
        const ry1 = asNumber(workingDoc.cos.resolve(rectArr?.items[3]))?.value ?? ry0 + 20;

        // Check for custom /AP << /N ... >> appearance stream
        const apDict = asDict(workingDoc.cos.resolve(dictGet(annotDict, "AP")));
        let apReference = apDict ? dictGet(apDict, "N") : undefined;
        let apStreamNode = workingDoc.cos.resolve(apReference);
        if (apStreamNode?.kind === "dict") {
          const asState = asName(workingDoc.cos.resolve(dictGet(annotDict, "AS")))?.decoded;
          apReference = asState !== undefined ? dictGet(apStreamNode, asState) : apStreamNode.entries[0]?.value;
          apStreamNode = workingDoc.cos.resolve(apReference);
          // An explicitly selected missing state paints nothing, including no fallback text.
          if (asState !== undefined && apStreamNode?.kind !== "stream") continue;
        }
        if (apStreamNode?.kind === "stream") {
          const apBytes = workingDoc.cos.decodeStream(apStreamNode);
          if (apBytes.byteLength > 0) {
            if (!appearancesIsolated) {
              // Appearances start in the page's initial graphics state, including its clip.
              const original = page.getRawContentStream();
              const isolated = new Uint8Array(original.length + 5);
              isolated.set(enc.encode("q\n"));
              isolated.set(original, 2);
              isolated.set(enc.encode("\nQ\n"), original.length + 2);
              page.setRawContentStream(isolated);
              appearancesIsolated = true;
            }
            const bboxArr = asArray(workingDoc.cos.resolve(dictGet(apStreamNode.dict, "BBox")));
            const bx0 = asNumber(workingDoc.cos.resolve(bboxArr?.items[0]))?.value ?? 0;
            const by0 = asNumber(workingDoc.cos.resolve(bboxArr?.items[1]))?.value ?? 0;
            const bx1 = asNumber(workingDoc.cos.resolve(bboxArr?.items[2]))?.value ?? Math.max(1, rx1 - rx0);
            const by1 = asNumber(workingDoc.cos.resolve(bboxArr?.items[3]))?.value ?? Math.max(1, ry1 - ry0);
            const matArr = asArray(workingDoc.cos.resolve(dictGet(apStreamNode.dict, "Matrix")));
            let ma = 1, mb = 0, mc = 0, md = 1, me = 0, mf = 0;
            let hasFormMatrix = false;
            if (matArr && matArr.items.length >= 6) {
              const mNums = matArr.items.slice(0, 6).map(it => asNumber(workingDoc.cos.resolve(it))?.value ?? 0);
              ma = mNums[0]!; mb = mNums[1]!; mc = mNums[2]!; md = mNums[3]!; me = mNums[4]!; mf = mNums[5]!;
              hasFormMatrix = true;
            }
            const corners = [
              [bx0 * ma + by0 * mc + me, bx0 * mb + by0 * md + mf],
              [bx1 * ma + by0 * mc + me, bx1 * mb + by0 * md + mf],
              [bx0 * ma + by1 * mc + me, bx0 * mb + by1 * md + mf],
              [bx1 * ma + by1 * mc + me, bx1 * mb + by1 * md + mf],
            ];
            const tbx0 = Math.min(...corners.map(c => c[0]!));
            const tby0 = Math.min(...corners.map(c => c[1]!));
            const tbx1 = Math.max(...corners.map(c => c[0]!));
            const tby1 = Math.max(...corners.map(c => c[1]!));
            const bw = Math.max(1e-6, tbx1 - tbx0);
            const bh = Math.max(1e-6, tby1 - tby0);
            const scaleX = (rx1 - rx0) / bw;
            const scaleY = (ry1 - ry0) / bh;
            const tx = rx0 - tbx0 * scaleX;
            const ty = ry0 - tby0 * scaleY;

            // Keep appearance resources scoped to their Form, without rewriting operands.
            dictSet(apStreamNode.dict, "Type", cosName("XObject"));
            dictSet(apStreamNode.dict, "Subtype", cosName("Form"));
            dictSet(apStreamNode.dict, "BBox", cosArray([Math.min(bx0, bx1), Math.min(by0, by1), Math.max(bx0, bx1), Math.max(by0, by1)].map(value => cosNumber(value))));
            if (hasFormMatrix) dictSet(apStreamNode.dict, "Matrix", cosArray([ma, mb, mc, md, me, mf].map(value => cosNumber(value))));
            else dictDelete(apStreamNode.dict, "Matrix");
            dictDelete(apStreamNode.dict, "Length");
            const pageRes = page.getResourcesDict();
            let forms = asDict(workingDoc.cos.resolve(dictGet(pageRes, "XObject")));
            if (!forms) { forms = cosDict({}); dictSet(pageRes, "XObject", forms); }
            let suffix = 1;
            while (dictGet(forms, `QAP${suffix}`)) suffix++;
            const name = `QAP${suffix}`;
            dictSet(forms, name, apReference?.kind === "ref" ? apReference : workingDoc.cos.allocateObject(apStreamNode));
            const curContent = page.getRawContentStream();
            const paint = enc.encode(`\nq ${scaleX} 0 0 ${scaleY} ${tx} ${ty} cm\n/${name} Do\nQ\n`);
            const combined = new Uint8Array(curContent.length + paint.length);
            combined.set(curContent);
            combined.set(paint, curContent.length);
            page.setRawContentStream(combined);
            textIsolated = false;
          }
          // A valid appearance, including an empty stream, replaces fallback text.
          continue;
        }

        const contentsNode = dictGet(annotDict, "Contents");
        let text =
          contentsNode?.kind === "string" ? decodePdfString(contentsNode).trim() : "";
        if (!text) {
          const parentDict = asDict(workingDoc.cos.resolve(dictGet(annotDict, "Parent")));
          const vNode =
            workingDoc.cos.resolve(dictGet(annotDict, "V")) ??
            (parentDict ? workingDoc.cos.resolve(dictGet(parentDict, "V")) : undefined);
          const asStateNode = workingDoc.cos.resolve(dictGet(annotDict, "AS"));
          if (vNode?.kind === "string") {
            text = decodePdfString(vNode).trim();
          } else if (vNode?.kind === "name" && vNode.decoded !== "Off") {
            text = vNode.decoded;
          } else if (asStateNode?.kind === "name" && asStateNode.decoded !== "Off") {
            text = asStateNode.decoded;
          }
        }
        if (text.length > 0) {
          // Match retained annotation drawing's explicit initial-content scope.
          if (!textIsolated) {
            const content = page.getContentAst();
            if (content.length) page.setContentAst([{ kind: "graphics-group", ops: content }]);
          }
          page.drawText(text, { x: rx0, y: ry0, size: 10 });
          textIsolated = true;
        }
      }
      if (survivingAnnots.length > 0) {
        dictSet(page.dict, "Annots", cosArray(survivingAnnots));
      } else {
        dictDelete(page.dict, "Annots");
      }
    }
    if (!preserveWidgets && catalog && dictGet(catalog, "AcroForm")) {
      dictDelete(catalog, "AcroForm");
      workingDoc.cos.requiresFullRewrite = true;
    }
  }

  // Apply --externalize-inline-images
  if (externalizeInlineImages) yield* externalizeDocumentInlineImages(workingDoc);

  function* externalizeDocumentInlineImages(workingDoc: PdfDocument): Generator<void, void, void> {
    const keyExpandMap: Record<string, string> = {
      BPC: "BitsPerComponent",
      CS: "ColorSpace",
      D: "Decode",
      DP: "DecodeParms",
      F: "Filter",
      H: "Height",
      IM: "ImageMask",
      I: "Interpolate",
      W: "Width",
    };
    const csExpandMap: Record<string, string> = {
      G: "DeviceGray",
      RGB: "DeviceRGB",
      CMYK: "DeviceCMYK",
      I: "Indexed",
    };
    const filterExpandMap: Record<string, string> = {
      AHx: "ASCIIHexDecode",
      A85: "ASCII85Decode",
      LZW: "LZWDecode",
      Fl: "FlateDecode",
      RL: "RunLengthDecode",
      CCF: "CCITTFaxDecode",
      DCT: "DCTDecode",
    };
    let extCounter = 1;
    const visitedForms = new Set<PdfCosStream>();
    function transformContent(nodes: readonly import("@poe-code/pdf-ast").PdfContentNode[], pageRes: PdfCosDict) {
      let modified = false;
      let xobjSub = asDict(workingDoc.cos.resolve(dictGet(pageRes, "XObject")));
      if (xobjSub) xobjSub = { ...xobjSub, entries: xobjSub.entries.slice() };
      const transformNodes = (
        nodes: readonly import("@poe-code/pdf-ast").PdfContentNode[]
      ): import("@poe-code/pdf-ast").PdfContentNode[] => {
        const out: import("@poe-code/pdf-ast").PdfContentNode[] = [];
        for (const node of nodes) {
          if (node.kind === "graphics-group") {
            out.push({ kind: "graphics-group", ops: transformNodes(node.ops) });
          } else if (node.kind === "marked-content") {
            out.push({ ...node, children: transformNodes(node.children) });
          } else if (node.kind === "xobject") {
            const form = workingDoc.cos.resolve(xobjSub && dictGet(xobjSub, node.name));
            if (form?.kind === "stream" && asName(dictGet(form.dict, "Subtype"))?.decoded === "Form" && !visitedForms.has(form)) {
              visitedForms.add(form);
              const resources = workingDoc.cos.resolveDict(dictGet(form.dict, "Resources")) ?? pageRes;
              const next = transformContent(parseContentStream(workingDoc.cos.decodeStream(form), memory), resources);
              if (next.modified) {
                const dict: PdfCosDict = { ...form.dict, entries: form.dict.entries.slice() };
                dictSet(dict, "Resources", next.resources);
                dictDelete(dict, "Filter");
                dictDelete(dict, "DecodeParms");
                Object.assign(form, cosStream(serializeContentAst(next.nodes, memory), { memory, dict, compress: streamDataMode !== "uncompress" }));
              }
            }
            out.push(node);
          } else if (node.kind === "inline-image" && node.data.byteLength >= iiMinBytes) {
            if (!xobjSub) {
              xobjSub = cosDict({});
            }
            let resName = `ImExt${extCounter++}`;
            while (dictGet(xobjSub, resName)) {
              resName = `ImExt${extCounter++}`;
            }
            const imgDict = cosDict({
              Type: cosName("XObject"),
              Subtype: cosName("Image"),
            });
            for (const entry of node.dict.entries) {
              const fullKey = keyExpandMap[entry.key.decoded] ?? entry.key.decoded;
              let val = entry.value;
              if (fullKey === "ColorSpace" && val.kind === "name") {
                if (csExpandMap[val.decoded]) val = cosName(csExpandMap[val.decoded]!);
                else if (!["DeviceGray", "DeviceRGB", "DeviceCMYK", "Pattern"].includes(val.decoded)) {
                  const colorSpaces = workingDoc.cos.resolveDict(dictGet(pageRes, "ColorSpace"));
                  if (colorSpaces) val = dictGet(colorSpaces, val.decoded) ?? val;
                }
              } else if (fullKey === "Filter" && val.kind === "name") {
                val = cosName(filterExpandMap[val.decoded] ?? val.decoded);
              }
              dictSet(imgDict, fullKey, val);
            }
            const imgStreamRef = workingDoc.cos.allocateObject(cosStream(node.data, { dict: imgDict, memory }));
            dictSet(xobjSub, resName, imgStreamRef);
            out.push({ kind: "xobject", name: resName });
            modified = true;
          } else {
            out.push(node);
          }
        }
        return out;
      };
      const nextAst = transformNodes(nodes);
      const resources: PdfCosDict = { ...pageRes, entries: pageRes.entries.slice() };
      if (modified) dictSet(resources, "XObject", xobjSub!);
      return { modified, nodes: nextAst, resources };
    }
    for (const page of workingDoc.getPages()) {
      yield;
      const next = transformContent(page.getContentAst(), page.getResourcesDict());
      if (next.modified) {
        dictSet(page.dict, "Resources", next.resources);
        page.setContentAst(next.nodes, streamDataMode !== "uncompress");
      }
    }
  }

  if (removeUnreferencedResources === "yes" || (splitPagesGroup !== undefined && (yield* shouldPruneResources(workingDoc)))) yield* pruneResources(workingDoc);

  // Apply --remove-page-labels and --set-page-labels
  let pageLabels;
  try { pageLabels = parseQpdfPageLabels(pageLabelSpecs, workingDoc.getPageCount()); }
  catch (error) {
      if (error instanceof PdfError && error.code === "E_LIMIT") throw error; return { exitCode: 2, stdout: "", stderr: `qpdf: ${(error as Error).message}\n` }; }
  if (removePageLabels || pageLabels.length > 0) {
    const rootDict = asDict(workingDoc.cos.resolve(workingDoc.cos.rootRef));
    if (rootDict) {
      if (removePageLabels && pageLabels.length === 0) {
        dictDelete(rootDict, "PageLabels");
      } else if (pageLabels.length > 0) {
        const numsItems: PdfCosNode[] = [];
        for (const { index, style, start, prefix } of pageLabels) {
          const labelDict = cosDict({});
          if (style !== undefined) {
            dictSet(labelDict, "S", cosName(style));
          }
          if (start !== undefined && start !== 1) {
            dictSet(labelDict, "St", cosNumber(start));
          }
          if (prefix) {
            dictSet(labelDict, "P", cosString(prefix));
          }
          numsItems.push(cosNumber(index), labelDict);
        }
        dictSet(rootDict, "PageLabels", workingDoc.cos.allocateObject(cosDict({ Nums: cosArray(numsItems) })));
      }
    }
  }

  // Apply --remove-info, --remove-metadata, --remove-structure, --remove-acroform
  if (removeInfo || removeMetadata || removeStructure || removeAcroform) {
    const rootDict = asDict(workingDoc.cos.resolve(workingDoc.cos.rootRef));
    if (removeInfo) {
      if (rootDict) dictDelete(rootDict, "Metadata");
      const infoDict = workingDoc.cos.infoRef
        ? asDict(workingDoc.cos.resolve(workingDoc.cos.infoRef))
        : undefined;
      if (infoDict) {
        const modDate = dictGet(infoDict, "ModDate");
        infoDict.entries.length = 0;
        if (modDate) {
          dictSet(infoDict, "ModDate", modDate);
        } else {
          workingDoc.cos.infoRef = undefined;
        }
      }
    }
    if (removeMetadata && rootDict) {
      dictDelete(rootDict, "Metadata");
    }
    if (removeStructure && rootDict) {
      dictDelete(rootDict, "StructTreeRoot");
      dictDelete(rootDict, "MarkInfo");
    }
    if (removeAcroform && rootDict) {
      dictDelete(rootDict, "AcroForm");
    }
  }

  // Expand --copy-attachments-from
  for (const copySpec of copyAttachmentsSpecs) {
      yield;
    const srcBytes = loadBytes(copySpec.file);
    if (!srcBytes) {
      return { exitCode: 2, stdout: "", stderr: `qpdf: cannot open ${copySpec.file}\n` };
    }
    let srcDoc: PdfDocument;
    try { srcDoc = (yield* PdfDocument.loadSteps(srcBytes, { memoryBudget, onWarning: message => onWarning(message, copySpec.file), recovery: options.suppressRecovery ? "strict" : "repair", streamRecovery: "qpdf", ...(copySpec.password ? { password: copySpec.password } : {}) })); }
    catch (error) {
      if (error instanceof PdfError && error.code === "E_LIMIT") throw error;
      if (!(error instanceof PdfPasswordError)) throw error;
      return { exitCode: 2, stdout: "", stderr: `qpdf: ${copySpec.file}: invalid password\n` };
    }
    const copyMetadata = (node: PdfCosNode, depth = 0): PdfCosNode => {
      if (depth > 100) throw new Error("Attachment metadata depth limit exceeded");
      if (node.kind === "ref") return copyMetadata(srcDoc.cos.resolve(node) ?? { kind: "null" }, depth + 1);
      if (node.kind === "array") return cosArray(node.items.map(item => copyMetadata(item, depth + 1)));
      if (node.kind === "dict") return { kind: "dict", entries: node.entries.map(entry => ({ key: entry.key, value: copyMetadata(entry.value, depth + 1) })) };
      return node;
    };
    const srcRoot = asDict(srcDoc.cos.resolve(srcDoc.cos.rootRef));
    const srcNames = srcRoot ? asDict(srcDoc.cos.resolve(dictGet(srcRoot, "Names"))) : undefined;
    const srcEf = srcNames ? asDict(srcDoc.cos.resolve(dictGet(srcNames, "EmbeddedFiles"))) : undefined;
    const flatPairs: PdfCosNode[] = [];
    const collectSrcEf = (nodeDict: PdfCosDict | undefined, visited = new Set<number>()) => {
      if (!nodeDict) return;
      const nArr = asArray(srcDoc.cos.resolve(dictGet(nodeDict, "Names")));
      if (nArr) flatPairs.push(...nArr.items);
      const kArr = asArray(srcDoc.cos.resolve(dictGet(nodeDict, "Kids")));
      if (kArr) {
        for (const kid of kArr.items) {
          if (kid.kind === "ref") {
            if (visited.has(kid.objectNumber)) continue;
            visited.add(kid.objectNumber);
          }
          collectSrcEf(asDict(srcDoc.cos.resolve(kid)), visited);
        }
      }
    };
    collectSrcEf(srcEf);
    const srcNamesArr = flatPairs.length > 0 ? { items: flatPairs } : undefined;
    if (srcNamesArr) {
      for (let idx = 0; idx + 1 < srcNamesArr.items.length; idx += 2) {
        const kNode = srcDoc.cos.resolve(srcNamesArr.items[idx]);
        const origKey = kNode?.kind === "string" ? decodePdfString(kNode) : `att_${idx}`;
        const fsDict = asDict(srcDoc.cos.resolve(srcNamesArr.items[idx + 1]));
        if (!fsDict) continue;
        const ufNode = srcDoc.cos.resolve(dictGet(fsDict, "UF") ?? dictGet(fsDict, "F"));
        const fnStr = ufNode?.kind === "string" ? decodePdfString(ufNode) : origKey;
        const efDict = asDict(srcDoc.cos.resolve(dictGet(fsDict, "EF")));
        const stNode = efDict
          ? srcDoc.cos.resolve(
              dictGet(efDict, "UF") ??
                dictGet(efDict, "F") ??
                dictGet(efDict, "DOS") ??
                dictGet(efDict, "Mac") ??
                dictGet(efDict, "Unix")
            )
          : undefined;
        if (stNode?.kind === "stream") {
          const data = srcDoc.cos.decodeStream(stNode);
          const newKey = `${copySpec.prefix}${origKey}`;
          const rootDict = asDict(workingDoc.cos.resolve(workingDoc.cos.rootRef));
          if (rootDict) {
            let namesDict = asDict(workingDoc.cos.resolve(dictGet(rootDict, "Names")));
            if (!namesDict) {
              namesDict = cosDict({});
              dictSet(rootDict, "Names", workingDoc.cos.allocateObject(namesDict));
            }
            let efTree = asDict(workingDoc.cos.resolve(dictGet(namesDict, "EmbeddedFiles")));
            if (!efTree) {
              efTree = cosDict({ Names: cosArray([]) });
              dictSet(namesDict, "EmbeddedFiles", workingDoc.cos.allocateObject(efTree));
            }
            let namesArr = asArray(workingDoc.cos.resolve(dictGet(efTree, "Names")));
            if (!namesArr) {
              namesArr = cosArray([]);
              dictSet(efTree, "Names", namesArr);
            }
            for (let j = 0; j + 1 < namesArr.items.length; j += 2) {
              const exNode = workingDoc.cos.resolve(namesArr.items[j]);
              if (exNode?.kind === "string" && decodePdfString(exNode) === newKey) {
                return { exitCode: 2, stdout: "", stderr: `qpdf: duplicate attachment key ${newKey}\n` };
              }
            }
            const metadata = cosDict({ Type: cosName("EmbeddedFile"), Params: cosDict({ Size: cosNumber(data.byteLength) }) });
            for (const key of ["Subtype", "Params"]) {
              const value = dictGet(stNode.dict, key);
              if (value) dictSet(metadata, key, copyMetadata(value));
            }
            const efStreamRef = workingDoc.cos.allocateObject(cosStream(data, { dict: metadata, memory }));
            const fsRef = workingDoc.cos.allocateObject(
              cosDict({
                Type: cosName("Filespec"),
                F: cosString(fnStr),
                UF: cosString(fnStr),
                EF: cosDict({ F: efStreamRef, UF: efStreamRef })
              })
            );
            namesArr.items.push(cosString(newKey), fsRef);
          }
        }
      }
    }
  }

  // Apply --remove-attachment and --add-attachment
  if (removeAttachmentKeys.length > 0 || addAttachmentSpecs.length > 0) {
    const rootDict = asDict(workingDoc.cos.resolve(workingDoc.cos.rootRef));
    if (rootDict) {
      let namesDict = asDict(workingDoc.cos.resolve(dictGet(rootDict, "Names")));
      if (!namesDict) {
        namesDict = cosDict({});
        dictSet(rootDict, "Names", workingDoc.cos.allocateObject(namesDict));
      }
      let efTree = asDict(workingDoc.cos.resolve(dictGet(namesDict, "EmbeddedFiles")));
      if (!efTree) {
        efTree = cosDict({ Names: cosArray([]) });
        dictSet(namesDict, "EmbeddedFiles", workingDoc.cos.allocateObject(efTree));
      }
      const flattenedEfPairs: PdfCosNode[] = [];
      const flattenEfTree = (nodeDict: PdfCosDict | undefined, visited = new Set<number>()) => {
        if (!nodeDict) return;
        const nArr = asArray(workingDoc.cos.resolve(dictGet(nodeDict, "Names")));
        if (nArr) flattenedEfPairs.push(...nArr.items);
        const kArr = asArray(workingDoc.cos.resolve(dictGet(nodeDict, "Kids")));
        if (kArr) {
          for (const kid of kArr.items) {
            if (kid.kind === "ref") {
              if (visited.has(kid.objectNumber)) continue;
              visited.add(kid.objectNumber);
            }
            flattenEfTree(asDict(workingDoc.cos.resolve(kid)), visited);
          }
        }
      };
      flattenEfTree(efTree);
      dictDelete(efTree, "Kids");
      let namesArr = cosArray(flattenedEfPairs);
      dictSet(efTree, "Names", namesArr);

      if (removeAttachmentKeys.length > 0) {
        const remSet = new Set(removeAttachmentKeys), missing = new Set(removeAttachmentKeys);
        const kept: PdfCosNode[] = [];
        for (let k = 0; k + 1 < namesArr.items.length; k += 2) {
          const keyNode = workingDoc.cos.resolve(namesArr.items[k]);
          const keyStr = keyNode?.kind === "string" ? decodePdfString(keyNode) : "";
          missing.delete(keyStr);
          if (!remSet.has(keyStr)) {
            kept.push(namesArr.items[k]!, namesArr.items[k + 1]!);
          } else {
            // Other references (such as catalog AF) must no longer expose the file.
            const spec = namesArr.items[k + 1]!;
            if (spec.kind === "ref") workingDoc.cos.setObject(spec.objectNumber, cosNull(), spec.generationNumber);
          }
        }
        if (missing.size) return { exitCode: 2, stdout: "", stderr: `qpdf: attachment ${missing.values().next().value} not found\n` };
        dictSet(efTree, "Names", cosArray(kept));
        namesArr = asArray(dictGet(efTree, "Names"))!;
      }

      for (const addSpec of addAttachmentSpecs) {
      yield;
        const attBytes = loadBytes(addSpec.file);
        if (!attBytes) {
          return { exitCode: 2, stdout: "", stderr: `qpdf: cannot open attachment ${addSpec.file}\n` };
        }
        let existingIdx = -1;
        for (let idx = 0; idx + 1 < namesArr.items.length; idx += 2) {
          const kNode = workingDoc.cos.resolve(namesArr.items[idx]);
          if (kNode?.kind === "string" && decodePdfString(kNode) === addSpec.key) {
            existingIdx = idx;
            break;
          }
        }
        if (existingIdx >= 0 && !addSpec.replace) {
          return { exitCode: 2, stdout: "", stderr: `qpdf: duplicate attachment key ${addSpec.key}\n` };
        }
        const efStreamRef = workingDoc.cos.allocateObject(
          cosStream(attBytes, { memory,
            dict: cosDict({
              Type: cosName("EmbeddedFile"),
              ...(addSpec.mimetype !== undefined ? { Subtype: cosName(addSpec.mimetype) } : {}),
              Params: cosDict({
                Size: cosNumber(attBytes.byteLength),
                ...(addSpec.creationdate !== undefined ? { CreationDate: cosString(addSpec.creationdate) } : {}),
                ...(addSpec.moddate !== undefined ? { ModDate: cosString(addSpec.moddate) } : {})
              })
            })
          })
        );
        const fsDict = cosDict({
          Type: cosName("Filespec"),
          F: cosString(addSpec.filename),
          UF: cosString(addSpec.filename),
          EF: cosDict({ F: efStreamRef, UF: efStreamRef })
        });
        if (addSpec.description) {
          dictSet(fsDict, "Desc", cosString(addSpec.description));
        }
        const fsRef = workingDoc.cos.allocateObject(fsDict);
        if (existingIdx >= 0) {
          namesArr.items[existingIdx + 1] = fsRef;
        } else {
          namesArr.items.push(cosString(addSpec.key), fsRef);
        }
      }
    }
  }

  if (copyAttachmentsSpecs.length || removeAttachmentKeys.length || addAttachmentSpecs.length) {
    const root = asDict(workingDoc.cos.resolve(workingDoc.cos.rootRef));
    const names = root && asDict(workingDoc.cos.resolve(dictGet(root, "Names")));
    const tree = names && asDict(workingDoc.cos.resolve(dictGet(names, "EmbeddedFiles")));
    const array = tree && asArray(workingDoc.cos.resolve(dictGet(tree, "Names")));
    if (array && array.items.length % 2 === 0) {
      const pairs = [];
      for (let i = 0; i < array.items.length; i += 2) {
        const key = workingDoc.cos.resolve(array.items[i]);
        if (key?.kind !== "string") break;
        pairs.push({ key: key.bytes, items: array.items.slice(i, i + 2) });
      }
      // PDF name trees use unsigned string bytes; malformed arrays keep their token order.
      if (pairs.length * 2 === array.items.length) {
        pairs.sort((a, b) => {
          for (let i = 0; i < Math.min(a.key.length, b.key.length); i++) {
            if (a.key[i] !== b.key[i]) return a.key[i]! - b.key[i]!;
          }
          return a.key.length - b.key.length;
        });
        for (const [i, pair] of pairs.entries()) {
          array.items[i * 2] = pair.items[0]!;
          array.items[i * 2 + 1] = pair.items[1]!;
        }
      }
    }
  }

  let outputEncryption = decrypt ? undefined : encryptConfig ?? (baseDoc.cos.encryption ? { encryption: baseDoc.cos.encryption } : undefined);
  if (options.copyEncryption !== undefined) {
    const bytes = loadBytes(options.copyEncryption);
    if (!bytes) return { exitCode: 2, stdout: "", stderr: `qpdf: cannot open ${options.copyEncryption}\n` };
    try {
      const source = yield* parseCosDocumentSteps(bytes, { memoryBudget, password: options.encryptionFilePassword ?? "", onWarning, recovery: options.suppressRecovery ? "strict" : "repair", xrefMode: "qpdf" });
      outputEncryption = source.encryption ? { encryption: source.encryption } : undefined;
    } catch (error) {
      if (!(error instanceof PdfPasswordError)) throw error;
      return { exitCode: 2, stdout: "", stderr: `qpdf: ${options.copyEncryption}: invalid password\n` };
    }
  }
  const encryption = outputEncryption?.encryption;
  if (forceVersion && encryption && comparePdfVersions(forceVersion, encryption.revision >= 6 ? "1.7.8" : encryption.revision === 5 ? "1.7.3" : encryption.version === 4 ? "1.6" : encryption.revision >= 3 ? "1.4" : "1.3") < 0) outputEncryption = undefined;

  const finalTarget = replaceInput ? inputFile : outputFile;
  if (!finalTarget) {
    return { exitCode: 2, stdout: "", stderr: "qpdf: an output file is required\n" };
  }
  if (!replaceInput && inputFile && inputFile !== "-" && finalTarget === inputFile) {
    return {
      exitCode: 2,
      stdout: "",
      stderr: "qpdf: output file may not be the same as the input file (use --replace-input)\n"
    };
  }

  if (coalesceContents) {
    for (const page of workingDoc.getPages()) {
      yield;
      const contents = workingDoc.cos.resolve(dictGet(page.dict, "Contents"));
      if (contents?.kind !== "array") continue;
      const chunks: Uint8Array[] = [];
      let length = 0;
      for (const item of contents.items) {
        const stream = workingDoc.cos.resolve(item);
        if (stream?.kind !== "stream") continue;
        yield { cos: workingDoc.cos, stream, rejectInvalidDistances: true };
        const bytes = workingDoc.cos.decodeStream(stream);
        memory?.retain(16);
        chunks.push(bytes);
        length += bytes.length + 1;
      }
      memory?.retain(length);
      const bytes = new Uint8Array(length);
      let offset = 0;
      for (const chunk of chunks) {
        yield;
        bytes.set(chunk, offset); offset += chunk.length; bytes[offset++] = 10;
      }
      dictSet(page.dict, "Contents", workingDoc.cos.allocateObject(cosStream(bytes, { memory })));
    }
  }

  const shouldNormalizeContent =
    normalizeContentFlag !== undefined
      ? normalizeContentFlag
      : qdf;
  if (options.optimizeImages) yield* optimizeImages(workingDoc, options);

  const requiresDecodedStreams = streamDataMode === "uncompress" || shouldNormalizeContent;

  for (const object of workingDoc.cos.objects.values()) {
    yield;
    if (object.value.kind !== "stream") continue;
    try {
      yield { cos: workingDoc.cos, stream: object.value, rejectInvalidDistances: requiresDecodedStreams };
      const filter = workingDoc.cos.resolve(dictGet(object.value.dict, "Filter") ?? dictGet(object.value.dict, "F"));
      const filters = filter?.kind === "array" ? filter.items.map(item => workingDoc.cos.resolve(item)) : [filter];
      if (streamDataMode === "uncompress" && canDecodePdfFilters(filters, decodeLevel)) {
        const bytes = decodeLevel === "all" ? decodeStreamObject(object.value, workingDoc.cos.maxDecompressedBytes, n => workingDoc.cos.resolve(n), true, memory, true) : workingDoc.cos.decodeStream(object.value);
        workingDoc.cos.objects.set(object.objectNumber, { ...object, value: cosStream(bytes, { memory, dict: { ...object.value.dict, entries: object.value.dict.entries.filter(entry => !["Filter", "F", "DecodeParms", "DP", "Length"].includes(entry.key.decoded)) } }) });
      }
    }
    catch (error) {
      if (error instanceof PdfError && error.code === "E_LIMIT") throw error;
      if (!(error instanceof PdfError) || (error.code !== "E_PARSE" && error.code !== "E_CAPABILITY")) throw error;
      if (requiresDecodedStreams) return { exitCode: 2, stdout: "", stderr: `qpdf: ${inputFile}: object ${object.objectNumber}: ${error.message}\n` };
      onWarning(`object ${object.objectNumber}: ${error.message}; preserving encoded stream; resulting file may have problems`);
    }
  }

  function* compressStreams(document: PdfDocument): Generator<void, void, void> {
    if (streamDataMode !== "compress" || shouldNormalizeContent) return;
    for (const [number, object] of document.cos.objects) {
      yield;
      if (object.value.kind !== "stream") continue;
      const filter = document.cos.resolve(dictGet(object.value.dict, "Filter") ?? dictGet(object.value.dict, "F"));
      const filters = filter?.kind === "array" ? filter.items.map(item => document.cos.resolve(item)) : [filter];
      if (!filter || canDecodePdfFilters(filters, decodeLevel) && (recompressFlate || !(filter?.kind === "name" && ["FlateDecode", "Fl"].includes(filter.decoded)))) {
        let bytes: Uint8Array;
        try { bytes = decodeLevel === "all" ? decodeStreamObject(object.value, document.cos.maxDecompressedBytes, n => document.cos.resolve(n), false, memory, true) : document.cos.decodeStream(object.value); }
        catch (error) {
          if (error instanceof PdfError && (error.code === "E_PARSE" || error.code === "E_CAPABILITY")) continue;
          throw error;
        }
        document.cos.objects.set(number, { ...object, value: cosStream(bytes, { memory, dict: { ...object.value.dict, entries: object.value.dict.entries.filter(entry => !["Filter", "F", "DecodeParms", "DP", "Length"].includes(entry.key.decoded)) }, compress: true, compressionLevel }) });
      }
    }
  }

  const catalog = workingDoc.cos.resolveDict(workingDoc.cos.rootRef)!;
  const extensions = workingDoc.cos.resolveDict(dictGet(catalog, "Extensions"));
  const adobe = workingDoc.cos.resolveDict(extensions && dictGet(extensions, "ADBE"));
  const version = outputPdfVersion(inputVersion, adobe, minVersion, forceVersion);
  const outputVersion = version.slice(0, 3);
  workingDoc.setVersion(outputVersion);
  dictDelete(catalog, "Version");
  setPdfExtension(catalog, extensions, version);

  // Split pages if requested (--split-pages[=n])
  if (splitPagesGroup !== undefined) {
    const total = workingDoc.getPageCount();
    const wMeta = workingDoc.getMetadata();
    for (let startIdx = 0; startIdx < total; startIdx += splitPagesGroup) {
      yield;
      const endIdx = Math.min(total - 1, startIdx + splitPagesGroup - 1);
      const subDoc = PdfDocument.create({ memoryBudget });
      subDoc.setVersion(outputVersion);
      setPdfExtension(subDoc.cos.resolveDict(subDoc.cos.rootRef)!, undefined, version);
      if (wMeta.title) subDoc.setTitle(wMeta.title);
      if (wMeta.author) subDoc.setAuthor(wMeta.author);
      if (wMeta.subject) subDoc.setSubject(wMeta.subject);
      if (wMeta.keywords) subDoc.setKeywords(wMeta.keywords);
      const indices: number[] = [];
      for (let k = startIdx; k <= endIdx; k++) indices.push(k);
      yield* copySelectedPageLabels(subDoc, workingDoc, indices);
      (yield* subDoc.copyPagesFromSteps(workingDoc, indices));
      if (shouldNormalizeContent) {
        for (const page of subDoc.getPages()) {
          yield;
          page.getRawContentStream();
        }
      }
      yield* compressStreams(subDoc);
      const splitName = formatSplitName(finalTarget, total, splitPagesGroup, startIdx + 1, endIdx + 1);
      const saveOptions = { qdf, normalizeContent: shouldNormalizeContent, decodeLevel, linearize, compressionLevel, objectStreams: objectStreamsMode };
      let bytes = yield* (deterministicId ? saveDeterministicDocumentSteps(subDoc, saveOptions) : subDoc.saveSteps(saveOptions));
      if (outputEncryption) {
        bytes = (yield* encryptCosDocumentSteps((yield* parseCosDocumentSteps(bytes, { memoryBudget })), outputEncryption));
      }
      files.set(splitName, bytes);
    }
    return { exitCode: 0, stdout: "", stderr: options.progress ? `qpdf: ${finalTarget}: write progress: 100%\n` : "" };
  }

  // Save final PDF. Preserve the existing linearization choice before sweeping
  // its obsolete marker along with other objects outside the live trailer graph.
  const wasLinearized = [...workingDoc.cos.objects.values()].some(({ value }) => value.kind === "dict" && dictGet(value, "Linearized"));
  yield* compressStreams(workingDoc);
  const saveOptions = {
    removeUnreferencedObjects: !preserveUnreferenced || linearize || (!qdf && wasLinearized),
    qdf: qdf && !linearize, normalizeContent: shouldNormalizeContent, decodeLevel,
    linearize: linearize || (!qdf && wasLinearized),
    compressionLevel, objectStreams: objectStreamsMode
  };
  let outBytes = yield* (deterministicId ? saveDeterministicDocumentSteps(workingDoc, saveOptions) : workingDoc.saveSteps(saveOptions));

  if (outputEncryption) {
    const parsedOut = (yield* parseCosDocumentSteps(outBytes, { memoryBudget }));
    outBytes = (yield* encryptCosDocumentSteps(parsedOut, outputEncryption));
  } else if (decrypt && workingDoc.cos.encryption) {
    // Strip encryption state and reserialize clean objects
    workingDoc.cos.encryptRef = undefined;
    workingDoc.cos.encryption = undefined;
    outBytes = (yield* serializeCosDocumentSteps({
      memory,
      objects: [...workingDoc.cos.objects.values()],
      trailer: workingDoc.cos.trailer,
      rootRef: workingDoc.cos.rootRef,
      infoRef: workingDoc.cos.infoRef,
      ...(deterministicId ? { idArray: workingDoc.cos.idArray } : {}),
      version: outputVersion, qdf: qdf && !linearize, normalizeContent: shouldNormalizeContent, decodeLevel,
      linearize: linearize || (!qdf && wasLinearized)
    }));
  }

  let stderr = options.progress ? `qpdf: ${finalTarget}: write progress: 100%\n` : "";
  if (replaceInput && warnings.size) {
    const original = files.get(finalTarget);
    if (original) {
      const backup = finalTarget + ".~qpdf-orig";
      files.set(backup, original);
      stderr += `qpdf: there are warnings; original file kept in ${backup}\n`;
    }
  }
  files.set(finalTarget, outBytes);
  return { exitCode: warnings.size && !warningExit0 ? 3 : 0, stdout: "", stderr };
}

export async function qpdf(context: CommandContext, options: QpdfCommandOptions = {}): Promise<{ exitCode: number }> {
  const limits = resolveLimits(options);
  const memoryBudget = limits.maxMemoryBytes === undefined || limits.maxMemoryBytes === Infinity
    ? context.memoryBudget ? new PdfMemoryBudget(undefined, context.memoryBudget) : undefined
    : new PdfMemoryBudget(limits.maxMemoryBytes, context.memoryBudget);
  let outputBytes = 0;
  const chargeOutput = (bytes: number) => {
    outputBytes += bytes;
    if (outputBytes > limits.maxOutputBytes) throw new RangeError("Output byte limit exceeded");
  };
  const invocation = createOutputOperation(context, { write: async () => {} });
  try {
    const carrier = getCommandArguments(context);
    let argv = [...carrier.args];
    let argumentBytes = argv.reduce((total, arg) => total + new TextEncoder().encode(arg).byteLength + 1, 0);
    if (argumentBytes > limits.maxArgumentBytes) throw new RangeError("Argument byte limit exceeded");

    let accountedBytes = 0;
    const chargeBytes = (delta: number) => {
      if (delta > 0) {
        accountedBytes += delta;
        context.inputBudget?.check(accountedBytes);
        if (accountedBytes > limits.maxInputBytes) throw new RangeError("Input byte limit exceeded");
      }
    };

    // Argument-file lines are decoded incrementally; expanded arguments remain
    // subject to the parser's argument budget, including an unfinished line.
    const expanded: string[] = [], encoder = new TextEncoder();
    for (const token of argv) {
      if (!token.startsWith("@")) { expanded.push(token); continue; }
      const path = token.slice(1);
      let source: PdfFileSource | undefined;
      try { if (path !== "-") source = await PdfFileSource.open(context.fs, resolvePath(context.cwd, path), { ...(memoryBudget ? { memoryBudget } : {}), signal: invocation.signal, chunkBytes: 16384 }); }
      catch {
        invocation.signal.throwIfAborted();
        await writeBytes(context.stderr, encoder.encode(`qpdf: cannot open ${path}\n`), invocation.signal);
        return { exitCode: 2 };
      }
      let failed = false, reading = false;
      try {
        if (source) chargeBytes(source.size);
        argumentBytes -= encoder.encode(token).length + 1;
        const decoder = new TextDecoder(); let pending = "", pendingBytes = 0;
        function accept(line: string, size: number, complete: boolean) {
          if (line.endsWith("\r")) { line = line.slice(0, -1); size--; }
          if (!line) return;
          size++;
          if (size > limits.maxArgumentBytes - argumentBytes) throw new RangeError("Argument byte limit exceeded");
          if (complete) { argumentBytes += size; expanded.push(line); }
        }
        reading = true;
        for await (const bytes of source ? source.stream(0, source.size, invocation.signal) : readBytes(context.stdin, invocation.signal)) {
          reading = false;
          if (!source) chargeBytes(bytes.length);
          const lines = decoder.decode(bytes, { stream: true }).split("\n");
          pending += lines[0]!; pendingBytes += encoder.encode(lines[0]!).length;
          if (lines.length > 1) {
            accept(pending, pendingBytes, true);
            for (let index = 1; index < lines.length - 1; index++) accept(lines[index]!, encoder.encode(lines[index]!).length, true);
            pending = lines[lines.length - 1]!; pendingBytes = encoder.encode(pending).length;
          }
          accept(pending, pendingBytes, false);
          reading = true;
        }
        reading = false;
        const tail = decoder.decode();
        accept(pending + tail, pendingBytes + encoder.encode(tail).length, true);
      } catch (error) {
      if (error instanceof PdfError && error.code === "E_LIMIT") throw error;
        failed = true; invocation.signal.throwIfAborted();
        if (!reading || error instanceof PdfError && error.code === "E_LIMIT") throw error;
        await writeBytes(context.stderr, encoder.encode(`qpdf: cannot open ${path}\n`), invocation.signal);
        return { exitCode: 2 };
      }
      finally { await source?.close().catch(error => { if (!failed) throw error; }); }
    }
    // Do not recursively expand argument-file contents.
    argv = expanded;

    const argumentsParser = parseQpdfArguments(argv, limits, false);
    let argument = argumentsParser.next();
    while (!argument.done) {
      let source: PdfFileSource | undefined;
      const request = argument.value;
      const path = typeof request === "string" ? request : request.read;
      try {
        source = await PdfFileSource.open(context.fs, resolvePath(context.cwd, path), {
          ...(memoryBudget ? { memoryBudget } : {}), signal: invocation.signal, chunkBytes: 16384
        });
      } catch (error) {
        invocation.signal.throwIfAborted();
        if (error instanceof PdfError && error.code === "E_LIMIT") throw error;
      }
      let text: string | undefined;
      try {
        if (source && typeof request !== "string") {
          chargeBytes(source.size);
          if (source.size > limits.maxArgumentBytes - argumentBytes) throw new RangeError("Argument byte limit exceeded");
          argumentBytes += source.size;
          const decoder = new TextDecoder(); text = "";
          for await (const bytes of source.stream(0, source.size, invocation.signal)) text += decoder.decode(bytes, { stream: true });
          text += decoder.decode();
        }
      } finally { await source?.close(); }
      argument = argumentsParser.next(typeof request === "string" ? source !== undefined : text);
    }
    const parsed = argument.value;
    if (parsed.options) {
      if (parsed.options.passwordFile !== undefined) {
        const path = parsed.options.passwordFile;
        let source: PdfFileSource | undefined;
        try { if (path !== "-") source = await PdfFileSource.open(context.fs, resolvePath(context.cwd, path), { ...(memoryBudget ? { memoryBudget } : {}), signal: invocation.signal, chunkBytes: 16384 }); }
        catch {
          invocation.signal.throwIfAborted();
          await writeBytes(context.stderr, encoder.encode(`qpdf: cannot open ${path}\n`), invocation.signal);
          return { exitCode: 2 };
        }
        try {
          if (source) chargeBytes(source.size);
          const decoder = new TextDecoder(); let password = "";
          const stream = source ? source.stream(0, source.size, invocation.signal) : readBytes(context.stdin, invocation.signal);
          for await (const bytes of stream) {
            if (!source) chargeBytes(bytes.byteLength);
            const newline = bytes.indexOf(10);
            password += decoder.decode(newline < 0 ? bytes : bytes.subarray(0, newline), { stream: true });
            if (newline >= 0) break;
          }
          password += decoder.decode();
          parsed.options.password = password.endsWith("\r") ? password.slice(0, -1) : password;
        } finally { await source?.close(); }
      }
      if (parsed.stderr) await writeBytes(context.stderr, encoder.encode(parsed.stderr), invocation.signal);
      const encryptionKey = parsed.options.passwordIsHexKey ? decodeHexKey(parsed.options.password ?? "") : undefined;
      const password = parsed.options.passwordMode === "hex-bytes" && !parsed.options.passwordIsHexKey && parsed.options.password !== undefined ? decodeHexKey(parsed.options.password) : parsed.options.password;
      return await executeRetainedQpdf({ ...context, stdout: invocation.child(context.stdout).output }, { ...parsed.options, encryptionKey, password }, limits, invocation.signal, accountedBytes, memoryBudget);
    }
    const result = parsed.result;
    if (result.stderr) await writeBytes(context.stderr, encoder.encode(result.stderr), invocation.signal);
    if (result.stdout) {
      const bytes = encoder.encode(result.stdout);
      chargeOutput(bytes.byteLength);
      await writeBytes(invocation.child(context.stdout).output, bytes, invocation.signal);
    }
    return { exitCode: result.exitCode };
  } catch (error) {
      if (error instanceof PdfError && error.code === "E_LIMIT") throw error;
    if (!(error instanceof QpdfPageRangeError) && !(error instanceof PdfError && (error.code === "E_CAPABILITY" || error.code === "E_PARSE"))) throw error;
    await writeBytes(context.stderr, new TextEncoder().encode(`qpdf: ${error.message}\n`), invocation.signal);
    return { exitCode: 2 };
  } finally {
    try { await invocation.close(); } finally { memoryBudget?.close(); }
  }
}

export function createQpdfCommand(options: QpdfCommandOptions = {}): CommandDefinition {
  return Object.freeze({
    name: "qpdf",
    runtimeIdentity: commandRuntimeIdentity,
    description: "Structural PDF inspection, encryption, page selection, and transformation via @poe-code/pdf-ast",
    execute(context: CommandContext) {
      return qpdf(context, options);
    }
  });
}

export const qpdfCommand: CommandDefinition = createQpdfCommand();

export function qpdfCommands(options: QpdfCommandsOptions = {}): VirtualShellPlugin {
  const commands = createQpdfCommands(options);
  const replace = options.replace ?? false;
  return {
    name: "qpdf",
    setup(host) {
      for (const command of commands) host.commands.register(command, { replace });
    }
  };
}

export type QpdfCommandsOptions = QpdfCommandOptions;

export function createQpdfCommands(options: QpdfCommandsOptions = {}): readonly CommandDefinition[] {
  return Object.freeze([createQpdfCommand(options)]);
}
