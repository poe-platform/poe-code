import { encodeSymbolText } from "./symbol-encoding.js";
import { publishFileOutput as publishPdfOutput } from "safe-bash-contracts/filesystem-output";
import { mkdirFusePath, statFusePath } from "@poe-code/safe-fs/runtime-core";
import { formatDestination, sortedDestinations } from "./destinations.js";
import { sortMetadataIndices } from "./metadata-order.js";
import { FsError } from "safe-bash-contracts/errors";
import { resolvePath } from "safe-bash-contracts/path";
import { yieldTurn, drainCooperativeSteps as drainSteps } from "safe-bash-contracts/yield";
import { InputByteBudget } from "safe-bash-contracts/io";
import { writeFileOutput } from "safe-bash-contracts/filesystem-output-budget";
import {
  commandRuntimeIdentity,
  getCommandArguments,
  type CommandContext,
  type CommandDefinition
} from "safe-bash-contracts/command";
import { createBytePipe, readBytes, writeBytes } from "safe-bash-contracts/io";
import { createOutputOperation } from "safe-bash-contracts/output";
import { resolvePdfUri, PdfMemoryBudget, PdfMemoryArena } from "@poe-code/pdf-ast";
import type { VirtualShellPlugin } from "safe-bash-contracts/plugin";
import { readPdfHeader, PdfFileSource, PdfRetainedDocument, PdfStagedOutputs, type PdfOutputEntry, type PdfIndexStorage, type PdfRetainedDestination, type PdfRetainedFont, type PdfRetainedAttachment, PdfDocument, dictGet, decodePdfString, decodeFontCharacters, resolvePageFonts, type ResolvedPageFont, parseContentStream, type PdfPage, type PdfCosNode, type PdfCosDict, type PdfCosStream, type ParsedCosDocument, type PdfXRefEntry, type PdfIndirectObject } from "@poe-code/pdf-ast";

export interface PdfinfoLimits {
  readonly maxInputBytes: number;
}

export interface PdfinfoCommandOptions {
  readonly limits?: Partial<PdfinfoLimits>;
  readonly replace?: boolean;
}

export interface PdfinfoInspectionOptions {
  readonly timeZone?: string;
  readonly fileSize?: number;
  readonly isStdin?: boolean;
}

export interface PdfinfoCliResult {
  /** Exact output bytes for -url; stdout is its UTF-8 display text. */
  readonly stdoutBytes?: Uint8Array;
  readonly exitCode: number;
  readonly stdout: string;
  readonly stderr: string;
}

const SUPPORTED_ENCODINGS = new Set([
  "ASCII7",
  "Latin1",
  "UTF-8",
  "UCS-2",
  "Symbol",
  "ZapfDingbats"
]);

const STANDARD_INFO_KEYS = new Set([
  "Title",
  "Subject",
  "Keywords",
  "Author",
  "Creator",
  "Producer",
  "CreationDate",
  "ModDate",
  "Trapped"
]);

interface ParsedArgs {
  firstPage: number;
  lastPage: number;
  lastPageExplicit: boolean;
  box: boolean;
  meta: boolean;
  custom: boolean;
  js: boolean;
  struct: boolean;
  structText: boolean;
  isodates: boolean;
  rawdates: boolean;
  dests: boolean;
  url: boolean;
  encoding: string;
  listenc: boolean;
  upw?: string;
  opw?: string;
  version: boolean;
  help: boolean;
  inputFile?: string;
  error?: string;
  errorExitCode?: number;
}

function effectivePdfVersion(header: string, catalog: PdfCosNode | undefined): string {
  if (catalog?.kind !== "name") return header;
  const version = catalog.decoded;
  if (version.length !== 3 || version[1] !== "." ||
      version[0]! < "0" || version[0]! > "9" ||
      version[2]! < "0" || version[2]! > "9") return header;
  return version > header ? version : header;
}

function parseArgs(argv: readonly string[]): ParsedArgs {
  const res: ParsedArgs = {
    firstPage: 1,
    lastPage: 0,
    lastPageExplicit: false,
    box: false,
    meta: false,
    custom: false,
    js: false,
    struct: false,
    structText: false,
    isodates: false,
    rawdates: false,
    dests: false,
    url: false,
    encoding: "UTF-8",
    listenc: false,
    version: false,
    help: false
  };

  const positional: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg === "--") {
      positional.push(...argv.slice(i + 1));
      break;
    }
    if (arg === "-f") {
      const next = argv[++i];
      const val = Number.parseInt(next ?? "", 10);
      if (!Number.isFinite(val) || !/^[+-]?[0-9]+(?![\s\S])/.test(next ?? "")) {
        res.error = "Invalid -f page number\n";
        res.errorExitCode = 99;
        return res;
      }
      res.firstPage = val;
    } else if (arg === "-l") {
      const next = argv[++i];
      const val = Number.parseInt(next ?? "", 10);
      if (!Number.isFinite(val) || !/^[+-]?[0-9]+(?![\s\S])/.test(next ?? "")) {
        res.error = "Invalid -l page number\n";
        res.errorExitCode = 99;
        return res;
      }
      res.lastPage = val;
      res.lastPageExplicit = true;
    } else if (arg === "-box") {
      res.box = true;
    } else if (arg === "-meta") {
      res.meta = true;
    } else if (arg === "-custom") {
      res.custom = true;
    } else if (arg === "-js") {
      res.js = true;
    } else if (arg === "-struct") {
      res.struct = true;
    } else if (arg === "-struct-text") {
      res.struct = true;
      res.structText = true;
    } else if (arg === "-isodates") {
      res.isodates = true;
    } else if (arg === "-rawdates") {
      res.rawdates = true;
    } else if (arg === "-dests") {
      res.dests = true;
    } else if (arg === "-url") {
      res.url = true;
    } else if (arg === "-enc") {
      const next = argv[++i];
      if (!next || !SUPPORTED_ENCODINGS.has(next)) {
        res.error = `Command Line Error: Unknown encoding '${next ?? ""}'\n`;
        res.errorExitCode = 99;
        return res;
      }
      res.encoding = next;
    } else if (arg === "-listenc") {
      res.listenc = true;
    } else if (arg === "-upw") {
      res.upw = argv[++i] ?? "";
    } else if (arg === "-opw") {
      res.opw = argv[++i] ?? "";
    } else if (arg === "-v" || arg === "--version") {
      res.version = true;
    } else if (arg === "-h" || arg === "-help" || arg === "--help" || arg === "-?") {
      res.help = true;
    } else if (arg.startsWith("-") && arg !== "-") {
      res.error = `Command Line Error: Unknown option '${arg}'\n`;
      res.errorExitCode = 99;
      return res;
    } else {
      positional.push(arg);
    }
  }

  if (positional.length > 1) {
    res.error = "Usage: pdfinfo [options] [PDF-file]\n";
    res.errorExitCode = 99;
    return res;
  }
  res.inputFile = positional[0] ?? "-";
  return res;
}

function sanitizeControls(value: string, preserveLf = false): string {
  let out = "";
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (preserveLf && code === 0x0a) {
      out += "\n";
      continue;
    }
    if (
      code === 0x07 ||
      code === 0x08 ||
      code === 0x0a ||
      code === 0x0b ||
      code === 0x0c ||
      code === 0x0d ||
      code === 0x0e ||
      code === 0x0f ||
      code === 0x1b ||
      code === 0x7f
    ) {
      out += "?";
    } else {
      out += value[i]!;
    }
  }
  return out;
}

function formatField(label: string, value: string, encoding = "UTF-8"): string {
  const prefix = `${label}:`;
  const pad = Math.max(1, 17 - [...prefix].length);
  return `${prefix}${" ".repeat(pad)}${applyPopplerOutputEncoding(sanitizeControls(value), encoding)}\n`;
}

function formatPdfXSubtype(version: string | undefined): string {
  if (version === undefined) return "";
  const match = /PDF\/(?:A|X|VT|E|UA)-([0-9])(?:[a-zA-Z]{1,2})?:?([0-9]{4})?/.exec(version);
  const variant = match?.[1];
  const year = match?.[2];
  const part = variant === "1" ? year === "2003" ? 4 : 1
    : variant === "2" ? 5 : variant === "3" ? year === "2003" ? 6 : 3
    : variant === "4" ? 7 : variant === "5" ? 8 : 9;
  const standards: Record<number, readonly [string, string]> = {
    1: ["PDF/X-1:2001", "Complete exchange using CMYK data (PDF/X-1 and PDF/X-1a)"],
    3: ["PDF/X-3:2002", "Complete exchange suitable for colour-managed workflows (PDF/X-3)"],
    4: ["PDF/X-1:2003", "Complete exchange of CMYK and spot colour printing data using PDF 1.4 (PDF/X-1a)"],
    5: ["PDF/X-2", "Partial exchange of printing data using PDF 1.4 (PDF/X-2) [Withdrawn]"],
    6: ["PDF/X-3:2003", "Complete exchange of printing data suitable for colour-managed workflows using PDF 1.4 (PDF/X-3)"],
    7: ["PDF/X-4", "Complete exchange of printing data (PDF/X-4) and partial exchange of printing data with external profile reference (PDF/X-4p) using PDF 1.6"],
    8: ["PDF/X-5", "Partial exchange of printing data using PDF 1.6 (PDF/X-5)"],
  };
  const [abbreviation, subtitle] = standards[part] ?? ["PDF/X", ""];
  const conformance = /PDF\/(?:A|X|VT|E|UA)-[0-9]([a-zA-Z]{1,3})/.exec(version)?.[1]?.toLowerCase();
  const levels: Record<string, string> = {
    a: "Level A, Accessible", b: "Level B, Basic", g: "Level G, External graphical content",
    n: "Level N, External ICC profile", p: "Level P, Embedded ICC profile",
    pg: "Level PG, Embedded ICC profile and external graphical content", u: "Level U, Unicode support",
  };
  const level = conformance === undefined ? undefined : levels[conformance];
  // Poppler uses part 9 for an empty or unrecognized PDF/X version.
  return `PDF subtype:    ${sanitizeControls(version)}\n`
    + "    Title:         ISO 15930 - Electronic document file format for prepress digital data exchange (PDF/X)\n"
    + `    Abbreviation:  ${abbreviation}\n`
    + `    Subtitle:      Part ${part}${subtitle ? `: ${subtitle}` : ""}\n`
    + `    Standard:      ISO 15930-${part}\n`
    + (level ? `    Conformance:   ${level}\n` : "");
}

function isAsciiDigitChar(ch: string | undefined): boolean {
  if (!ch) return false;
  const c = ch.charCodeAt(0);
  return c >= 0x30 && c <= 0x39;
}

function takeDigitPair(str: string, pos: number): [string | undefined, number] {
  if (pos + 2 <= str.length && isAsciiDigitChar(str[pos]) && isAsciiDigitChar(str[pos + 1])) {
    return [str.slice(pos, pos + 2), pos + 2];
  }
  return [undefined, pos];
}

function formatPdfDate(raw: string, mode: "normal" | "iso" | "raw", timeZone = "UTC"): string {
  if (mode === "raw") return sanitizeControls(raw);
  const trimmed = raw.startsWith("D:") ? raw.slice(2) : raw;
  if (
    trimmed.length < 4 ||
    !isAsciiDigitChar(trimmed[0]) ||
    !isAsciiDigitChar(trimmed[1]) ||
    !isAsciiDigitChar(trimmed[2]) ||
    !isAsciiDigitChar(trimmed[3])
  ) {
    return sanitizeControls(raw);
  }

  const year = trimmed.slice(0, 4);
  let pos = 4;
  let month = "01";
  let day = "01";
  let hour = "00";
  let minute = "00";
  let second = "00";
  let tzSign: string | undefined;
  let tzHour = "00";
  let tzMin = "00";

  const [mPair, p1] = takeDigitPair(trimmed, pos);
  if (mPair) {
    month = mPair;
    pos = p1;
    const [dPair, p2] = takeDigitPair(trimmed, pos);
    if (dPair) {
      day = dPair;
      pos = p2;
      const [hPair, p3] = takeDigitPair(trimmed, pos);
      if (hPair) {
        hour = hPair;
        pos = p3;
        const [minPair, p4] = takeDigitPair(trimmed, pos);
        if (minPair) {
          minute = minPair;
          pos = p4;
          const [sPair, p5] = takeDigitPair(trimmed, pos);
          if (sPair) {
            second = sPair;
            pos = p5;
          }
        }
      }
    }
  }

  const signChar = trimmed[pos];
  if (signChar === "Z" || signChar === "z" || signChar === "+" || signChar === "-") {
    tzSign = signChar;
    pos++;
    const [tzhPair, pt1] = takeDigitPair(trimmed, pos);
    if (tzhPair) {
      tzHour = tzhPair;
      pos = pt1;
      if (trimmed[pos] === "'") pos++;
      const [tzmPair, pt2] = takeDigitPair(trimmed, pos);
      if (tzmPair) {
        tzMin = tzmPair;
        pos = pt2;
      }
    }
  }

  if (mode === "iso") {
    let suffix = "";
    if (!tzSign || tzSign === "Z" || tzSign === "z" || (tzHour === "00" && tzMin === "00")) {
      suffix = "Z";
    } else if (tzMin === "00") {
      suffix = `${tzSign}${tzHour}`;
    } else {
      suffix = `${tzSign}${tzHour}:${tzMin}`;
    }
    return `${year}-${month}-${day}T${hour}:${minute}:${second}${suffix}`;
  }

  const utcMs = Date.UTC(
    Number.parseInt(year, 10),
    Number.parseInt(month, 10) - 1,
    Number.parseInt(day, 10),
    Number.parseInt(hour, 10),
    Number.parseInt(minute, 10),
    Number.parseInt(second, 10)
  );
  if (Number.isNaN(utcMs)) return sanitizeControls(raw);
  let offsetSec = 0;
  if (tzSign === "+" || tzSign === "-") {
    offsetSec = (Number.parseInt(tzHour, 10) * 3600 + Number.parseInt(tzMin, 10) * 60) * (tzSign === "+" ? 1 : -1);
  }
  const dateObj = new Date(utcMs - offsetSec * 1000);
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: timeZone || "UTC", weekday: "short", month: "short", day: "numeric",
    hour: "2-digit", minute: "2-digit", second: "2-digit", year: "numeric",
    hourCycle: "h23", timeZoneName: "short",
  }).formatToParts(dateObj);
  const part = (type: Intl.DateTimeFormatPartTypes) => parts.find(part => part.type === type)!.value;
  return `${part("weekday")} ${part("month")} ${part("day").padStart(2, " ")} ${part("hour")}:${part("minute")}:${part("second")} ${part("year")} ${part("timeZoneName")}`;
}

function paperSizeLabel(width: number, height: number): string {
  const w = Math.min(width, height);
  const h = Math.max(width, height);
  if (Math.abs(w - 612) < 1 && Math.abs(h - 792) < 1) return " (letter)";

  let isoHeight = Math.sqrt(Math.SQRT2) * 7200 / 2.54;
  let isoWidth = isoHeight / Math.SQRT2;
  for (let i = 0; i <= 6; i++) {
    const tolerance = isoHeight * 0.003;
    if (Math.abs(w - isoWidth) < tolerance && Math.abs(h - isoHeight) < tolerance) return ` (A${i})`;
    isoHeight = isoWidth;
    isoWidth /= Math.SQRT2;
  }
  return "";
}

function formatNumTrimmed(n: number): string {
  return String(Number(n.toPrecision(6)));
}

function formatBox8(box: [number, number, number, number]): string {
  return box.map((v) => v.toFixed(2).padStart(8, " ")).join(" ");
}

function normalizePageBox([x0, y0, x1, y1]: readonly [number, number, number, number]): [number, number, number, number] {
  return [Math.min(x0, x1), Math.min(y0, y1), Math.max(x0, x1), Math.max(y0, y1)];
}

function clipPageBox(box: readonly [number, number, number, number], media: readonly [number, number, number, number]): [number, number, number, number] {
  const [x0, y0, x1, y1] = normalizePageBox(box);
  return [
    Math.max(media[0], Math.min(x0, media[2])),
    Math.max(media[1], Math.min(y0, media[3])),
    Math.max(media[0], Math.min(x1, media[2])),
    Math.max(media[1], Math.min(y1, media[3])),
  ];
}

function resolvePageBox(
  cos: ParsedCosDocument,
  page: PdfPage,
  key: "MediaBox" | "CropBox" | "BleedBox" | "TrimBox" | "ArtBox",
  fallback: [number, number, number, number]
): [number, number, number, number] {
  let cur: PdfCosDict | undefined = page.pageDict;
  const visited = new Set<PdfCosDict>();
  while (cur && !visited.has(cur)) {
    visited.add(cur);
    const arr = cos.resolveArray(dictGet(cur, key));
    if (arr && arr.items.length >= 4) {
      const n0 = cos.resolve(arr.items[0]);
      const n1 = cos.resolve(arr.items[1]);
      const n2 = cos.resolve(arr.items[2]);
      const n3 = cos.resolve(arr.items[3]);
      if (
        n0?.kind === "number" &&
        n1?.kind === "number" &&
        n2?.kind === "number" &&
        n3?.kind === "number"
      ) {
        return [n0.value, n1.value, n2.value, n3.value];
      }
    }
    cur = cos.resolveDict(dictGet(cur, "Parent"));
  }
  return fallback;
}

function collectJavaScriptActions(cos: ParsedCosDocument, firstPage = 1, lastPage = Infinity): Array<{ name: string; js: string }> {
  const actions: Array<{ name: string; js: string }> = [];
  const root = cos.resolveDict(cos.rootRef);
  if (!root) return actions;

  const visitedActions = new Set<PdfCosDict>();
  const extractJsFromAction = (actionNode: PdfCosNode | undefined, label: string, depth = 0) => {
    if (!actionNode || depth > 8) return;
    const resolved = cos.resolve(actionNode);
    if (resolved?.kind === "array") {
      for (const item of resolved.items) {
        extractJsFromAction(item, label, depth + 1);
      }
      return;
    }
    const d = cos.resolveDict(actionNode);
    if (!d || visitedActions.has(d)) return;
    visitedActions.add(d);
    const s = cos.resolve(dictGet(d, "S"));
    if (s?.kind === "name" && s.decoded === "JavaScript") {
      const jsVal = cos.resolve(dictGet(d, "JS"));
      if (jsVal?.kind === "string") {
        actions.push({ name: label, js: decodePdfString(jsVal) });
      } else if (jsVal?.kind === "stream") {
        actions.push({
          name: label,
          js: decodePdfString({ kind: "string", bytes: cos.decodeStream(jsVal) })
        });
      }
    }
    const nextNode = dictGet(d, "Next");
    if (nextNode) {
      extractJsFromAction(nextNode, label, depth + 1);
    }
    visitedActions.delete(d);
  };

  const extractAaDict = (aaNode: PdfCosNode | undefined, labels: Record<string, string>, prefix = "") => {
    const aaDict = cos.resolveDict(aaNode);
    if (!aaDict) return;
    for (const [key, label] of Object.entries(labels)) {
      extractJsFromAction(dictGet(aaDict, key), `${prefix}${label}`);
    }
  };

  // 1. /Names -> /JavaScript Name Tree
  const namesDict = cos.resolveDict(dictGet(root, "Names"));
  const jsTree = namesDict ? dictGet(namesDict, "JavaScript") : undefined;
  const visitedTree = new Set<PdfCosDict>();
  const walkJsNameTree = (node: PdfCosNode | undefined) => {
    const dict = cos.resolveDict(node);
    if (!dict || visitedTree.has(dict)) return;
    visitedTree.add(dict);
    const namesArr = cos.resolveArray(dictGet(dict, "Names"));
    if (namesArr) {
      for (let i = 0; i + 1 < namesArr.items.length; i += 2) {
        const kNode = cos.resolve(namesArr.items[i]);
        const kStr =
          kNode?.kind === "string"
            ? decodePdfString(kNode)
            : kNode?.kind === "name"
              ? kNode.decoded
              : `Script${i / 2}`;
        extractJsFromAction(namesArr.items[i + 1], `Name Dictionary "${kStr}"`);
      }
    }
    const kidsArr = cos.resolveArray(dictGet(dict, "Kids"));
    if (kidsArr) {
      for (const kid of kidsArr.items) walkJsNameTree(kid);
    }
  };
  walkJsNameTree(jsTree);

  extractJsFromAction(dictGet(root, "OpenAction"), "Open Document Action");
  extractAaDict(dictGet(root, "AA"), {
    WC: "Before Close Document", WS: "Before Save Document", DS: "After Save Document",
    WP: "Before Print Document", DP: "After Print Document",
  });

  const visitedFields = new Set<PdfCosDict>();
  const inspectField = (node: PdfCosNode | undefined) => {
    const dict = cos.resolveDict(node);
    if (!dict || visitedFields.has(dict)) return;
    visitedFields.add(dict);
    extractJsFromAction(dictGet(dict, "A"), "Field Activated");
    extractAaDict(dictGet(dict, "AA"), {
      K: "Field Modified", F: "Format Field", V: "Validate Field", C: "Calculate Field",
    });
    const kids = cos.resolveArray(dictGet(dict, "Kids"));
    if (kids) for (const kid of kids.items) inspectField(kid);
  };
  const acroForm = cos.resolveDict(dictGet(root, "AcroForm"));
  const fields = acroForm ? cos.resolveArray(dictGet(acroForm, "Fields")) : undefined;
  if (fields) for (const field of fields.items) inspectField(field);

  const pagesNode = dictGet(root, "Pages");
  const visitedPages = new Set<PdfCosDict>();
  let pageNumber = 0;
  const walkPages = (node: PdfCosNode | undefined) => {
    if (pageNumber >= lastPage) return;
    const d = cos.resolveDict(node);
    if (!d || visitedPages.has(d)) return;
    visitedPages.add(d);
    const typeNode = cos.resolve(dictGet(d, "Type"));
    const kids = cos.resolveArray(dictGet(d, "Kids"));
    if (kids && (typeNode?.kind !== "name" || typeNode.decoded !== "Page")) {
      for (const k of kids.items) walkPages(k);
    } else {
      if (++pageNumber < firstPage) return;
      extractAaDict(dictGet(d, "AA"), { O: "Page Open", C: "Page Close" });
      const annotsArr = cos.resolveArray(dictGet(d, "Annots"));
      if (annotsArr) {
        for (const node of annotsArr.items) {
          const annot = cos.resolveDict(node);
          if (!annot) continue;
          const subtype = cos.resolve(dictGet(annot, "Subtype"));
          if (subtype?.kind !== "name" || !["Link", "Screen", "Widget"].includes(subtype.decoded)) continue;
          const prefix = `${subtype.decoded} Annotation `;
          extractJsFromAction(dictGet(annot, "A"), `${prefix}Activated`);
          if (subtype.decoded !== "Link") extractAaDict(dictGet(annot, "AA"), {
            E: "Cursor Enter", X: "Cursor Leave", D: "Mouse Pressed", U: "Mouse Released",
            Fo: "Focus In", Bl: "Focus Out", PO: "Page Open", PC: "Page Close",
            PV: "Page Visible", PI: "Page Invisible",
          }, prefix);
        }
      }
    }
  };
  walkPages(pagesNode);

  return actions;
}

function extractMcidText(cos: ParsedCosDocument, pageDict: PdfCosDict, targetMcid: number, stream?: PdfCosNode): string | undefined {
  if (!Number.isInteger(targetMcid) || targetMcid < 0) return undefined;
  const contentsNode = cos.resolve(stream ?? dictGet(pageDict, "Contents"));
  const streamChunks: Uint8Array[] = [];
  if (contentsNode?.kind === "stream") {
    streamChunks.push(cos.decodeStream(contentsNode));
  } else if (!stream && contentsNode?.kind === "array") {
    for (const item of contentsNode.items) {
      const s = cos.resolve(item);
      if (s?.kind === "stream") streamChunks.push(cos.decodeStream(s));
    }
  }
  if (streamChunks.length === 0) return undefined;
  const totalLen = streamChunks.reduce((acc, c) => acc + c.byteLength, 0);
  const merged = new Uint8Array(totalLen);
  let off = 0;
  for (const c of streamChunks) {
    merged.set(c, off);
    off += c.byteLength;
  }
  const streamResources = stream && contentsNode?.kind === "stream" ? dictGet(contentsNode.dict, "Resources") : undefined;
  let resDict = cos.resolveDict(streamResources);
  const ancestors = new Set<PdfCosDict>();
  if (!streamResources) for (let ancestor: PdfCosDict | undefined = pageDict; ancestor && !ancestors.has(ancestor); ancestor = cos.resolveDict(dictGet(ancestor, "Parent"))) {
    ancestors.add(ancestor);
    const node = dictGet(ancestor, "Resources");
    if (node) { resDict = cos.resolveDict(node); break; }
  }
  const propsDict = resDict ? cos.resolveDict(dictGet(resDict, "Properties")) : undefined;
  const ast = parseContentStream(merged);
  const parts: string[] = [];
  let found = false;
  let fontName = "", resolvedName: string | undefined, font: ResolvedPageFont | undefined;
  const decode = (token: import("@poe-code/pdf-ast").PdfCosString): string => {
    if (resolvedName !== fontName) {
      font = resolvePageFonts(cos, resDict, fontName).get(fontName);
      resolvedName = fontName;
    }
    if (!font) return decodePdfString(token);
    let text = "";
    for (const character of decodeFontCharacters(token.bytes, font)) {
      if ("kind" in character) throw new Error("Buffered font requires retained storage");
      text += character.unicode;
    }
    return text;
  };

  const extractTextCommands = (cmds: readonly import("@poe-code/pdf-ast").PdfTextCommand[]): string => {
    let s = "";
    for (const cmd of cmds) {
      if (cmd.kind === "font") {
        fontName = cmd.fontName;
      } else if (cmd.kind === "show-text") {
        s += decode(cmd.token);
      } else if (cmd.kind === "show-text-array") {
        for (const it of cmd.items) {
          if (it.kind === "string") s += decode(it);
          else if (it.kind === "number" && it.value < -120) s += " ";
        }
      }
    }
    return s;
  };

  const walkNodes = (
    nodes: readonly import("@poe-code/pdf-ast").PdfContentNode[],
    inMatchingMcid: boolean
  ) => {
    for (const n of nodes) {
      if (n.kind === "graphics-group") {
        const savedFont = fontName;
        walkNodes(n.ops, inMatchingMcid);
        fontName = savedFont;
      } else if (n.kind === "marked-content") {
        let matches = inMatchingMcid;
        const pDict =
          typeof n.properties === "string"
            ? propsDict
              ? cos.resolveDict(dictGet(propsDict, n.properties))
              : undefined
            : n.properties;
        if (pDict) {
          const mcidNode = cos.resolve(dictGet(pDict, "MCID"));
          if (mcidNode?.kind === "number") {
            matches = mcidNode.value === targetMcid;
            if (matches) found = true;
          }
        }
        walkNodes(n.children, matches);
      } else if (n.kind === "text-object") {
        if (inMatchingMcid) {
          const t = extractTextCommands(n.commands);
          if (t.length > 0) parts.push(t);
        } else {
          for (const command of n.commands) if (command.kind === "font") fontName = command.fontName;
        }
      }
    }
  };
  walkNodes(ast, false);
  return found ? parts.join(" ") : undefined;
}

const blockStructureRoles = new Set(["P", "H", "H1", "H2", "H3", "H4", "H5", "H6", "L", "LI", "Lbl", "LBody", "Table"]);
const inlineStructureRoles = new Set(["Span", "Quote", "Note", "Reference", "BibEntry", "Code", "Link", "Annot", "Ruby", "Warichu"]);

function formatStructureRole(role: string, mappedRole?: string, details = ""): string {
  const resolvedRole = mappedRole ?? role;
  const category = blockStructureRoles.has(resolvedRole) ? " (block)" : inlineStructureRoles.has(resolvedRole) ? " (inline)" : "";
  return `${resolvedRole}${details}${category}`;
}

function formatStructureAttribute(value: PdfCosNode): string {
  switch (value.kind) {
    case "name": return `/${value.decoded}`;
    case "string": return `(${decodePdfString(value)})`;
    case "number": return String(Number(value.value.toPrecision(6)));
    case "boolean": return String(value.value);
    case "null": return "null";
    case "array": return `[${value.items.map(formatStructureAttribute).join(" ")}]`;
    case "dict": return `<<${value.entries.map(entry => ` /${entry.key.decoded} ${formatStructureAttribute(entry.value)}`).join("")} >>`;
    case "ref": return `${value.objectNumber} ${value.generationNumber} R`;
    case "stream": return "<stream>";
  }
}

// Yield lookups so buffered and retained readers use the same output rules.
function* formatStructureElement(dictionary: PdfCosDict, role: string, mappedRole: string | undefined, pad: string): Generator<PdfCosNode | undefined, string, PdfCosNode | undefined> {
  const id = yield dictGet(dictionary, "ID");
  const title = yield dictGet(dictionary, "T");
  const revision = yield dictGet(dictionary, "R");
  const details = (id?.kind === "string" ? ` <${decodePdfString(id)}>` : "") +
    (title?.kind === "string" ? ` "${decodePdfString(title)}"` : "") +
    (revision?.kind === "number" && Number.isInteger(revision.value) && revision.value > 0 ? ` r${revision.value}` : "");
  const attributes = yield dictGet(dictionary, "A");
  let lines = "";
  for (const node of attributes?.kind === "array" ? attributes.items : [attributes]) {
    const dict = yield node;
    if (dict?.kind !== "dict") continue;
    for (const entry of dict.entries) {
      if (entry.key.decoded === "O") continue;
      const value = yield entry.value;
      if (value) lines += `${pad}   /${entry.key.decoded} ${formatStructureAttribute(value)}\n`;
    }
  }
  return `${pad}${formatStructureRole(role, mappedRole, details)}${lines ? ":" : ""}\n${lines}`;
}

function dumpStructTree(
  cos: ParsedCosDocument,
  node: PdfCosNode | undefined,
  includeText: boolean,
  indent = 0,
  roleMap?: Map<string, string>,
  inheritedPg?: PdfCosDict
): string {
  const deref = cos.resolve(node);
  if (!deref) return "";
  const pad = "  ".repeat(Math.max(0, indent));
  let out = "";
  if (deref.kind === "number") {
    if (includeText && inheritedPg) {
      const mcidText = extractMcidText(cos, inheritedPg, deref.value);
      if (mcidText !== undefined) out += `${pad}"${mcidText}"\n`;
    }
    return out;
  }
  if (deref.kind === "array") {
    for (const item of deref.items) {
      out += dumpStructTree(cos, item, includeText, indent, roleMap, inheritedPg);
    }
    return out;
  }
  if (deref.kind === "dict") {
    let activeRoleMap = roleMap;
    if (!activeRoleMap) {
      activeRoleMap = new Map<string, string>();
      const rmDict = cos.resolveDict(dictGet(deref, "RoleMap"));
      if (rmDict) {
        for (const entry of rmDict.entries) {
          const target = cos.resolve(entry.value);
          if (target?.kind === "name") {
            activeRoleMap.set(entry.key.decoded, target.decoded);
          }
        }
      }
    }
    if (indent === -1) {
      return dumpStructTree(cos, dictGet(deref, "K"), includeText, 0, activeRoleMap);
    }
    const typeNode = cos.resolve(dictGet(deref, "Type"));
    if (typeNode?.kind === "name" && typeNode.decoded === "MCR") {
      if (includeText) {
        const mcidNode = cos.resolve(dictGet(deref, "MCID"));
        const mcrPg = cos.resolveDict(dictGet(deref, "Pg")) ?? inheritedPg;
        if (mcidNode?.kind === "number" && mcrPg) {
          const mcidText = extractMcidText(cos, mcrPg, mcidNode.value, dictGet(deref, "Stm"));
          if (mcidText !== undefined) out += `${pad}"${mcidText}"\n`;
        }
      }
      return out;
    }
    if (typeNode?.kind === "name" && typeNode.decoded === "OBJR") {
      const reference = dictGet(deref, "Obj");
      return reference?.kind === "ref" ? `${pad}Object ${reference.objectNumber} ${reference.generationNumber}\n` : "";
    }
    const sObj = cos.resolve(dictGet(deref, "S"));
    const role = sObj?.kind === "name" ? sObj.decoded : "StructTreeRoot";
    const mapped = activeRoleMap.get(role);
    const element = formatStructureElement(deref, role, mapped, pad);
    let step = element.next();
    while (!step.done) step = element.next(cos.resolve(step.value));
    out += step.value;
    const currentPg = cos.resolveDict(dictGet(deref, "Pg")) ?? inheritedPg;
    const kids = dictGet(deref, "K");
    if (kids) {
      out += dumpStructTree(cos, kids, includeText, indent + 1, activeRoleMap, currentPg);
    }
  }
  return out;
}

function dumpDests(doc: PdfDocument, cos: ParsedCosDocument, firstPage = 1, lastPage = Number.MAX_SAFE_INTEGER): string {
  const root = cos.resolveDict(cos.rootRef);
  if (!root) return "";

  const collected: Array<{ name: string; value: PdfCosNode }> = [];
  const dests = cos.resolveDict(dictGet(root, "Dests"));
  if (dests) {
    for (const entry of dests.entries) {
      collected.push({ name: entry.key.decoded, value: entry.value });
    }
  }

  const namesDict = cos.resolveDict(dictGet(root, "Names"));
  const destsTree = namesDict ? dictGet(namesDict, "Dests") : undefined;
  const visitedTreeNodes = new Set<string>();
  const walkNameTree = (nodeRef: PdfCosNode | undefined) => {
    if (!nodeRef) return;
    if (nodeRef.kind === "ref") {
      const key = `${nodeRef.objectNumber}:${nodeRef.generationNumber}`;
      if (visitedTreeNodes.has(key)) return;
      visitedTreeNodes.add(key);
    }
    const dict = cos.resolveDict(nodeRef);
    if (!dict) return;
    const namesArr = cos.resolveArray(dictGet(dict, "Names"));
    if (namesArr) {
      for (let i = 0; i + 1 < namesArr.items.length; i += 2) {
        const keyNode = cos.resolve(namesArr.items[i]);
        const valNode = namesArr.items[i + 1]!;
        const keyStr =
          keyNode?.kind === "string"
            ? decodePdfString(keyNode)
            : keyNode?.kind === "name"
              ? keyNode.decoded
              : undefined;
        if (keyStr !== undefined) {
          collected.push({ name: keyStr, value: valNode });
        }
      }
    }
    const kidsArr = cos.resolveArray(dictGet(dict, "Kids"));
    if (kidsArr) {
      for (const kid of kidsArr.items) {
        walkNameTree(kid);
      }
    }
  };
  walkNameTree(destsTree);

  const pages = doc.getPages();
  let out = "Page  Destination                 Name\n";
  const destinations: PdfRetainedDestination[] = [];
  for (const { name, value } of collected) {
    const resolvedVal = cos.resolve(value);
    const arr =
      resolvedVal?.kind === "dict"
        ? cos.resolveArray(dictGet(resolvedVal, "D"))
        : cos.resolveArray(value);
    if (arr) {
      const targetPage = arr.items[0];
      let pageNum = 1;
      if (targetPage?.kind === "ref") {
        const idx = pages.findIndex(
          (p) =>
            p.ref.objectNumber === targetPage.objectNumber &&
            p.ref.generationNumber === targetPage.generationNumber
        );
        if (idx >= 0) pageNum = idx + 1;
      } else {
        const resolvedTarget = cos.resolve(targetPage);
        if (resolvedTarget?.kind === "number") {
          pageNum = Math.max(1, Math.floor(resolvedTarget.value) + 1);
        }
      }
      if (pageNum < firstPage || pageNum > lastPage) continue;
      const kindObj = cos.resolve(arr.items[1]);
      const kindName = kindObj?.kind === "name" ? kindObj.decoded : "XYZ";
      const operands = arr.items.slice(2, 6).map(item => {
        const operand = cos.resolve(item);
        return operand?.kind === "number" ? operand.value : null;
      });
      destinations.push({ name, target: { pageNumber: pageNum, kind: kindName, operands } });
    }
  }
  destinations.sort((a, b) => a.target!.pageNumber - b.target!.pageNumber ||
    (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  for (const destination of destinations) out += formatDestination(destination.name, destination.target!);
  return out;
}

function dumpUrls(doc: PdfDocument, cos: ParsedCosDocument, firstPage: number, lastPage: number): Uint8Array {
  const encoder = new TextEncoder();
  const chunks: Uint8Array[] = [encoder.encode("Page  Type          URL\n")];
  const root = cos.resolveDict(cos.rootRef);
  const uriDictionary = root && cos.resolveDict(dictGet(root, "URI"));
  const base = uriDictionary && cos.resolve(dictGet(uriDictionary, "Base"));
  for (let p = firstPage; p <= lastPage; p++) {
    const page = doc.getPage(p - 1);
    const annots = cos.resolveArray(dictGet(page.pageDict, "Annots"));
    if (annots) {
      for (const item of annots.items) {
        const annot = cos.resolveDict(item);
        if (!annot) continue;
        const walkActionUrls = (actNode: PdfCosNode | undefined, visited = new Set<PdfCosDict>()) => {
          const action = cos.resolveDict(actNode);
          if (!action || visited.has(action)) return;
          visited.add(action);
          const uri = cos.resolve(dictGet(action, "URI"));
          if (uri?.kind === "string") {
            chunks.push(encoder.encode(`${String(p).padStart(4, " ")}  Annotation    `), resolvePdfUri(uri.bytes, base?.kind === "string" ? base.bytes : undefined), encoder.encode("\n"));
          }
          const nextNode = cos.resolve(dictGet(action, "Next"));
          if (nextNode?.kind === "array") {
            for (const nextItem of nextNode.items) walkActionUrls(nextItem, visited);
          } else if (nextNode) {
            walkActionUrls(nextNode, visited);
          }
        };
        walkActionUrls(dictGet(annot, "A"));
      }
    }
  }
  const out = new Uint8Array(chunks.reduce((size, chunk) => size + chunk.length, 0));
  let offset = 0;
  for (const chunk of chunks) { out.set(chunk, offset); offset += chunk.length; }
  return out;
}

function validLinearization(value: PdfCosNode | undefined, length: number): boolean {
  if (value?.kind !== "dict") return false;
  const marker = dictGet(value, "Linearized"), declaredLength = dictGet(value, "L");
  return marker?.kind === "number" && marker.value > 0
    && declaredLength?.kind === "number" && declaredLength.value === length;
}

function checkLinearized(cos: ParsedCosDocument): boolean {
  // Compressed objects have no file span; only the first physical object can
  // contain the linearization dictionary, just as in the retained path.
  let firstObject: PdfIndirectObject | undefined;
  for (const object of cos.objects.values()) {
    if (object.span && object.span.start < (firstObject?.span?.start ?? Infinity)) firstObject = object;
  }
  const headerOffset = new TextDecoder("latin1").decode(cos.bytes.subarray(0, 1024)).indexOf("%PDF-");
  return headerOffset >= 0 && validLinearization(firstObject?.value, cos.bytes.length - headerOffset);
}


const ASCII7_COMPAT_MAP: Readonly<Record<string, string>> = {
  "\uFB00": "ff",
  "\uFB01": "fi",
  "\uFB02": "fl",
  "\uFB03": "ffi",
  "\uFB04": "ffl",
  "\u2018": "'",
  "\u2019": "'",
  "\u201C": "\"",
  "\u201D": "\"",
  "\u2013": "-",
  "\u2014": "--",
  "\u2026": "...",
  "\u00A0": " "
};

function applyPopplerOutputEncoding(text: string, encoding: string): string {
  if (!encoding || encoding === "UTF-8") return text;
  if (encoding === "UCS-2") {
    let out = "";
    for (const character of text) {
      const code = character.codePointAt(0)!;
      if (code <= 0xffff) out += String.fromCharCode(code >> 8, code & 0xff);
    }
    return out;
  }
  if (encoding === "Symbol" || encoding === "ZapfDingbats") return encodeSymbolText(text, encoding);
  if (encoding === "ASCII7") {
    let out = "";
    const normalized = text.normalize("NFKD");
    for (let i = 0; i < normalized.length; i++) {
      const ch = normalized[i]!;
      const mapped = ASCII7_COMPAT_MAP[ch];
      if (mapped !== undefined) {
        out += mapped;
        continue;
      }
      const code = ch.charCodeAt(0);
      if (code >= 0x0300 && code <= 0x036f) continue;
      if (code <= 0x7f) out += ch;
    }
    return out;
  }
  if (encoding === "Latin1") {
    let out = "";
    for (let i = 0; i < text.length; i++) {
      const ch = text[i]!;
      const mapped = ASCII7_COMPAT_MAP[ch];
      if (mapped !== undefined) {
        out += mapped;
        continue;
      }
      const code = ch.charCodeAt(0);
      if (code <= 0xff) out += ch;
    }
    return out;
  }
  return text;
}

function encodedInspectionResult(stdout: string, encoding: string): PdfinfoCliResult {
  return { exitCode: 0, stdout, stderr: "", ...(encoding === "UTF-8" ? {} : {
    stdoutBytes: Uint8Array.from(stdout, character => character.charCodeAt(0))
  }) };
}

function pdfinfoArgumentResult(args: ParsedArgs): PdfinfoCliResult | undefined {
  if (args.error) {
    return { exitCode: args.errorExitCode ?? 99, stdout: "", stderr: args.error };
  }
  if (args.listenc) {
    return {
      exitCode: 0,
      stdout: `Available encodings are:\n${[...SUPPORTED_ENCODINGS].join("\n")}\n`,
      stderr: ""
    };
  }
  if (args.version) {
    return {
      exitCode: 0,
      stdout: "pdfinfo version 26.09.90 (@poe-code/pdf-ast)\n",
      stderr: ""
    };
  }
  if (args.help) {
    return {
      exitCode: 0,
      stdout:
        "Usage: pdfinfo [options] [PDF-file]\n  -f <int>       : first page to examine\n  -l <int>       : last page to examine\n  -box           : print the page bounding boxes\n  -meta          : print the document metadata (XML)\n  -custom        : print custom and standard metadata\n  -js            : print all JavaScript in the PDF\n  -struct        : print the logical document structure\n  -struct-text   : print logical structure and text\n  -isodates      : print the dates in ISO-8601 format\n  -rawdates      : print the undecoded date strings\n  -dests         : print all named destinations in the PDF\n  -url           : print all URLs in the PDF\n  -upw <string>  : user password\n  -opw <string>  : owner password\n",
      stderr: ""
    };
  }

  return undefined;
}

function* inspectPdfBytesSteps(bytes: Uint8Array,
argv: readonly string[] = [],
options: PdfinfoInspectionOptions = {}): Generator<void, PdfinfoCliResult> {
  const args = parseArgs(argv);
  const argumentResult = pdfinfoArgumentResult(args);
  if (argumentResult) return argumentResult;

  if (bytes.byteLength === 0) {
    return { exitCode: 1, stdout: "", stderr: "Syntax Error: Document stream is empty\n" };
  }

  const password = args.opw ?? args.upw;
  let doc: PdfDocument;
  try {
    doc = PdfDocument.load(bytes, password !== undefined ? { password } : {});
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    const lowerMsg = msg.toLowerCase();
    if (lowerMsg.includes("password") || lowerMsg.includes("encrypted")) {
      return { exitCode: 1, stdout: "", stderr: "Command Line Error: Incorrect password\n" };
    }
    return { exitCode: 1, stdout: "", stderr: `Syntax Error: ${msg}\n` };
  }

  const cos = doc.cos;
  const pageCount = doc.getPageCount();
  const multiPage = args.lastPageExplicit && args.lastPage !== 0;

  const firstPage = Math.max(1, args.firstPage);
  const lastPage = args.lastPageExplicit
    ? Math.min(pageCount, args.lastPage <= 0 ? pageCount : args.lastPage)
    : 1;

  if (firstPage > pageCount || (args.lastPageExplicit && firstPage > lastPage)) {
    return {
      exitCode: 99,
      stdout: "",
      stderr: `Command Line Error: Wrong page range given: the first page (${firstPage}) can not be after the last page (${args.lastPageExplicit ? lastPage : pageCount}).\n`
    };
  }

  const root = cos.resolveDict(cos.rootRef);

  // Mode priority: meta > js > struct > dests > url > custom > ordinary
  if (args.meta) {
    const metaObj = root ? cos.resolve(dictGet(root, "Metadata")) : undefined;
    if (metaObj?.kind === "stream") {
      const rawMeta = cos.decodeStream(metaObj);
      const nulIdx = rawMeta.indexOf(0);
      const slice = nulIdx >= 0 ? rawMeta.subarray(0, nulIdx) : rawMeta;
      const xml = new TextDecoder().decode(slice);
      return { exitCode: 0, stdout: sanitizeControls(xml, true) + "\n", stderr: "" };
    }
    return { exitCode: 0, stdout: "", stderr: "" };
  }

  if (args.js) {
    const actions = collectJavaScriptActions(cos, firstPage, args.lastPageExplicit ? lastPage : pageCount);
    let out = "";
    for (const act of actions) {
    yield;
      out += `${act.name}:\n${act.js}\n\n`;
    }
    return { exitCode: 0, stdout: out, stderr: "" };
  }

  if (args.struct) {
    const structRoot = root ? dictGet(root, "StructTreeRoot") : undefined;
    const out = dumpStructTree(cos, structRoot, args.structText, -1);
    return { exitCode: 0, stdout: out, stderr: "" };
  }

  if (args.dests) {
    const filterRange = args.firstPage > 1 || args.lastPageExplicit;
    const effectiveLast = args.lastPageExplicit ? lastPage : pageCount;
    return {
      exitCode: 0,
      stdout: dumpDests(doc, cos, filterRange ? firstPage : 1, filterRange ? effectiveLast : pageCount),
      stderr: ""
    };
  }

  if (args.url) {
    const effectiveLast = args.lastPageExplicit ? lastPage : pageCount;
    const stdoutBytes = dumpUrls(doc, cos, firstPage, effectiveLast);
    return { exitCode: 0, stdout: new TextDecoder().decode(stdoutBytes), stdoutBytes, stderr: "" };
  }

  // Ordinary inspection output
  const dateMode = args.isodates ? "iso" : args.rawdates ? "raw" : "normal";
  const info = cos.infoRef ? cos.resolveDict(cos.infoRef) : undefined;
  const infoMap = new Map<string, string>();
  const customKeys: string[] = [];

  if (info) {
    for (const entry of info.entries) {
    yield;
      const key = entry.key.decoded;
      const resolved = cos.resolve(entry.value);
      if (resolved?.kind === "string") {
        const text = decodePdfString(resolved);
        infoMap.set(key, text);
        if (!STANDARD_INFO_KEYS.has(key)) {
          customKeys.push(key);
        }
      }
    }
  }

  let out = "";
  if (args.custom) {
    for (const key of [...infoMap.keys()].sort()) {
      yield;
      const value = infoMap.get(key)!;
      out += formatField(key, key === "CreationDate" || key === "ModDate" ? formatPdfDate(value, dateMode, options.timeZone) : value, key === "CreationDate" || key === "ModDate" ? "UTF-8" : args.encoding);
    }
    return encodedInspectionResult(out, args.encoding);
  }
  for (const key of ["Title", "Subject", "Keywords", "Author", "Creator", "Producer"]) {
    yield;
    const val = infoMap.get(key);
    if (val !== undefined) out += formatField(key, val, args.encoding);
  }
  for (const dateKey of ["CreationDate", "ModDate"]) {
    yield;
    const val = infoMap.get(dateKey);
    if (val !== undefined) out += formatField(dateKey, formatPdfDate(val, dateMode, options.timeZone));
  }

  out += formatField("Custom Metadata", customKeys.length > 0 ? "yes" : "no");
  const hasMetadataStream = root ? cos.resolve(dictGet(root, "Metadata"))?.kind === "stream" : false;
  out += formatField("Metadata Stream", hasMetadataStream ? "yes" : "no");

  const markInfo = root ? cos.resolveDict(dictGet(root, "MarkInfo")) : undefined;
  const markedNode = markInfo ? cos.resolve(dictGet(markInfo, "Marked")) : undefined;
  const marked = markedNode?.kind === "boolean" && markedNode.value;
  const userPropsNode = markInfo ? cos.resolve(dictGet(markInfo, "UserProperties")) : undefined;
  const userProps = userPropsNode?.kind === "boolean" && userPropsNode.value;
  const suspectsNode = markInfo ? cos.resolve(dictGet(markInfo, "Suspects")) : undefined;
  const suspects = suspectsNode?.kind === "boolean" && suspectsNode.value;

  out += formatField("Tagged", marked ? "yes" : "no");
  out += formatField("UserProperties", userProps ? "yes" : "no");
  out += formatField("Suspects", suspects ? "yes" : "no");

  const acroForm = root ? cos.resolveDict(dictGet(root, "AcroForm")) : undefined;
  let formType = "none";
  if (acroForm) {
    formType = dictGet(acroForm, "XFA") !== undefined ? "XFA" : "AcroForm";
  }
  out += formatField("Form", formType);

  const hasJs = collectJavaScriptActions(cos).length > 0;
  out += formatField("JavaScript", hasJs ? "yes" : "no");
  out += formatField("Pages", String(pageCount));

  if (cos.encryption) {
    const perms = cos.encryption.permissions;
    const printFlag = perms.print ? "yes" : "no";
    const modifyFlag = perms.modify ? "yes" : "no";
    const copyFlag = perms.copy ? "yes" : "no";
    const notesFlag = perms.addNotes ? "yes" : "no";
    const alg =
      cos.encryption.revision >= 5
        ? "AES-256"
        : cos.encryption.revision === 4
          ? "AES"
          : "RC4";
    out += formatField(
      "Encrypted",
      `yes (print:${printFlag} copy:${copyFlag} change:${modifyFlag} addNotes:${notesFlag} algorithm:${alg})`
    );
  } else {
    out += formatField("Encrypted", "no");
  }

  // Zero uses the default summary range, including first-only box reports.
  const lastReportPage = multiPage ? lastPage : 1;
  for (let p = firstPage; p <= lastReportPage; p++) {
    yield;
    const page = doc.getPage(p - 1);
    const mediaBox = normalizePageBox(resolvePageBox(cos, page, "MediaBox", [0, 0, 612, 792]));
    const cropBox = clipPageBox(resolvePageBox(cos, page, "CropBox", mediaBox), mediaBox);
    const w = Math.abs(cropBox[2] - cropBox[0]);
    const h = Math.abs(cropBox[3] - cropBox[1]);
    const label = paperSizeLabel(w, h);
    const rot = page.getRotation();

    const pagePrefix = multiPage ? `Page ${String(p).padStart(4, " ")} ` : "Page ";
    out += formatField(
      `${pagePrefix}size`,
      `${formatNumTrimmed(w)} x ${formatNumTrimmed(h)} pts${label}`
    );
    out += formatField(`${pagePrefix}rot`, String(rot));
  }

  const lastBoxPage = multiPage ? lastPage : firstPage;
  if (args.box) for (let p = firstPage; p <= lastBoxPage; p++) {
    yield;
    const page = doc.getPage(p - 1);
    const mediaBox = normalizePageBox(resolvePageBox(cos, page, "MediaBox", [0, 0, 612, 792]));
    const cropBox = clipPageBox(resolvePageBox(cos, page, "CropBox", mediaBox), mediaBox);
    for (const label of ["MediaBox", "CropBox", "BleedBox", "TrimBox", "ArtBox"] as const) {
      const box = label === "MediaBox" ? mediaBox : clipPageBox(resolvePageBox(cos, page, label, cropBox), mediaBox);
      out += multiPage
        ? `Page ${String(p).padStart(4, " ")} ${`${label}:`.padEnd(11, " ")}${formatBox8(box)}\n`
        : formatField(label, formatBox8(box));
    }
  }

  const fileSize = options.isStdin ? 0 : (options.fileSize ?? bytes.byteLength);
  out += formatField("File size", `${fileSize} bytes`);
  out += formatField("Optimized", checkLinearized(cos) ? "yes" : "no");
  out += formatField("PDF version", effectivePdfVersion(cos.version, root ? cos.resolve(dictGet(root, "Version")) : undefined));
  out += formatPdfXSubtype(infoMap.get("GTS_PDFXVersion"));

  return encodedInspectionResult(out, args.encoding);
}

export function inspectPdfBytes(bytes: Uint8Array,
argv: readonly string[] = [],
options: PdfinfoInspectionOptions = {}): PdfinfoCliResult {
  const steps = inspectPdfBytesSteps(bytes, argv, options);
  for (;;) {
    const step = steps.next();
    if (step.done) return step.value;
  }
}

function* inspectPdfBytesCooperativelySteps(bytes: Uint8Array, argv: readonly string[] = [], options: PdfinfoInspectionOptions = {}, signal?: AbortSignal): Generator<void, PdfinfoCliResult, void> {
    const steps = inspectPdfBytesSteps(bytes, argv, options);
    try {
        for (;;) {
            yield;
            const step = steps.next();
            if (step.done)
                return step.value;
        }
    }
    finally {
        steps.return({ exitCode: 1, stdout: "", stderr: "" });
    }
}

function* runPdfinfoCliSteps(argv: readonly string[], files: ReadonlyMap<string, Uint8Array>, stdinBytes: Uint8Array = new Uint8Array(0), signal?: AbortSignal, timeZone = "UTC"): Generator<void, PdfinfoCliResult, void> {
    const args = parseArgs(argv);
    if (args.error) {
        return { exitCode: args.errorExitCode ?? 99, stdout: "", stderr: args.error };
    }
    if (args.listenc || args.version || args.help) {
        return (yield* inspectPdfBytesCooperativelySteps(new Uint8Array(0), argv, undefined, signal));
    }
    const target = args.inputFile ?? "-";
    if (target === "-") {
        return (yield* inspectPdfBytesCooperativelySteps(stdinBytes, argv, { isStdin: true, fileSize: 0, timeZone }, signal));
    }
    const fileBytes = files.get(target);
    if (!fileBytes) {
        return {
            exitCode: 1,
            stdout: "",
            stderr: `I/O Error: Couldn't open file '${target}': No such file or directory.\n`
    };
  }
  return (yield* inspectPdfBytesCooperativelySteps(fileBytes, argv, { fileSize: fileBytes.byteLength, timeZone }, signal));
}
export async function runPdfinfoCli(argv: readonly string[], files: ReadonlyMap<string, Uint8Array>, stdinBytes: Uint8Array = new Uint8Array(0), signal?: AbortSignal, timeZone = "UTC"): Promise<PdfinfoCliResult> {
    return drainSteps(runPdfinfoCliSteps(argv, files, stdinBytes, signal, timeZone), signal);
}

/** Execute PDF inspection through caller-owned retained input. */
export async function pdfinfo(context: CommandContext, options: PdfinfoCommandOptions = {}): Promise<{ exitCode: number }> {
  const argv = getCommandArguments(context).args;
  const args = parseArgs(argv);
  const plan = pdfinfoArgumentResult(args)
    ?? { inputPath: args.inputFile ?? "-", password: args.opw ?? args.upw ?? "" };
  return executeRetainedPdf(context, options, plan, async (doc, plan, { emit, error, signal, source, storage }) => {
    let pageCount = 0;
    for await (const ignored of doc.pages()) pageCount++;
    const firstPage = Math.max(1, args.firstPage);
    const multiPage = args.lastPageExplicit && args.lastPage !== 0;
    const lastPage = args.lastPageExplicit ? Math.min(pageCount, args.lastPage <= 0 ? pageCount : args.lastPage) : 1;
    if (firstPage > pageCount || (args.lastPageExplicit && firstPage > lastPage))
      return error(`Command Line Error: Wrong page range given: the first page (${firstPage}) can not be after the last page (${args.lastPageExplicit ? lastPage : pageCount}).\n`, 99);
    const resolve = async (node: PdfCosNode | undefined) => (await doc.lookup(node))?.value;
    const root = await resolve(doc.crossReference.rootRef);
    const rootEntry = (key: string) => root?.kind === "dict" ? dictGet(root, key) : undefined;
    if (args.meta) {
      const meta = await doc.lookup(rootEntry("Metadata"));
      if (meta?.stream && meta.reference) {
        const decoder = new TextDecoder();
        for await (const bytes of doc.objects.decodeStream(meta.reference.objectNumber, meta.reference.generationNumber)) {
          const nul = bytes.indexOf(0);
          await emit(sanitizeControls(decoder.decode(nul < 0 ? bytes : bytes.subarray(0, nul), { stream: true }), true));
          if (nul >= 0) break;
        }
        await emit(sanitizeControls(decoder.decode(), true) + "\n");
      }
      return { exitCode: 0 };
    }
    async function contents(chunks: AsyncIterable<Uint8Array>, prefix = "", suffix = "") {
      const decoder = new TextDecoder("utf-8", { ignoreBOM: true }); let started = false;
      for await (const bytes of chunks) {
        const text = decoder.decode(bytes, { stream: true });
        if (!text) continue;
        if (!started) { await emit(prefix); started = true; }
        await emit(text);
      }
      const tail = decoder.decode();
      if (tail) { if (!started) { await emit(prefix); started = true; } await emit(tail); }
      if (!started) await emit(prefix);
      await emit(suffix);
    }
    if (args.js) {
      for await (const action of doc.javaScripts({ firstPage, lastPage: args.lastPageExplicit ? lastPage : pageCount })) await contents(action.contents(), `${action.name}:\n`, "\n\n");
      return { exitCode: 0 };
    }
    if (args.struct) {
      for await (const item of doc.structure({ includeText: args.structText })) {
        if (item.depth === 0) continue;
        const pad = "  ".repeat(item.depth - 1);
        if (item.kind === "element") {
          const element = formatStructureElement(item.dictionary, item.role, item.mappedRole, pad);
          let step = element.next();
          while (!step.done) step = element.next(await resolve(step.value));
          await emit(step.value);
        }
        else if (item.kind === "object") await emit(`${pad}Object ${item.reference.objectNumber} ${item.reference.generationNumber}\n`);
        else await contents(item.contents(), `${pad}"`, '"\n');
      }
      return { exitCode: 0 };
    }
    if (args.dests) {
      await emit("Page  Destination                 Name\n");
      for await (const dest of sortedDestinations(doc.destinations(), storage, signal)) {
        const target = dest.target;
        if (target && target.pageNumber >= firstPage && target.pageNumber <= (args.lastPageExplicit ? lastPage : pageCount))
          await emit(formatDestination(dest.name, target));
      }
      return { exitCode: 0 };
    }
    if (args.url) {
      await emit("Page  Type          URL\n");
      for await (const url of doc.urls({ firstPage, lastPage: args.lastPageExplicit ? lastPage : pageCount })) {
        await emit(`${String(url.pageNumber).padStart(4, " ")}  Annotation    `);
        await emit(url.urlBytes);
        await emit("\n");
      }
      return { exitCode: 0 };
    }
    const field = async (key: string, value: string, encoded = false) => {
      await emit(formatField(key, "").slice(0, -1));
      if (encoded && args.encoding !== "UTF-8") {
        const text = applyPopplerOutputEncoding(sanitizeControls(value), args.encoding);
        await emit(Uint8Array.from(text, character => character.charCodeAt(0)));
      } else await emit(sanitizeControls(value));
      await emit("\n");
    };
    const info = await resolve(doc.crossReference.infoRef);
    const infoEntries = info?.kind === "dict" ? info.entries : [];
    async function infoValue(key: string) {
      let text: string | undefined;
      for (const entry of infoEntries) if (entry.key.decoded === key) {
        const value = await resolve(entry.value);
        if (value?.kind === "string") text = decodePdfString(value);
      }
      return text;
    }
    let hasCustom = false;
    async function* infoIndices() {
      for (let i = 0; i < infoEntries.length; i++) {
        if (i % 64 === 0) await yieldTurn(signal);
        const entry = infoEntries[i]!;
        if ((args.custom || !STANDARD_INFO_KEYS.has(entry.key.decoded)) && (await resolve(entry.value))?.kind === "string") { hasCustom = true; yield i; }
      }
    }
    if (args.custom) {
      const compare = (a: number, b: number) => {
        const left = infoEntries[a]!.key.decoded, right = infoEntries[b]!.key.decoded;
        return left < right ? -1 : left > right ? 1 : 0;
      };
      for await (const index of sortMetadataIndices(infoIndices(), compare, storage, signal)) {
        const entry = infoEntries[index]!, key = entry.key.decoded;
        const node = await resolve(entry.value);
        if (node?.kind !== "string") continue;
        const value = decodePdfString(node);
        await field(key, key === "CreationDate" || key === "ModDate" ? formatPdfDate(value, args.isodates ? "iso" : args.rawdates ? "raw" : "normal", context.env.TZ) : value, key !== "CreationDate" && key !== "ModDate");
      }
      return { exitCode: 0 };
    }
    for (const key of ["Title", "Subject", "Keywords", "Author", "Creator", "Producer", "CreationDate", "ModDate"]) {
      const value = await infoValue(key);
      if (value !== undefined) await field(key, key === "CreationDate" || key === "ModDate" ? formatPdfDate(value, args.isodates ? "iso" : args.rawdates ? "raw" : "normal", context.env.TZ) : value, key !== "CreationDate" && key !== "ModDate");
    }
    for await (const ignored of infoIndices()) break;
    await field("Custom Metadata", hasCustom ? "yes" : "no");
    await field("Metadata Stream", (await doc.lookup(rootEntry("Metadata")))?.stream ? "yes" : "no");
    const mark = await resolve(rootEntry("MarkInfo"));
    const markValue = async (key: string) => { const value = await resolve(mark?.kind === "dict" ? dictGet(mark, key) : undefined); return value?.kind === "boolean" && value.value; };
    await field("Tagged", await markValue("Marked") ? "yes" : "no");
    await field("UserProperties", await markValue("UserProperties") ? "yes" : "no");
    await field("Suspects", await markValue("Suspects") ? "yes" : "no");
    const form = await resolve(rootEntry("AcroForm"));
    await field("Form", form?.kind === "dict" ? dictGet(form, "XFA") !== undefined ? "XFA" : "AcroForm" : "none");
    let javascript = false;
    for await (const action of doc.javaScripts()) {
      for await (const ignored of action.contents()) signal.throwIfAborted();
      javascript = true;
    }
    await field("JavaScript", javascript ? "yes" : "no");
    await field("Pages", String(pageCount));
    const encryption = doc.encryption;
    if (encryption) {
      const perms = encryption.permissions;
      await field("Encrypted", `yes (print:${perms.print ? "yes" : "no"} copy:${perms.copy ? "yes" : "no"} change:${perms.modify ? "yes" : "no"} addNotes:${perms.addNotes ? "yes" : "no"} algorithm:${encryption.revision >= 5 ? "AES-256" : encryption.revision === 4 ? "AES" : "RC4"})`);
    } else await field("Encrypted", "no");
    const lastReportPage = multiPage ? lastPage : 1;
    for await (const page of doc.pages()) {
      const p = page.index + 1; if (p < firstPage) continue; if (p > lastReportPage) break;
      const attributes = await page.attributes();
      const crop = clipPageBox(attributes.cropBox, normalizePageBox(attributes.mediaBox));
      const w = Math.abs(crop[2] - crop[0]), h = Math.abs(crop[3] - crop[1]);
      const prefix = multiPage ? `Page ${String(p).padStart(4, " ")} ` : "Page ";
      await field(`${prefix}size`, `${formatNumTrimmed(w)} x ${formatNumTrimmed(h)} pts${paperSizeLabel(w, h)}`);
      await field(`${prefix}rot`, String(attributes.rotation));
    }
    const lastBoxPage = multiPage ? lastPage : firstPage;
    if (args.box) for await (const page of doc.pages()) {
      const p = page.index + 1; if (p < firstPage) continue; if (p > lastBoxPage) break;
      const attributes = await page.attributes();
      const media = normalizePageBox(attributes.mediaBox);
      for (const [label, box] of [["MediaBox", attributes.mediaBox], ["CropBox", attributes.cropBox], ["BleedBox", attributes.bleedBox], ["TrimBox", attributes.trimBox], ["ArtBox", attributes.artBox]] as const) {
        const effective = label === "MediaBox" ? media : clipPageBox(box, media);
        if (multiPage) await emit(`Page ${String(p).padStart(4, " ")} ${`${label}:`.padEnd(11, " ")}${formatBox8(effective)}\n`);
        else await field(label, formatBox8(effective));
      }
    }
    await field("File size", `${plan.inputPath === "-" ? 0 : source.size} bytes`);
    // A linearization dictionary must be the first indirect object in the file.
    // Inspect xref offsets without parsing unrelated (or compressed) objects.
    let firstObject: PdfXRefEntry | undefined;
    for await (const entry of doc.crossReference.index.entries(signal)) {
      if (entry.type === "uncompressed" && entry.offset !== undefined && entry.offset > 0 && entry.offset < (firstObject?.offset ?? Infinity)) firstObject = entry;
    }
    const object = firstObject ? await doc.objects.get(firstObject.objectNumber, firstObject.generationNumber ?? 0) : undefined;
    const { offset: headerOffset } = await readPdfHeader(source, signal);
    const linearized = !object?.stream && validLinearization(object?.value, source.size - headerOffset);
    await field("Optimized", linearized ? "yes" : "no");
    await field("PDF version", effectivePdfVersion(doc.crossReference.version, await resolve(rootEntry("Version"))));
    await emit(formatPdfXSubtype(await infoValue("GTS_PDFXVersion")));
    return { exitCode: 0 };
  }, "info");
}

export function createPdfinfoCommand(options: PdfinfoCommandOptions = {}): CommandDefinition {
  const maxInputBytes = InputByteBudget.limit(options.limits?.maxInputBytes);
  return Object.freeze({
    name: "pdfinfo",
    runtimeIdentity: commandRuntimeIdentity,
    description: "Extract PDF metadata, page boxes, encryption, and structure via @poe-code/pdf-ast",
    execute(context: CommandContext) {
      return pdfinfo(context, { limits: { maxInputBytes } });
    }
  });
}

export const pdfinfoCommand: CommandDefinition = createPdfinfoCommand();

import { createPdfuniteCommand } from "safe-bash-command-pdfunite";
import { createPdfseparateCommand } from "safe-bash-command-pdfseparate";
export * from "safe-bash-command-pdfunite";
export * from "safe-bash-command-pdfseparate";

function isSubsetFontTag(fontName: string): boolean {
  if (fontName.length < 8 || fontName[6] !== "+") return false;
  for (let i = 0; i < 6; i++) {
    const code = fontName.charCodeAt(i);
    if (code < 65 || code > 90) return false;
  }
  return true;
}

function formatPdfFont(font: PdfRetainedFont, options: { showLoc: boolean; showLocPs: boolean; showSubst: boolean }): string | undefined {
  const objectId = font.reference ? `${String(font.reference.objectNumber).padStart(6)} ${String(font.reference.generationNumber).padStart(2)}` : "   [none]";
  if (options.showSubst) {
    if (font.embedded) return undefined;
    // This portable inspector has no system-font resolver or substitute file.
    return `${font.name.slice(0, 36).padEnd(36)} ${objectId} ${"[unresolved]".padEnd(36)} [unresolved]`;
  }
  const location = options.showLoc ? ` ${font.embedded ? "Embedded" : options.showLocPs ? `Substitute (${font.name})` : "Substitute"}` : "";
  return `${font.name.padEnd(36)} ${font.type.padEnd(17)} ${font.encoding.slice(0, 16).padEnd(16)} ${font.embedded ? "yes" : "no "} ${isSubsetFontTag(font.name) ? "yes" : "no "} ${font.unicode ? "yes" : "no "} ${objectId}${location}`;
}

function fontTableHeader(options: { showSubst: boolean; showLoc: boolean }): string[] {
    return options.showSubst
        ? [
            "name                                 object ID substitute font                      substitute font file",
            "------------------------------------ --------- ------------------------------------ ------------------------------------"
        ]
        : options.showLoc
            ? [
                "name                                 type              encoding         emb sub uni object ID location",
                "------------------------------------ ----------------- ---------------- --- --- --- --------- --------"
            ]
            : [
                "name                                 type              encoding         emb sub uni object ID",
                "------------------------------------ ----------------- ---------------- --- --- --- ---------"
            ];
}

function parsePdffontsArgs(argv: readonly string[]): PdfinfoCliResult | {
  firstPage: number; lastPage: number; password: string; showLoc: boolean; showLocPs: boolean; showSubst: boolean; inputPath: string;
} {
    const usage = { exitCode: 99, stdout: "", stderr: "Usage: pdffonts [options] <PDF-file>\n" };
    let firstPage = 1;
    let lastPage = 0;
    let password = "";
    let showLoc = false;
    let showLocPs = false;
    let showSubst = false;
    let inputPath: string | undefined;
    for (let i = 0; i < argv.length; i++) {
        const arg = argv[i]!;
        if (arg === "-v" || arg === "--version") {
            return { exitCode: 0, stdout: "pdffonts version 24.08.0\n", stderr: "" };
        }
        if (arg === "-h" || arg === "-help" || arg === "--help" || arg === "-?") {
            return {
                exitCode: 0,
                stdout: "Usage: pdffonts [options] <PDF-file>\n  -f <int> / -l <int> / -upw <string> / -opw <string>\n",
                stderr: ""
            };
        }
        if (arg === "-f" || arg === "-l") {
            const value = argv[++i];
            if (!value) return usage;
            const digits = value.startsWith("+") || value.startsWith("-") ? value.slice(1) : value;
            if (!digits || [...digits].some(char => char < "0" || char > "9")) return usage;
            if (arg === "-f") firstPage = Math.max(1, Number.parseInt(value, 10));
            else lastPage = Math.max(0, Number.parseInt(value, 10));
        }
        else if (arg === "-upw" || arg === "-opw") {
            const value = argv[++i];
            if (value === undefined) return usage;
            password = value;
        }
        else if (arg === "-loc")
            showLoc = true;
        else if (arg === "-locPS") {
            showLoc = true;
            showLocPs = true;
        }
        else if (arg === "-subst")
            showSubst = true;
        else if ((!arg.startsWith("-") || arg === "-") && inputPath === undefined)
            inputPath = arg;
        else return usage;
    }
    if (!inputPath) {
        return usage;
    }
    return { firstPage, lastPage, password, showLoc, showLocPs, showSubst, inputPath };
}

function* runPdffontsCliSteps(argv: readonly string[], files: Map<string, Uint8Array>, signal?: AbortSignal): Generator<void, {
    exitCode: number;
    stdout: string;
    stderr: string;
}, void> {
    let cooperativeWork = 63;
    const plan = parsePdffontsArgs(argv);
    if ("exitCode" in plan) return plan;
    const { firstPage, lastPage, password, showLoc, showLocPs, showSubst, inputPath } = plan;
    const pdfBytes = files.get(inputPath);
    if (!pdfBytes) {
        return { exitCode: 1, stdout: "", stderr: `I/O Error: Couldn't open file '${inputPath}'\n` };
  }

  let doc: PdfDocument;
  try {
    doc = PdfDocument.load(pdfBytes, password ? { password } : undefined);
  } catch (err) {
    const message = (err as Error).message;
    if (message.toLowerCase().includes("password") || message.toLowerCase().includes("encrypted")) {
      return { exitCode: 1, stdout: "", stderr: "Command Line Error: Incorrect password\n" };
    }
    return { exitCode: 1, stdout: "", stderr: `PDF Error: ${message}\n` };
    }
    const cos = doc.cos;
    const endPage = lastPage > 0 ? Math.min(doc.pageCount, lastPage) : doc.pageCount;
    if (firstPage > doc.pageCount || (lastPage > 0 && firstPage > endPage)) {
        return {
            exitCode: 99,
            stdout: "",
            stderr: `Command Line Error: Wrong page range given: the first page (${firstPage}) can not be after the last page (${endPage}).\n`
        };
    }
    let fontError = "";
    const seenFontKeys = new Set<string>();
    const rows = fontTableHeader({ showSubst, showLoc });
    const collectFontsFromResources = (resDict: PdfCosDict | undefined, visitedForms = new Set<number>()) => {
        if (!resDict)
            return;
        const fontMap = cos.resolveDict(dictGet(resDict, "Font"));
        if (fontMap) {
            for (const entry of fontMap.entries) {
                const rawVal = entry.value;
                const objKey = rawVal.kind === "ref"
                    ? `${rawVal.objectNumber}:${rawVal.generationNumber}`
                    : `inline:${entry.key.decoded}`;
                if (seenFontKeys.has(objKey))
                    continue;
                seenFontKeys.add(objKey);
                const fontDict = cos.resolveDict(rawVal);
                if (!fontDict) {
                    fontError ||= `PDF Error: PDF font resource /${entry.key.decoded} (${objKey}) is not a dictionary\n`;
                    continue;
                }
                const baseFontNode = cos.resolve(dictGet(fontDict, "BaseFont") ?? dictGet(fontDict, "Name"));
                const fontName = baseFontNode?.kind === "name"
                    ? baseFontNode.decoded
                    : baseFontNode?.kind === "string"
                        ? decodePdfString(baseFontNode)
                        : "[none]";
                const subtypeNode = cos.resolve(dictGet(fontDict, "Subtype"));
                const rawSubtype = subtypeNode?.kind === "name" ? subtypeNode.decoded : "Type1";
                let descFontDict: PdfCosDict | undefined;
                if (rawSubtype === "Type0") {
                    const descArr = cos.resolveArray(dictGet(fontDict, "DescendantFonts"));
                    if (descArr && descArr.items.length > 0) {
                        descFontDict = cos.resolveDict(descArr.items[0]);
                    }
                }
                const descriptorDict = cos.resolveDict(dictGet(fontDict, "FontDescriptor")) ??
                    (descFontDict ? cos.resolveDict(dictGet(descFontDict, "FontDescriptor")) : undefined);
                const hasEmbeddedFile = Boolean(rawSubtype === "Type3" ||
                    (descriptorDict &&
                        (dictGet(descriptorDict, "FontFile") ||
                            dictGet(descriptorDict, "FontFile2") ||
                            dictGet(descriptorDict, "FontFile3"))));
                let fontTypeLabel = "Type 1";
                if (rawSubtype === "TrueType")
                    fontTypeLabel = "TrueType";
                else if (rawSubtype === "MMType1")
                    fontTypeLabel = "MM Type 1";
                else if (rawSubtype === "Type3")
                    fontTypeLabel = "Type 3";
                else if (rawSubtype === "Type0") {
                    const descSubtype = descFontDict ? cos.resolve(dictGet(descFontDict, "Subtype")) : undefined;
                    fontTypeLabel =
                        descSubtype?.kind === "name" && descSubtype.decoded === "CIDFontType2"
                            ? "CID TrueType"
                            : "CID Type 0";
                    if (fontTypeLabel === "CID Type 0" && descriptorDict) {
                        const program = cos.resolve(dictGet(descriptorDict, "FontFile3"));
                        const programType = program?.kind === "stream"
                            ? cos.resolve(dictGet(program.dict, "Subtype")) : undefined;
                        if (programType?.kind === "name" && programType.decoded === "CIDFontType0C")
                            fontTypeLabel = "CID Type 0C";
                    }
                }
                else if (descriptorDict && dictGet(descriptorDict, "FontFile3")) {
                    fontTypeLabel = "Type 1C";
                }
                const encNode = cos.resolve(dictGet(fontDict, "Encoding"));
                let encodingLabel = rawSubtype === "TrueType" ? "WinAnsi"
                    : rawSubtype === "Type3" ? "Standard"
                    : !hasEmbeddedFile && (rawSubtype === "Type1" || rawSubtype === "MMType1")
                        ? fontName === "Symbol" || fontName === "ZapfDingbats" ? fontName : "Standard"
                        : "Builtin";
                if (encNode?.kind === "name") {
                    const eName = encNode.decoded;
                    if (eName === "WinAnsiEncoding")
                        encodingLabel = "WinAnsi";
                    else if (eName === "MacRomanEncoding")
                        encodingLabel = "MacRoman";
                    else if (eName === "StandardEncoding")
                        encodingLabel = "Standard";
                    else
                        encodingLabel = eName;
                }
                else if (encNode?.kind === "dict" || encNode?.kind === "stream") {
                    encodingLabel = "Custom";
                }
                const unicode = cos.resolve(dictGet(fontDict, "ToUnicode"));
                const row = formatPdfFont({ name: fontName, type: fontTypeLabel, encoding: encodingLabel,
                  embedded: hasEmbeddedFile, unicode: Boolean(unicode && unicode.kind !== "null"), ...(rawVal.kind === "ref" ? { reference: rawVal } : {}),
                }, { showLoc, showLocPs, showSubst });
                if (row !== undefined) rows.push(row);
                if (rawSubtype === "Type3") {
                    collectFontsFromResources(cos.resolveDict(dictGet(fontDict, "Resources")), visitedForms);
                }
            }
        }
        const extGsMap = cos.resolveDict(dictGet(resDict, "ExtGState"));
        if (extGsMap) {
            for (const gsEntry of extGsMap.entries) {
                const gsDict = cos.resolveDict(gsEntry.value);
                const gsFontArr = gsDict ? cos.resolveArray(dictGet(gsDict, "Font")) : undefined;
                if (gsFontArr && gsFontArr.items.length >= 1) {
                    collectFontsFromResources({ kind: "dict", entries: [{ key: { kind: "name", decoded: "Font", rawBytes: new Uint8Array(0) }, value: { kind: "dict", entries: [{ key: { kind: "name", decoded: `ExtGS_${gsEntry.key.decoded}`, rawBytes: new Uint8Array(0) }, value: gsFontArr.items[0]! }] } }] }, visitedForms);
                }
            }
        }
        const xobjMap = cos.resolveDict(dictGet(resDict, "XObject"));
        if (xobjMap) {
            for (const entry of xobjMap.entries) {
                if (entry.value.kind === "ref") {
                    if (visitedForms.has(entry.value.objectNumber))
                        continue;
                    visitedForms.add(entry.value.objectNumber);
                }
                const xobj = cos.resolve(entry.value);
                if (xobj?.kind === "stream") {
                    const st = cos.resolve(dictGet(xobj.dict, "Subtype"));
                    if (st?.kind === "name" && st.decoded === "Form") {
                        collectFontsFromResources(cos.resolveDict(dictGet(xobj.dict, "Resources")), visitedForms);
                    }
                }
            }
        }
        const patMap = cos.resolveDict(dictGet(resDict, "Pattern"));
        if (patMap) {
            for (const entry of patMap.entries) {
                if (entry.value.kind === "ref") {
                    if (visitedForms.has(entry.value.objectNumber))
                        continue;
                    visitedForms.add(entry.value.objectNumber);
                }
                const pat = cos.resolve(entry.value);
                if (pat?.kind === "stream") {
                    collectFontsFromResources(cos.resolveDict(dictGet(pat.dict, "Resources")), visitedForms);
                }
            }
        }
    };
    for (let p = firstPage; p <= endPage; p++) {
        yield;
        const page = doc.getPage(p - 1);
        collectFontsFromResources(page.getResourcesDict());
        const annots = cos.resolveArray(dictGet(page.pageDict, "Annots"));
        if (annots) {
            for (const item of annots.items) {
                if (++cooperativeWork % 64 === 0)
                    yield;
                const annotDict = cos.resolveDict(item);
                const apDict = annotDict ? cos.resolveDict(dictGet(annotDict, "AP")) : undefined;
                if (!annotDict || !apDict)
                    continue;
                let apVal = cos.resolve(dictGet(apDict, "N"));
                if (apVal?.kind === "dict") {
                    const state = cos.resolve(dictGet(annotDict, "AS"));
                    apVal = state?.kind === "name" ? cos.resolve(dictGet(apVal, state.decoded)) : undefined;
                }
                if (apVal?.kind === "stream")
                    collectFontsFromResources(cos.resolveDict(dictGet(apVal.dict, "Resources")));
            }
        }
    }
    if (fontError) return { exitCode: 1, stdout: "", stderr: fontError };
    return { exitCode: 0, stdout: rows.join("\n") + "\n", stderr: "" };
}
export async function runPdffontsCli(argv: readonly string[], files: Map<string, Uint8Array>, signal?: AbortSignal): Promise<{
    exitCode: number;
    stdout: string;
    stderr: string;
}> {
    return drainSteps(runPdffontsCliSteps(argv, files, signal), signal);
}
export function runPdffontsCliSync(argv: readonly string[], files: Map<string, Uint8Array>, signal?: AbortSignal): {
    exitCode: number;
    stdout: string;
    stderr: string;
} {
    const steps = runPdffontsCliSteps(argv, files, signal);
    let next = steps.next();
    while (!next.done) {
        next = steps.next();
    }
    return next.value;
}

interface DetachedEmbeddedFile {
  readonly name: string;
  readonly stream: PdfCosStream;
  readonly keyBytes?: Uint8Array;
}

function compareAttachmentKeys(a: { readonly keyBytes?: Uint8Array }, b: { readonly keyBytes?: Uint8Array }): number {
  const left = a.keyBytes, right = b.keyBytes;
  // Page annotations have no tree key and retain their order after tree entries.
  if (!left) return right ? 1 : 0;
  if (!right) return -1;
  for (let i = 0; i < Math.min(left.length, right.length); i++) {
    if (left[i] !== right[i]) return left[i]! - right[i]!;
  }
  return left.length - right.length;
}

function collectEmbeddedAttachments(doc: PdfDocument): DetachedEmbeddedFile[] {
  const cos = doc.cos;
  const results: DetachedEmbeddedFile[] = [];
  const seenFilespecs = new Set<PdfCosDict>();

  const extractFromFilespec = (fsDict: PdfCosDict | undefined, fallbackName: string, keyBytes?: Uint8Array) => {
    if (!fsDict) return;
    const ufNode = cos.resolve(dictGet(fsDict, "UF") ?? dictGet(fsDict, "F"));
    const name = ufNode?.kind === "string" ? decodePdfString(ufNode) : fallbackName;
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
    // Keyed entries retain their identity; annotation aliases still deduplicate.
    if (streamNode?.kind === "stream" && (keyBytes !== undefined || !seenFilespecs.has(fsDict))) {
      seenFilespecs.add(fsDict);
      results.push({ name, stream: streamNode, ...(keyBytes !== undefined ? { keyBytes } : {}) });
    }
  };

  const walkNameTree = (node: PdfCosDict | undefined, visited = new Set<number>()) => {
    if (!node) return;
    const namesArr = cos.resolveArray(dictGet(node, "Names"));
    if (namesArr) {
      for (let i = 0; i + 1 < namesArr.items.length; i += 2) {
        const keyNode = cos.resolve(namesArr.items[i]);
        const fallback = keyNode?.kind === "string" ? decodePdfString(keyNode) : `attachment_${results.length + 1}`;
        extractFromFilespec(cos.resolveDict(namesArr.items[i + 1]), fallback, keyNode?.kind === "string" ? keyNode.bytes : undefined);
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
  // Poppler sorts by original key bytes even when Names or Kids are unsorted.
  results.sort(compareAttachmentKeys);

  for (let p = 0; p < doc.pageCount; p++) {
    const page = doc.getPage(p);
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

function attachmentBasename(name: string): string {
  const leaf = name.split("/").at(-1)!.split("\\").at(-1)!;
  if (!leaf || leaf === "." || leaf === ".." || leaf.includes("\0")) {
    throw new Error("Invalid embedded attachment filename");
  }
  return leaf;
}

function parsePdfdetachArgs(argv: readonly string[]): PdfinfoCliResult | {
  listOnly: boolean; saveNumber: number; saveFileName: string; saveAll: boolean;
  outputPath: string; password: string; encoding: string; inputPath: string;
} {
    const usage = { exitCode: 99, stdout: "", stderr: "Usage: pdfdetach [options] <PDF-file>\n" };
    let listOnly = false;
    let saveNumber = 0;
    let saveFileName = "";
    let saveAll = false;
    let outputPath = "";
    let password = "";
    let encoding = "UTF-8";
    let inputPath: string | undefined;
    for (let i = 0; i < argv.length; i++) {
        const arg = argv[i]!;
        if (arg === "-v" || arg === "--version") {
            return { exitCode: 0, stdout: "pdfdetach version 24.08.0\n", stderr: "" };
        }
        if (arg === "-h" || arg === "-help" || arg === "--help" || arg === "-?") {
            return {
                exitCode: 0,
                stdout: "Usage: pdfdetach [options] <PDF-file>\n  -list / -save <int> / -savefile <name> / -saveall / -o <path>\n",
                stderr: ""
            };
        }
        if (["-save", "-savefile", "-o", "-upw", "-opw", "-enc"].includes(arg) && argv[i + 1] === undefined) return usage;
        if (arg === "-list")
            listOnly = true;
        else if (arg === "-save") {
            const value = argv[++i]!;
            const digits = value.startsWith("+") || value.startsWith("-") ? value.slice(1) : value;
            if (!digits || [...digits].some(char => char < "0" || char > "9")) return usage;
            saveNumber = Number(value);
            if (!Number.isSafeInteger(saveNumber) || saveNumber === 0) return usage;
            if (saveNumber < 0) return { exitCode: 99, stdout: "", stderr: "Command Line Error: Invalid file number\n" };
        }
        else if (arg === "-savefile")
            saveFileName = argv[++i] ?? "";
        else if (arg === "-saveall")
            saveAll = true;
        else if (arg === "-o")
            outputPath = argv[++i] ?? "";
        else if (arg === "-upw" || arg === "-opw")
            password = argv[++i] ?? "";
        else if (arg === "-enc") {
            const nextEnc = argv[++i] ?? "";
            if (!SUPPORTED_ENCODINGS.has(nextEnc)) {
                return {
                    exitCode: 99,
                    stdout: "",
                    stderr: `Command Line Error: Unknown encoding '${nextEnc}'\n`
                };
            }
            encoding = nextEnc;
        }
        else if (!arg.startsWith("-") || arg === "-") {
            if (inputPath !== undefined) return usage;
            inputPath = arg;
        }
        else return usage;
    }
    if (!inputPath || (!listOnly && !saveNumber && !saveFileName && !saveAll)) return usage;
    return { listOnly, saveNumber, saveFileName, saveAll, outputPath, password, encoding, inputPath };
}

function* runPdfdetachCliSteps(argv: readonly string[], files: Map<string, Uint8Array>, signal?: AbortSignal): Generator<void, PdfinfoCliResult, void> {
    let cooperativeWork = 63;
    const plan = parsePdfdetachArgs(argv);
    if ("exitCode" in plan) return plan;
    const { listOnly, saveNumber, saveFileName, saveAll, outputPath, password, encoding, inputPath } = plan;
    const pdfBytes = files.get(inputPath);
    if (!pdfBytes) {
        return { exitCode: 1, stdout: "", stderr: `I/O Error: Couldn't open file '${inputPath}'\n` };
  }

  let doc: PdfDocument;
  try {
    doc = PdfDocument.load(pdfBytes, password ? { password } : undefined);
  } catch (err) {
    const message = (err as Error).message;
    if (message.toLowerCase().includes("password") || message.toLowerCase().includes("encrypted")) {
      return { exitCode: 1, stdout: "", stderr: "Command Line Error: Incorrect password\n" };
    }
    return { exitCode: 1, stdout: "", stderr: `PDF Error: ${message}\n` };
    }
    const attachments = collectEmbeddedAttachments(doc);
    if (listOnly) {
        const lines = [`${attachments.length} embedded files`];
        for (let i = 0; i < attachments.length; i++) {
            if (++cooperativeWork % 64 === 0)
                yield;
            const attName = applyPopplerOutputEncoding(attachments[i]!.name, encoding);
            lines.push(`${i + 1}: ${attName}`);
        }
        return encodedInspectionResult(lines.join("\n") + "\n", encoding);
    }
    if (saveNumber > 0) {
        const target = attachments[saveNumber - 1];
        if (!target) {
            return { exitCode: 99, stdout: "", stderr: "Command Line Error: Invalid file number\n" };
        }
        const dest = outputPath
            ? outputPath.endsWith("/")
                ? `${outputPath}${attachmentBasename(target.name)}`
                : outputPath
            : attachmentBasename(target.name);
        files.set(dest, doc.cos.decodeStream(target.stream));
        return { exitCode: 0, stdout: "", stderr: "" };
    }
    if (saveFileName) {
        const target = attachments.find((a) => a.name === saveFileName);
        if (!target) {
            return { exitCode: 99, stdout: "", stderr: "Command Line Error: Invalid file name\n" };
        }
        const dest = outputPath
            ? outputPath.endsWith("/")
                ? `${outputPath}${attachmentBasename(target.name)}`
                : outputPath
            : attachmentBasename(target.name);
        files.set(dest, doc.cos.decodeStream(target.stream));
        return { exitCode: 0, stdout: "", stderr: "" };
    }
    if (saveAll) {
        const prefix = outputPath ? (outputPath.endsWith("/") ? outputPath.slice(0, -1) : outputPath) : "";
        const outputs = new Map<string, Uint8Array>();
        for (const att of attachments) {
            if (++cooperativeWork % 64 === 0)
                yield;
            const name = attachmentBasename(att.name);
            outputs.set(prefix ? `${prefix}/${name}` : name, doc.cos.decodeStream(att.stream));
        }
        for (const [name, data] of outputs) files.set(name, data);
    }
    return { exitCode: 0, stdout: "", stderr: "" };
}
export async function runPdfdetachCli(argv: readonly string[], files: Map<string, Uint8Array>, signal?: AbortSignal): Promise<PdfinfoCliResult> {
    return drainSteps(runPdfdetachCliSteps(argv, files, signal), signal);
}
export function runPdfdetachCliSync(argv: readonly string[], files: Map<string, Uint8Array>, signal?: AbortSignal): PdfinfoCliResult {
    const steps = runPdfdetachCliSteps(argv, files, signal);
    let next = steps.next();
    while (!next.done) {
        next = steps.next();
    }
    return next.value;
}



export function createPdffontsCommand(options: PdfinfoCommandOptions = {}): CommandDefinition {
  const maxInputBytes = InputByteBudget.limit(options.limits?.maxInputBytes);
  return Object.freeze({
    name: "pdffonts",
    runtimeIdentity: commandRuntimeIdentity,
    description: "List fonts used in a PDF document via @poe-code/pdf-ast",
    execute(context: CommandContext) {
      return executePdffonts(context, { limits: { maxInputBytes } });
    }
  });
}

export const pdffontsCommand: CommandDefinition = createPdffontsCommand();

interface RetainedCommandOutput {
  source: PdfFileSource;
  storage: PdfIndexStorage;
  signal: AbortSignal;
  emit(text: string | Uint8Array): Promise<void>;
  error(text: string, exitCode: number): Promise<{ exitCode: number }>;
}
async function executeRetainedPdf<Plan extends { inputPath: string; password: string }>(
  context: CommandContext, options: PdfinfoCommandOptions, plan: Plan | PdfinfoCliResult,
  inspect: (document: PdfRetainedDocument, plan: Plan, output: RetainedCommandOutput) => Promise<{ exitCode: number }>,
  style?: "info",
): Promise<{ exitCode: number }> {
  const invocation = createOutputOperation(context, { write: async () => {} });
  const signal = invocation.signal;
  const output = invocation.child(context.stdout).output;
  const memoryBudget = context.memoryBudget ? new PdfMemoryBudget(undefined, context.memoryBudget) : undefined;
  async function emitTo(sink: typeof output, text: string | Uint8Array) {
    if (typeof text !== "string") {
      for (let offset = 0; offset < text.length; offset += 65536) await writeBytes(sink, text.subarray(offset, offset + 65536), signal);
      return;
    }
    const size = Math.min(65536, text.length * 3);
    const release = memoryBudget?.reserve(size);
    try {
      const bytes = new Uint8Array(size), encoder = new TextEncoder();
      for (let offset = 0; offset < text.length;) {
        const { read, written } = encoder.encodeInto(text.slice(offset), bytes);
        await writeBytes(sink, bytes.subarray(0, written), signal); offset += read;
      }
    } finally { release?.(); }
  }
  const emit = (text: string | Uint8Array) => emitTo(output, text);
  const error = async (text: string, exitCode: number) => {
    await writeBytes(context.stderr, new TextEncoder().encode(text), signal); return { exitCode };
  };
  let source: PdfFileSource | undefined;
  let document: PdfRetainedDocument | undefined;
  let failed = false;
  try {
    if ("exitCode" in plan) { if (plan.stdout) await emit(plan.stdout); return await error(plan.stderr, plan.exitCode); }
    const storage = { fs: context.fs, directory: resolvePath(context.cwd, context.env.TMPDIR || "/tmp"), ...(memoryBudget ? { memoryBudget } : {}) };
    const maxInputBytes = Math.min(InputByteBudget.limit(options.limits?.maxInputBytes), context.inputBudget?.maxBytes ?? Infinity);
    await mkdirFusePath(context.fs, storage.directory, { recursive: true, signal });
    try {
      if (plan.inputPath === "-") {
        async function* input() {
          let total = 0, turns = 0;
          for await (const bytes of readBytes(context.stdin, signal)) { if (++turns % 64 === 0) await yieldTurn(signal); total += bytes.length; context.inputBudget?.check(total); yield bytes; }
        }
        source = await PdfFileSource.fromStream(context.fs, storage.directory, input(), { maxInputBytes, signal, ...(memoryBudget ? { memoryBudget } : {}) });
      } else {
        const path = resolvePath(context.cwd, plan.inputPath);
        source = await PdfFileSource.open(context.fs, path, { maxInputBytes, signal, ...(memoryBudget ? { memoryBudget } : {}) });
        context.inputBudget?.check(source.size);
      }
    } catch (failure) {
      signal.throwIfAborted();
      if (failure instanceof Error && "code" in failure && failure.code === "ENOENT") return await error(`I/O Error: Couldn't open file '${plan.inputPath}'${style === "info" ? ": No such file or directory." : ""}\n`, 1);
      throw failure;
    }
    if (style === "info" && source.size === 0) return await error("Syntax Error: Document stream is empty\n", 1);
    if (plan.inputPath === "-" && source.size === 0) return await error("I/O Error: Couldn't open file '-'\n", 1);
    try { document = await PdfRetainedDocument.open(source, storage, { recovery: "repair", password: plan.password, signal }); }
    catch (failure) {
      signal.throwIfAborted();
      const message = (failure as Error).message;
      if (message.toLowerCase().includes("password") || message.toLowerCase().includes("encrypted")) return await error("Command Line Error: Incorrect password\n", 1);
      if (failure instanceof Error && "code" in failure && (failure.code === "E_LIMIT" || failure.code === "E_CAPABILITY")) throw failure;
      if (style === "info") return await error(`Syntax Error: ${message}\n`, 1);
      return await error(`PDF Error: ${message}\n`, 1);
    }
    if (style !== "info") return await inspect(document, plan, { storage, signal, emit, error, source });
    // Preserve the buffered command's all-or-nothing inspection errors while
    // keeping the output payload in caller-backed storage, not a resident string.
    // One consumed, one queued and one pending chunk can coexist in the pipe.
    const releasePipe = memoryBudget?.reserve(3 * 65536);
    const pipe = createBytePipe({ highWaterMark: 1, signal });
    let stagedOutput: PdfFileSource | undefined, inspectionFailed = false;
    let stagingFailure: { reason: unknown } | undefined;
    const staging = PdfFileSource.fromStream(storage.fs, storage.directory, pipe.readable, { signal, ...(memoryBudget ? { memoryBudget } : {}) }).catch(async failure => {
      stagingFailure = { reason: failure };
      await pipe.abort(failure); throw failure;
    });
    void staging.catch(() => {});
    try {
      const result = await inspect(document, plan, { storage, signal, error, source,
        emit: text => emitTo(pipe.writable, text),
      });
      await pipe.close(); stagedOutput = await staging;
      if (result.exitCode === 0) for await (const bytes of stagedOutput.stream(0, stagedOutput.size, signal)) await writeBytes(output, bytes, signal);
      return result;
    } catch (failure) {
      inspectionFailed = true;
      await pipe.abort(failure).catch(() => {});
      stagedOutput ??= await staging.catch(() => undefined);
      if (stagingFailure && failure instanceof Error && "code" in failure && failure.code === "EPIPE") throw stagingFailure.reason;
      throw failure;
    } finally {
      try { await stagedOutput?.close().catch(failure => { if (!inspectionFailed) throw failure; }); }
      finally { releasePipe?.(); }
    }
  } catch (failure) { failed = true; throw failure; } finally {
    // Close all acquired resources even if one backend cleanup fails.
    try {
      const results = await Promise.allSettled([document?.close(), source?.close(), invocation.close()]);
      if (!failed) await Promise.all(results.map(result => result.status === "rejected" ? Promise.reject(result.reason) : undefined));
    } finally { memoryBudget?.close(); }
  }
}

/** Execute attachment extraction with caller-owned retained input and staging. */
export async function executePdfdetach(context: CommandContext, options: PdfinfoCommandOptions = {}): Promise<{ exitCode: number }> {
  return executeRetainedPdf(context, options, parsePdfdetachArgs(getCommandArguments(context).args), async (doc, plan, { storage, signal, emit, error }) => {
    let outputs: PdfStagedOutputs | undefined; let failed = false;
    const memory = new PdfMemoryArena(storage.memoryBudget);
    try {
      const attachments: PdfRetainedAttachment[] = [];
      for await (const attachment of doc.attachments({ includeAssociatedFiles: false })) {
        memory.retain(128 + attachment.name.length * 2 + (attachment.key?.length ?? 0) * 2 + (attachment.keyBytes?.length ?? 0)); attachments.push(attachment);
      }
      attachments.sort(compareAttachmentKeys);
      if (plan.listOnly) {
        await emit(`${attachments.length} embedded files\n`);
        for (const [index, attachment] of attachments.entries()) {
          await emit(`${index + 1}: `);
          const name = applyPopplerOutputEncoding(attachment.name, plan.encoding);
          await emit(plan.encoding === "UTF-8" ? name : Uint8Array.from(name, character => character.charCodeAt(0)));
          await emit("\n");
        }
        return { exitCode: 0 };
      }
      let destination = plan.outputPath;
      if (destination && !destination.endsWith("/")) {
        try { if ((await statFusePath(context.fs, resolvePath(context.cwd, destination), { signal })).type === "directory") destination += "/"; }
        catch (failure) { if (!(failure instanceof Error) || !("code" in failure) || (failure.code !== "ENOENT" && failure.code !== "ENOTDIR")) throw failure; }
      }
      let selected = false;
      const selection = plan;
      async function* entries(): AsyncGenerator<PdfOutputEntry> {
        for (const [index, attachment] of attachments.entries()) {
          const matches = selection.saveNumber > 0 ? index === selection.saveNumber - 1 : selection.saveFileName ? !selected && attachment.name === selection.saveFileName : selection.saveAll;
          signal.throwIfAborted();
          if (!matches) continue;
          selected = true;
          const explicit = (selection.saveNumber > 0 || selection.saveFileName) && destination && !destination.endsWith("/");
          const basename = explicit ? "" : attachmentBasename(attachment.name);
          const name = explicit ? destination : destination ? `${destination.endsWith("/") ? destination.slice(0, -1) : destination}/${basename}` : basename;
          yield { name, chunks: attachment.contents() };
        }
      }
      outputs = await PdfStagedOutputs.create(storage, entries(), { signal });
      if (!selected && plan.saveNumber > 0) return await error("Command Line Error: Invalid file number\n", 99);
      if (!selected && plan.saveFileName) return await error("Command Line Error: Invalid file name\n", 99);
      for await (const entry of outputs.entries()) {
        try { await publishPdfOutput(context, resolvePath(context.cwd, entry.name), entry.contents(), signal); }
        catch (failure) {
          signal.throwIfAborted();
          if (!(failure instanceof Error) || !("code" in failure)) throw failure;
          return await error(`I/O Error: Error saving embedded file as '${entry.name}'\n`, 2);
        }
      }
      return { exitCode: 0 };
    } catch (failure) { failed = true; throw failure; } finally {
      try { await outputs?.close().catch(failure => { if (!failed) throw failure; }); }
      finally { memory.close(); }
    }
  });
}

/** Stream font inspection through the same retained engine used by the command. */
export async function executePdffonts(context: CommandContext, options: PdfinfoCommandOptions = {}): Promise<{ exitCode: number }> {
  return executeRetainedPdf(context, options, parsePdffontsArgs(getCommandArguments(context).args), async (doc, plan, { emit, error, signal }) => {
    let count = 0;
    for await (const ignored of doc.pages()) count++;
    const endPage = plan.lastPage > 0 ? Math.min(count, plan.lastPage) : count;
    if (plan.firstPage > count || (plan.lastPage > 0 && plan.firstPage > endPage)) {
      return error(`Command Line Error: Wrong page range given: the first page (${plan.firstPage}) can not be after the last page (${endPage}).\n`, 99);
    }
    await emit(fontTableHeader(plan).join("\n") + "\n");
    try {
      for await (const font of doc.fonts({ firstPage: plan.firstPage, lastPage: endPage, annotationAppearances: "normal" })) {
        await yieldTurn(signal);
        const row = formatPdfFont(font, plan);
        if (row !== undefined) await emit(row + "\n");
      }
    } catch (failure) {
      signal.throwIfAborted();
      if (failure instanceof Error && "code" in failure && failure.code === "E_PARSE") return error(`PDF Error: ${failure.message}\n`, 1);
      throw failure;
    }
    return { exitCode: 0 };
  });
}

export function createPdfdetachCommand(options: PdfinfoCommandOptions = {}): CommandDefinition {
  const maxInputBytes = InputByteBudget.limit(options.limits?.maxInputBytes);
  return Object.freeze({
    name: "pdfdetach",
    runtimeIdentity: commandRuntimeIdentity,
    description: "List and extract embedded file attachments from PDF documents via @poe-code/pdf-ast",
    execute(context: CommandContext) {
      return executePdfdetach(context, { limits: { maxInputBytes } });
    }
  });
}

export const pdfdetachCommand: CommandDefinition = createPdfdetachCommand();

export function pdfinfoCommands(options: PdfinfoCommandOptions = {}): VirtualShellPlugin {
  const command = createPdfinfoCommand(options);
  const uniteCmd = createPdfuniteCommand(options);
  const sepCmd = createPdfseparateCommand(options);
  const fontsCmd = createPdffontsCommand(options);
  const detachCmd = createPdfdetachCommand(options);
  const replace = options.replace ?? false;
  return {
    name: "pdfinfo",
    setup(host) {
      host.commands.register(command, { replace });
      host.commands.register(uniteCmd, { replace });
      host.commands.register(sepCmd, { replace });
      host.commands.register(fontsCmd, { replace });
      host.commands.register(detachCmd, { replace });
    }
  };
}

export type PdfinfoCommandsOptions = PdfinfoCommandOptions;

export function createPdfinfoCommands(options: PdfinfoCommandsOptions = {}): readonly CommandDefinition[] {
    return [createPdfinfoCommand(options), createPdfuniteCommand(options), createPdfseparateCommand(options), createPdffontsCommand(options), createPdfdetachCommand(options)];
}
