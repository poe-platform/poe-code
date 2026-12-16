import { encodeBase64 } from "safe-bash-byte-codec-engine";
import { htmlImageGeometry } from "./html-image-geometry.js";
import { htmlTextRuns } from "./html-style-runs.js";
import { htmlCreationDate } from "./html-metadata.js";
import { ordinaryTextBounds, textPageGeometry } from "./text-geometry.js";
import { htmlNavigationBody, htmlPageHref } from "./complex-html.js";
import { executeRetainedHtml } from "./retained-html.js";
import { parseHtmlArguments, SUPPORTED_ENCODINGS } from "./html-arguments.js";
import { parseStrictIntArg } from "./integer-argument.js";
import { escapeXml, textHtmlMetadata } from "./text-markup.js";
import { applyPopplerOutputEncoding, applyHtmlOutputEncoding, encodeHtmlOutput } from "./output-encoding.js";
import { executeRetainedText } from "./retained-raw.js";
import { drainCooperativeSteps as drainSteps } from "safe-bash-contracts/yield";
import { InputByteBudget } from "safe-bash-contracts/io";
import {
  commandRuntimeIdentity,
  getCommandArguments,
  type CommandContext,
  type CommandDefinition
} from "safe-bash-contracts/command";
import { writeBytes } from "safe-bash-contracts/io";
import { createOutputOperation } from "safe-bash-contracts/output";
import type { VirtualShellPlugin } from "safe-bash-contracts/plugin";
import { escapeHtmlXml, htmlParagraphLineHeight, htmlLinkUri, getPdfEncryptionInfo, PdfPasswordError, PdfDocument, decodePdfString, dictGet, extractPageAnnotations, formatExtractedPageText, resolveDestinationPageIndex, type PdfCosDict, type PdfExtractedPage, type PdfTextBlock, type PdfTextLine, type PdfTextWord, renderDisplayListToBitmapSteps, encodeJpegSteps, encodePngSteps, extractDocumentImagesSteps } from "@poe-code/pdf-ast";

export interface PdftotextLimits {
  readonly maxInputBytes: number;
}

export interface PdftotextCommandOptions {
  readonly limits?: Partial<PdftotextLimits>;
  readonly replace?: boolean;
}

export interface PdftotextCliResult {
  readonly exitCode: number;
  readonly output: string;
  readonly stderr: string;
  readonly outputPath: string;
}



interface ParsedArgs {
  firstPage: number;
  lastPage: number;
  lastPageExplicit: boolean;
  resolution: number;
  cropX?: number;
  cropY?: number;
  cropW?: number;
  cropH?: number;
  layout: boolean;
  raw: boolean;
  bbox: boolean;
  bboxLayout: boolean;
  tsv: boolean;
  htmlmeta: boolean;
  nopgbrk: boolean;
  nodiag: boolean;
  cropbox: boolean;
  clip: boolean;
  urls: boolean;
  removeHyphens: boolean | "soft";
  fixed?: number;
  linespacing?: number;
  eol: "unix" | "dos" | "mac";
  invalidEolWarning: boolean;
  colspacing?: number;
  encoding: string;
  listenc: boolean;
  upw?: string;
  opw?: string;
  quiet: boolean;
  version: boolean;
  help: boolean;
  inputFile?: string;
  outputFile?: string;
  error?: string;
  errorExitCode?: number;
  earlyErrorIgnoreQuiet?: boolean;
}

function parseStrictFloatArg(raw: string | undefined): number | undefined {
  if (!raw || raw.length === 0) return undefined;
  let start = 0;
  if (raw[0] === "-" || raw[0] === "+") {
    if (raw.length === 1) return undefined;
    start = 1;
  }
  let dotCount = 0;
  let digitCount = 0;
  for (let i = start; i < raw.length; i++) {
    const ch = raw[i]!;
    if (ch === ".") {
      dotCount++;
      if (dotCount > 1) return undefined;
    } else {
      const c = ch.charCodeAt(0);
      if (c < 0x30 || c > 0x39) return undefined;
      digitCount++;
    }
  }
  if (digitCount === 0) return undefined;
  const val = Number.parseFloat(raw);
  return Number.isFinite(val) ? val : undefined;
}

function parseArgs(argv: readonly string[]): ParsedArgs {
  const res: ParsedArgs = {
    firstPage: 1,
    lastPage: 0,
    lastPageExplicit: false,
    resolution: 72,
    layout: false,
    raw: false,
    bbox: false,
    bboxLayout: false,
    tsv: false,
    htmlmeta: false,
    nopgbrk: false,
    nodiag: false,
    cropbox: false,
    clip: false,
    urls: false,
    removeHyphens: true,
    eol: "unix",
    invalidEolWarning: false,
    encoding: "UTF-8",
    listenc: false,
    quiet: false,
    version: false,
    help: false
  };

  let invalidColspacing = false;
  let invalidRemoveHyphens = false;
  const positional: string[] = [];
  let afterDoubleDash = false;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (afterDoubleDash) {
      positional.push(arg);
      continue;
    }
    if (arg === "--") {
      afterDoubleDash = true;
      continue;
    }
    if (arg === "-f") {
      const val = parseStrictIntArg(argv[++i]);
      if (val === undefined) {
        res.error = "Invalid -f page number\n";
        res.errorExitCode = 99;
        return res;
      }
      res.firstPage = val;
    } else if (arg === "-l") {
      const val = parseStrictIntArg(argv[++i]);
      if (val === undefined) {
        res.error = "Invalid -l page number\n";
        res.errorExitCode = 99;
        return res;
      }
      res.lastPage = val;
      res.lastPageExplicit = true;
    } else if (arg === "-r") {
      const val = parseStrictFloatArg(argv[++i]);
      if (val === undefined || val <= 0) {
        res.error = "Invalid -r resolution\n";
        res.errorExitCode = 99;
        return res;
      }
      res.resolution = val;
    } else if (arg === "-x" || arg === "-y" || arg === "-W" || arg === "-H") {
      const val = parseStrictIntArg(argv[++i]);
      if (val === undefined) {
        res.error = `Command Line Error: Invalid numeric argument for ${arg}\n`;
        res.errorExitCode = 99;
        return res;
      }
      if (arg === "-x") res.cropX = val;
      else if (arg === "-y") res.cropY = val;
      else if (arg === "-W") res.cropW = val;
      else res.cropH = val;
    } else if (arg === "-layout") {
      res.layout = true;
    } else if (arg === "-table") {
      res.layout = true;
      res.colspacing = 0.5;
    } else if (arg === "-lineprinter") {
      res.layout = true;
      if (res.fixed === undefined) res.fixed = 12;
      if (res.linespacing === undefined) res.linespacing = 24;
    } else if (arg === "-clip") {
      res.clip = true;
    } else if (arg === "-urls") {
      res.urls = true;
    } else if (arg === "-remove-hyphens") {
      const next = argv[++i];
      if (next === "all") res.removeHyphens = true;
      else if (next === "none") res.removeHyphens = false;
      else if (next === "soft") res.removeHyphens = "soft";
      else invalidRemoveHyphens = true;
    } else if (arg === "-raw") {
      res.raw = true;
    } else if (arg === "-bbox") {
      res.bbox = true;
    } else if (arg === "-bbox-layout") {
      res.bbox = true;
      res.bboxLayout = true;
    } else if (arg === "-tsv") {
      res.tsv = true;
    } else if (arg === "-htmlmeta") {
      res.htmlmeta = true;
    } else if (arg === "-nopgbrk") {
      res.nopgbrk = true;
    } else if (arg === "-nodiag") {
      res.nodiag = true;
    } else if (arg === "-cropbox") {
      res.cropbox = true;
    } else if (arg === "-fixed") {
      const val = Number.parseFloat(argv[++i] ?? "0");
      if (Number.isFinite(val) && val > 0) {
        res.fixed = val;
        res.layout = true;
      }
    } else if (arg === "-linespacing") {
      const val = Number.parseFloat(argv[++i] ?? "0");
      if (Number.isFinite(val) && val > 0) {
        res.linespacing = val;
      }
    } else if (arg === "-eol") {
      const val = argv[++i] ?? "";
      if (val === "unix" || val === "dos" || val === "mac") {
        res.eol = val;
      } else {
        res.invalidEolWarning = true;
      }
    } else if (arg === "-colspacing") {
      const val = parseStrictFloatArg(argv[++i]);
      if (val === undefined || val <= 0 || val > 10) {
        invalidColspacing = true;
      } else {
        res.colspacing = val;
      }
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
    } else if (arg === "-q") {
      res.quiet = true;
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

  // Early checks BEFORE help/version and BEFORE quiet installation:
  if (invalidColspacing) {
    res.error = "Command Line Error: Invalid column spacing\n";
    res.errorExitCode = 99;
    res.earlyErrorIgnoreQuiet = true;
    return res;
  }
  if (res.urls && (res.htmlmeta || res.bbox || res.tsv)) {
    res.error = "Command Line Error: '-urls' is not supported with HTML or TSV output\n";
    res.errorExitCode = 99;
    res.earlyErrorIgnoreQuiet = true;
    return res;
  }
  if (invalidRemoveHyphens && !res.help && !res.version && !res.listenc) {
    res.error = "Command Line Error: Invalid '-remove-hyphens' value\n";
    res.errorExitCode = 99;
    return res;
  }

  if (positional.length > 2) {
    res.error = "Usage: pdftotext [options] [PDF-file [text-file]]\n";
    res.errorExitCode = 99;
    return res;
  }
  res.inputFile = positional[0] ?? "-";
  if (positional[1] !== undefined) {
    res.outputFile = positional[1];
  } else if (res.inputFile === "-") {
    res.outputFile = "-";
  } else {
    const ext = res.bbox || res.htmlmeta ? ".html" : res.tsv ? ".tsv" : ".txt";
    const stem = res.inputFile.toLowerCase().endsWith(".pdf")
      ? res.inputFile.slice(0, -4)
      : res.inputFile;
    res.outputFile = stem + ext;
  }
  return res;
}



function filterExtractedPageByCrop(
  extracted: PdfExtractedPage,
  args: ParsedArgs,
  pageCropBoxPt?: readonly [number, number, number, number]
): PdfExtractedPage {
  if (
    args.cropX === undefined &&
    args.cropY === undefined &&
    args.cropW === undefined &&
    args.cropH === undefined &&
    pageCropBoxPt === undefined
  ) {
    return extracted;
  }
  const scale = args.resolution / 72;
  const cbX0 = pageCropBoxPt ? Math.min(pageCropBoxPt[0], pageCropBoxPt[2]) : 0;
  const cbY0 = pageCropBoxPt ? Math.min(pageCropBoxPt[1], pageCropBoxPt[3]) : 0;
  const cbX1 = pageCropBoxPt ? Math.max(pageCropBoxPt[0], pageCropBoxPt[2]) : extracted.width;
  const cbY1 = pageCropBoxPt ? Math.max(pageCropBoxPt[1], pageCropBoxPt[3]) : extracted.height;

  const minX = cbX0 + (args.cropX ?? 0) / scale;
  const minTopY = (extracted.height - cbY1) + (args.cropY ?? 0) / scale;
  const maxX =
    args.cropW !== undefined && args.cropW > 0 ? minX + args.cropW / scale : cbX1;
  const maxTopY =
    args.cropH !== undefined && args.cropH > 0
      ? minTopY + args.cropH / scale
      : extracted.height - cbY0;

  const filterWords = (words: readonly PdfTextWord[]): PdfTextWord[] =>
    words
      .filter((w) => {
        const topY = extracted.height - w.bbox[3];
        const bottomY = extracted.height - w.bbox[1];
        const cx = (w.bbox[0] + w.bbox[2]) / 2;
        const cy = (topY + bottomY) / 2;
        return cx >= minX && cx <= maxX && cy >= minTopY && cy <= maxTopY;
      })
      .map((w) =>
        pageCropBoxPt
          ? {
              ...w,
              bbox: [
                w.bbox[0] - cbX0,
                w.bbox[1] - cbY0,
                w.bbox[2] - cbX0,
                w.bbox[3] - cbY0
              ] as const
            }
          : w
      );

  const blocks: PdfTextBlock[] = [];
  for (const b of extracted.blocks) {
    const lines: PdfTextLine[] = [];
    for (const l of b.lines) {
      const words = filterWords(l.words);
      if (words.length > 0) {
        const lineBbox: readonly [number, number, number, number] = [
          Math.min(...words.map((w) => w.bbox[0])),
          Math.min(...words.map((w) => w.bbox[1])),
          Math.max(...words.map((w) => w.bbox[2])),
          Math.max(...words.map((w) => w.bbox[3]))
        ];
        lines.push({
          ...l,
          bbox: lineBbox,
          words,
          text: words.map((w) => w.text).join(" ")
        });
      }
    }
    if (lines.length > 0) {
      const blockBbox: readonly [number, number, number, number] = [
        Math.min(...lines.map((l) => l.bbox[0])),
        Math.min(...lines.map((l) => l.bbox[1])),
        Math.max(...lines.map((l) => l.bbox[2])),
        Math.max(...lines.map((l) => l.bbox[3]))
      ];
      blocks.push({
        ...b,
        bbox: blockBbox,
        lines,
        text: lines.map((l) => l.text).join("\n")
      });
    }
  }

  return {
    ...extracted,
    width: pageCropBoxPt ? Math.max(1, cbX1 - cbX0) : extracted.width,
    height: pageCropBoxPt ? Math.max(1, cbY1 - cbY0) : extracted.height,
    blocks
  };
}

function countWords(page: PdfExtractedPage): number {
  let count = 0;
  for (const b of page.blocks) {
    for (const l of b.lines) {
      count += l.words.length;
    }
  }
  return count;
}

function renderBboxHtml(
  doc: PdfDocument,
  pages: readonly { pageNumber: number; extracted: PdfExtractedPage; reportedWidth: number; reportedHeight: number }[],
  args: ParsedArgs
): { html: string; emptyPageWarning: boolean } {
  const scale = args.resolution / 72;
  let emptyPageWarning = false;

  let html =
    '<!DOCTYPE html PUBLIC "-//W3C//DTD XHTML 1.0 Transitional//EN" "http://www.w3.org/TR/xhtml1/DTD/xhtml1-transitional.dtd"><html xmlns="http://www.w3.org/1999/xhtml">\n<head>\n';
  html += textHtmlMetadata(key => doc.cos.getInfoString(key));
  html += "</head>\n<body>\n<doc>\n";

  for (const { extracted, reportedWidth, reportedHeight } of pages) {
    html += `  <page width="${reportedWidth.toFixed(6)}" height="${reportedHeight.toFixed(6)}">\n`;
    if (countWords(extracted) === 0 && !args.bboxLayout) {
      emptyPageWarning = true;
    }
    let previousFlow: number | undefined;
    let flowOpen = false;
    for (const [index, block] of extracted.blocks.entries()) {
      const flow = args.raw ? index : block.flowIndex ?? index;
      if (args.bboxLayout && (!flowOpen || flow !== previousFlow)) {
        if (flowOpen) html += "    </flow>\n";
        html += "    <flow>\n";
        flowOpen = true;
      }
      previousFlow = flow;
      const bxMin = (block.bbox[0] * scale).toFixed(6);
      const byMin = ((extracted.height - block.bbox[3]) * scale).toFixed(6);
      const bxMax = (block.bbox[2] * scale).toFixed(6);
      const byMax = ((extracted.height - block.bbox[1]) * scale).toFixed(6);
      if (args.bboxLayout) html += `      <block xMin="${bxMin}" yMin="${byMin}" xMax="${bxMax}" yMax="${byMax}">\n`;
      for (const line of block.lines) {
        const lxMin = (line.bbox[0] * scale).toFixed(6);
        const lyMin = ((extracted.height - line.bbox[3]) * scale).toFixed(6);
        const lxMax = (line.bbox[2] * scale).toFixed(6);
        const lyMax = ((extracted.height - line.bbox[1]) * scale).toFixed(6);
        if (args.bboxLayout) html += `        <line xMin="${lxMin}" yMin="${lyMin}" xMax="${lxMax}" yMax="${lyMax}">\n`;
        for (const word of line.words) {
          const wxMin = (word.bbox[0] * scale).toFixed(6);
          const wyMin = ((extracted.height - word.bbox[3]) * scale).toFixed(6);
          const wxMax = (word.bbox[2] * scale).toFixed(6);
          const wyMax = ((extracted.height - word.bbox[1]) * scale).toFixed(6);
          html += `          <word xMin="${wxMin}" yMin="${wyMin}" xMax="${wxMax}" yMax="${wyMax}">${escapeXml(word.text)}</word>\n`;
        }
        if (args.bboxLayout) html += "        </line>\n";
      }
      if (args.bboxLayout) html += "      </block>\n";
    }
    if (flowOpen) html += "    </flow>\n";
    html += "  </page>\n";
  }

  html += "</doc>\n</body>\n</html>\n";
  return { html, emptyPageWarning };
}

function renderTsv(
  pages: readonly { pageNumber: number; extracted: PdfExtractedPage; reportedWidth: number; reportedHeight: number }[],
  args: ParsedArgs
): string {
  const scale = args.resolution / 72;
  const rows: string[] = [
    "level\tpage_num\tpar_num\tblock_num\tline_num\tword_num\tleft\ttop\twidth\theight\tconf\ttext"
  ];

  for (const { pageNumber, extracted, reportedWidth, reportedHeight } of pages) {
    rows.push(
      `1\t${pageNumber}\t0\t0\t0\t0\t0.000000\t0.000000\t${reportedWidth.toFixed(6)}\t${reportedHeight.toFixed(6)}\t-1\t###PAGE###`
    );
    if (args.raw) continue;
    let previousFlow: number | undefined, flowIndex = -1, blockIdx = 0;
    extracted.blocks.forEach((block, index) => {
      const flow = block.flowIndex ?? index;
      if (flow !== previousFlow) { flowIndex++; blockIdx = 0; }
      previousFlow = flow;
      const bLeft = (block.bbox[0] * scale).toFixed(6);
      const bTop = ((extracted.height - block.bbox[3]) * scale).toFixed(6);
      const bWidth = ((block.bbox[2] - block.bbox[0]) * scale).toFixed(6);
      const bHeight = ((block.bbox[3] - block.bbox[1]) * scale).toFixed(6);
      rows.push(
        `3\t${pageNumber}\t${flowIndex}\t${blockIdx}\t0\t0\t${bLeft}\t${bTop}\t${bWidth}\t${bHeight}\t-1\t###FLOW###`
      );
      block.lines.forEach((line, lineIdx) => {
        const lLeft = (line.bbox[0] * scale).toFixed(6);
        const lTop = ((extracted.height - line.bbox[3]) * scale).toFixed(6);
        const lWidth = ((line.bbox[2] - line.bbox[0]) * scale).toFixed(6);
        const lHeight = ((line.bbox[3] - line.bbox[1]) * scale).toFixed(6);
        rows.push(
          `4\t${pageNumber}\t${flowIndex}\t${blockIdx}\t${lineIdx}\t0\t${lLeft}\t${lTop}\t${lWidth}\t${lHeight}\t-1\t###LINE###`
        );
        line.words.forEach((word, wordIdx) => {
          const wLeft = (word.bbox[0] * scale).toFixed(2);
          const wTop = ((extracted.height - word.bbox[3]) * scale).toFixed(2);
          const wWidth = ((word.bbox[2] - word.bbox[0]) * scale).toFixed(2);
          const wHeight = ((word.bbox[3] - word.bbox[1]) * scale).toFixed(2);
          rows.push(
            `5\t${pageNumber}\t${flowIndex}\t${blockIdx}\t${lineIdx}\t${wordIdx}\t${wLeft}\t${wTop}\t${wWidth}\t${wHeight}\t100\t${word.text}`
          );
        });
      });
      blockIdx++;
    });
  }

  return rows.join("\n") + "\n";
}

function* extractPdfToTextBytesSteps(bytes: Uint8Array,
argv: readonly string[] = []): Generator<void, PdftotextCliResult> {
  const args = parseArgs(argv);
  const stderrParts: string[] = [];
  // Invalid -eol prints direct stderr and continues default platform EOL, even with -q
  if (args.invalidEolWarning) {
    stderrParts.push("Bad '-eol' value on command line\n");
  }
  if (args.error) {
    return {
      exitCode: args.errorExitCode ?? 99,
      output: "",
      stderr:
        args.quiet && !args.earlyErrorIgnoreQuiet
          ? stderrParts.join("")
          : stderrParts.join("") + args.error,
      outputPath: args.outputFile ?? "-"
    };
  }
  if (args.listenc) {
    return {
      exitCode: 0,
      output: `Available encodings are:\n${[...SUPPORTED_ENCODINGS].join("\n")}\n`,
      stderr: stderrParts.join(""),
      outputPath: "-"
    };
  }
  if (args.version) {
    return {
      exitCode: 0,
      output: "pdftotext version 26.09.90 (@poe-code/pdf-ast)\n",
      stderr: stderrParts.join(""),
      outputPath: "-"
    };
  }
  if (args.help) {
    return {
      exitCode: 0,
      output:
        "Usage: pdftotext [options] [PDF-file [text-file]]\n  -f <int>          : first page to convert\n  -l <int>          : last page to convert\n  -r <fp>           : resolution, in DPI (default is 72)\n  -x <int>          : x-coordinate of the crop area top left corner\n  -y <int>          : y-coordinate of the crop area top left corner\n  -W <int>          : width of crop area in pixels\n  -H <int>          : height of crop area in pixels\n  -layout           : maintain original physical layout\n  -raw              : keep strings in content stream order\n  -bbox             : output bounding box for each word and page size to html\n  -bbox-layout      : like -bbox but with extra layout bounding box data\n  -tsv              : output bounding box for each word and page size to tsv\n  -htmlmeta         : generate a simple HTML file, including the meta information\n  -nopgbrk          : don't insert page breaks between pages\n  -eol <string>     : output end-of-line convention (unix, dos, or mac)\n  -upw <string>     : user password\n  -opw <string>     : owner password\n",
      stderr: stderrParts.join(""),
      outputPath: "-"
    };
  }

  if (bytes.byteLength === 0) {
    return {
      exitCode: 1,
      output: "",
      stderr: args.quiet ? "" : stderrParts.join("") + "Syntax Error: Document stream is empty\n",
      outputPath: args.outputFile ?? "-"
    };
  }

  let doc: PdfDocument | undefined;
  try {
    for (const [owner, password] of [[true, args.opw], [false, args.upw ?? ""]] as const) {
      if (password === undefined) continue;
      try { doc = PdfDocument.load(bytes, { password }); }
      catch (error) { if (error instanceof PdfPasswordError) continue; throw error; }
      const info = doc.cos.encryption ? getPdfEncryptionInfo(doc.cos.encryption) : undefined;
      if (!info || (owner ? info.ownerPasswordMatched : info.userPasswordMatched)) break;
      doc = undefined;
    }
    if (!doc) return {
      exitCode: 1,
      output: "",
      stderr: args.quiet ? "" : stderrParts.join("") + "Command Line Error: Incorrect password\n",
      outputPath: args.outputFile ?? "-"
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    const lowerMsg = msg.toLowerCase();
    const errText =
      lowerMsg.includes("password") || lowerMsg.includes("encrypted")
      ? "Command Line Error: Incorrect password\n"
      : `Syntax Error: ${msg}\n`;
    return {
      exitCode: 1,
      output: "",
      stderr: args.quiet ? "" : stderrParts.join("") + errText,
      outputPath: args.outputFile ?? "-"
    };
  }

  const pageCount = doc.getPageCount();
  const firstPage = args.firstPage < 1 ? 1 : args.firstPage;
  const lastPage =
    !args.lastPageExplicit || args.lastPage === 0 || args.lastPage > pageCount
      ? pageCount
      : args.lastPage;

  if (firstPage > pageCount || firstPage > lastPage) {
    return {
      exitCode: 99,
      output: "",
      stderr: args.quiet
        ? ""
        : stderrParts.join("") +
          `Command Line Error: Wrong page range given: the first page (${firstPage}) can not be after the last page (${lastPage}).\n`,
      outputPath: args.outputFile ?? "-"
    };
  }

  const mode = args.raw ? "raw" : args.layout ? "layout" : "logical";
  const pages: Array<{ pageNumber: number; extracted: PdfExtractedPage; reportedWidth: number; reportedHeight: number }> = [];
  for (let p = firstPage; p <= lastPage; p++) {
    yield;
    const page = doc.getPage(p - 1);
    let pageCropBoxPt: [number, number, number, number] | undefined;
    if (args.cropbox && (args.bbox || args.tsv)) {
      let cur: PdfCosDict | undefined = page.pageDict;
      const visited = new Set<PdfCosDict>();
      while (cur && !visited.has(cur)) {
    yield;
        visited.add(cur);
        const cb = doc.cos.resolveArray(dictGet(cur, "CropBox"));
        if (cb && cb.items.length >= 4) {
          const nums = cb.items.slice(0, 4).map(it => {
            const r = doc.cos.resolve(it);
            return r?.kind === "number" ? r.value : 0;
          });
          pageCropBoxPt = [nums[0]!, nums[1]!, nums[2]!, nums[3]!];
          break;
        }
        cur = doc.cos.resolveDict(dictGet(cur, "Parent"));
      }
    }
    const geometry = textPageGeometry(page.getMediaBox(), page.getRotation(), pageCropBoxPt);
    const rawExtracted = page.extractPage({
      pageBounds: args.bbox || args.tsv ? geometry.pageBounds : ordinaryTextBounds(geometry, args),
      textTransform: geometry.textTransform,
      splitReversedGlyphs: args.bbox || args.tsv,
      mode,
      rejoinHyphens: mode === "logical" && args.removeHyphens,
      discardDiagonal: args.nodiag,
      clipText: args.clip,
      colSpacing: args.colspacing,
      fixedPitch: args.fixed,
      lineSpacing: args.linespacing
    });
    const extracted = { ...rawExtracted, width: geometry.width, height: geometry.height };
    pages.push({
      pageNumber: p,
      reportedWidth: geometry.reportedWidth,
      reportedHeight: geometry.reportedHeight,
      extracted: args.bbox || args.tsv ? filterExtractedPageByCrop(extracted, args,
        pageCropBoxPt ? [0, 0, geometry.width, geometry.height] : undefined) : extracted
    });
  }

  if (args.bbox) {
    const { html, emptyPageWarning } = renderBboxHtml(doc, pages, args);
    if (emptyPageWarning && !args.quiet) {
      stderrParts.push("no word list\n");
    }
    return {
      exitCode: 0,
      output: html,
      stderr: stderrParts.join(""),
      outputPath: args.outputFile ?? "-"
    };
  }

  if (args.tsv) {
    const tsvText = renderTsv(pages, args);
    if (args.htmlmeta) {
      let html =
        '<!DOCTYPE html PUBLIC "-//W3C//DTD XHTML 1.0 Transitional//EN" "http://www.w3.org/TR/xhtml1/DTD/xhtml1-transitional.dtd"><html xmlns="http://www.w3.org/1999/xhtml">\n<head>\n';
      html += textHtmlMetadata(key => doc.cos.getInfoString(key));
      html += `</head>\n<body>\n<pre>\n${escapeXml(tsvText)}</pre>\n</body>\n</html>\n`;
      return {
        exitCode: 0,
        output: html,
        stderr: stderrParts.join(""),
        outputPath: args.outputFile ?? "-"
      };
    }
    return {
      exitCode: 0,
      output: tsvText,
      stderr: stderrParts.join(""),
      outputPath: args.outputFile ?? "-"
    };
  }

  const eolChar = args.eol === "dos" ? "\r\n" : args.eol === "mac" ? "\r" : "\n";
  let textOut = "";
  for (const { pageNumber, extracted } of pages) {
    yield;
    let pageText = formatExtractedPageText(extracted, {
      mode,
      rejoinHyphens: mode === "logical" && args.removeHyphens,
      colSpacing: args.colspacing,
      fixedPitch: args.fixed,
      lineSpacing: args.linespacing
    });
    if (args.urls) {
      const annots = extractPageAnnotations(doc.cos, doc.getPage(pageNumber - 1).pageDict);
      const uris: string[] = [];
      for (const ann of annots) {
    yield;
        if (ann.uri && !pageText.includes(ann.uri) && !uris.includes(ann.uri)) {
          uris.push(ann.uri);
        }
      }
      if (uris.length > 0) {
        if (pageText.length > 0 && !pageText.endsWith("\n")) {
          pageText += "\n";
        }
        pageText += uris.join("\n") + "\n";
      }
    }
    if (eolChar !== "\n") {
      pageText = pageText.replaceAll("\n", eolChar);
    }
    if (mode !== "raw" && pageText.length > 0 && !pageText.endsWith(eolChar)) {
      pageText += eolChar;
    }
    if (mode === "logical" && pageText.length > 0) {
      pageText += eolChar;
    }
    if (!args.nopgbrk) {
      pageText += "\f";
    }
    textOut += pageText;
  }

  if (args.htmlmeta) {
    let html =
      '<!DOCTYPE html PUBLIC "-//W3C//DTD XHTML 1.0 Transitional//EN" "http://www.w3.org/TR/xhtml1/DTD/xhtml1-transitional.dtd"><html xmlns="http://www.w3.org/1999/xhtml">\n<head>\n';
    html += textHtmlMetadata(key => doc.cos.getInfoString(key));
    html += `</head>\n<body>\n<pre>\n${escapeXml(textOut)}</pre>\n</body>\n</html>\n`;
    textOut = html;
  }

  return {
    exitCode: 0,
    output: applyPopplerOutputEncoding(textOut, args.encoding),
    stderr: stderrParts.join(""),
    outputPath: args.outputFile ?? "-"
  };
}

export function extractPdfToTextBytes(bytes: Uint8Array,
argv: readonly string[] = []): PdftotextCliResult {
  const steps = extractPdfToTextBytesSteps(bytes, argv);
  for (;;) {
    const step = steps.next();
    if (step.done) return step.value;
  }
}

function* extractPdfToTextBytesCooperativelySteps(bytes: Uint8Array, argv: readonly string[] = [], signal?: AbortSignal): Generator<void, PdftotextCliResult, void> {
    const steps = extractPdfToTextBytesSteps(bytes, argv);
    try {
        for (;;) {
            yield;
            const step = steps.next();
            if (step.done)
                return step.value;
        }
    }
    finally {
        steps.return({ exitCode: 1, output: "", stderr: "", outputPath: "-" });
    }
}

function* runPdftotextCliSteps(argv: readonly string[], files: ReadonlyMap<string, Uint8Array>, stdinBytes: Uint8Array = new Uint8Array(0), signal?: AbortSignal): Generator<void, PdftotextCliResult, void> {
    const args = parseArgs(argv);
    if (args.error || args.listenc || args.version || args.help) {
        return (yield* extractPdfToTextBytesCooperativelySteps(new Uint8Array(0), argv, signal));
    }
    const target = args.inputFile ?? "-";
    if (target === "-") {
        return (yield* extractPdfToTextBytesCooperativelySteps(stdinBytes, argv, signal));
    }
    const fileBytes = files.get(target);
    if (!fileBytes) {
        return {
            exitCode: 1,
            output: "",
            stderr: args.quiet
                ? ""
                : `I/O Error: Couldn't open file '${target}': No such file or directory.\n`,
      outputPath: args.outputFile ?? "-"
    };
  }
  return (yield* extractPdfToTextBytesCooperativelySteps(fileBytes, argv, signal));
}
export async function runPdftotextCli(argv: readonly string[], files: ReadonlyMap<string, Uint8Array>, stdinBytes: Uint8Array = new Uint8Array(0), signal?: AbortSignal): Promise<PdftotextCliResult> {
    return drainSteps(runPdftotextCliSteps(argv, files, stdinBytes, signal), signal);
}

function usesRetainedText(parsed: ParsedArgs): boolean {
  return !parsed.error && !parsed.listenc && !parsed.version && !parsed.help;
}

export async function pdftotext(context: CommandContext): Promise<{ exitCode: number }> {
  const invocation = createOutputOperation(context, { write: async () => {} });
  try {
    const carrier = getCommandArguments(context);
    const argv = [...carrier.args];
    const parsed = parseArgs(argv);

    if (parsed.error || parsed.listenc || parsed.version || parsed.help) {
      const res = await drainSteps(extractPdfToTextBytesCooperativelySteps(new Uint8Array(0), argv, invocation.signal), invocation.signal);
      if (res.stderr) {
        await writeBytes(context.stderr, new TextEncoder().encode(res.stderr), invocation.signal);
      }
      if (res.output) {
        const stdout = invocation.child(context.stdout);
        await writeBytes(stdout.output, new TextEncoder().encode(res.output), invocation.signal);
      }
      return { exitCode: res.exitCode };
    }

    const stdout = invocation.child(context.stdout);
    return await executeRetainedText(context, parsed, stdout.output, parsed.outputFile === "-" ? stdout.signal : invocation.signal);
  } finally {
    await invocation.close();
  }
}

export function createPdftotextCommand(options: PdftotextCommandOptions = {}): CommandDefinition {
  const maxInputBytes = InputByteBudget.limit(options.limits?.maxInputBytes);
  return Object.freeze({
    name: "pdftotext",
    runtimeIdentity: commandRuntimeIdentity,
    description: "Extract PDF text, layout, XHTML bounding boxes, and TSV via @poe-code/pdf-ast",
    async execute(context: CommandContext) {
      const parsed = parseArgs(getCommandArguments(context).args);
      if (usesRetainedText(parsed)) {
        const invocation = createOutputOperation(context, { write: async () => {} });
        try {
          const stdout = invocation.child(context.stdout);
          return await executeRetainedText(context, parsed, stdout.output, parsed.outputFile === "-" ? stdout.signal : invocation.signal, maxInputBytes);
        }
        finally { await invocation.close(); }
      }
      return new InputByteBudget(maxInputBytes).run(context, pdftotext);
    }
  });
}

export const pdftotextCommand: CommandDefinition = createPdftotextCommand();

function* runPdftohtmlCliSteps(argv: readonly string[], files: Map<string, Uint8Array>, signal?: AbortSignal): Generator<void, {
    exitCode: number;
    stdout: string;
    stderr: string;
}, void> {
    let cooperativeWork = 63;
    const parsed = parseHtmlArguments(argv, files.has("-"));
    if ("exitCode" in parsed) return parsed;
    const { inputPath, outPath, imageDirectory, imageBase, noRoundCoord, xmlMode, stdoutOutput, ignoreImages, dataUrls, firstPage, lastPage, zoom, imageFmt, encoding } = parsed;
    const charset = encoding === "Latin1" ? "ISO-8859-1" : encoding === "UTF-16" ? "UTF-16BE" : encoding === "ASCII7" ? "UTF-8" : encoding;
    const pdfBytes = files.get(inputPath);
    if (!pdfBytes) {
        return { exitCode: 1, stdout: "", stderr: `I/O Error: Couldn't open file '${inputPath}'\n` };
    }
    let doc: PdfDocument | undefined, authenticatedOwner = false;
    try {
        for (const [owner, password] of [[true, parsed.ownerPassword], [false, parsed.userPassword ?? ""]] as const) {
            if (password === undefined) continue;
            try { doc = PdfDocument.load(pdfBytes, { password }); }
            catch (error) { if (error instanceof PdfPasswordError) continue; throw error; }
            const info = doc.cos.encryption ? getPdfEncryptionInfo(doc.cos.encryption) : undefined;
            if (!info || (owner ? info.ownerPasswordMatched : info.userPasswordMatched)) {
                authenticatedOwner = owner;
                break;
            }
            doc = undefined;
        }
    }
    catch (err) {
        return { exitCode: 1, stdout: "", stderr: `PDF Error: ${(err as Error).message}\n` };
    }
    if (!doc) return { exitCode: 1, stdout: "", stderr: "Command Line Error: Incorrect password\n" };
    if (!parsed.nodrm && doc.cos.encryption && !doc.cos.encryption.permissions.copy && !authenticatedOwner) {
        return { exitCode: 1, stdout: "", stderr: "Permission Error: Copying of text from this document is not allowed.\n" };
    }
    const totalPages = Math.max(1, doc.pageCount);
    const endPage = lastPage > 0 ? Math.min(totalPages, lastPage) : totalPages;
    if (firstPage > totalPages || (lastPage > 0 && firstPage > endPage)) {
        return {
            exitCode: 99,
            stdout: "",
            stderr: `Command Line Error: Wrong page range given: the first page (${firstPage}) can not be after the last page (${endPage}).\n`
        };
    }
    interface OutlineItem {
        readonly title: string;
        readonly pageNumber: number | undefined;
        readonly children: OutlineItem[];
    }
    const pageRefToNum = new Map<number, number>();
    for (let i = 0; i < doc.pageCount; i++) {
        yield;
        pageRefToNum.set(doc.getPage(i).ref.objectNumber, i + 1);
    }
    const resolveOutlineDestPage = (itemDict: PdfCosDict): number | undefined => {
        const idx = resolveDestinationPageIndex(doc, dictGet(itemDict, "Dest") ?? dictGet(itemDict, "A"));
        return idx !== undefined ? idx + 1 : undefined;
    };
    const collectOutlines = (firstNode: import("@poe-code/pdf-ast").PdfCosNode | undefined, visited = new Set<number>()): OutlineItem[] => {
        const items: OutlineItem[] = [];
        let cur = firstNode;
        while (cur) {
            if (cur.kind === "ref") {
                if (visited.has(cur.objectNumber))
                    break;
                visited.add(cur.objectNumber);
            }
            const dict = doc.cos.resolveDict(cur);
            if (!dict)
                break;
            const tNode = doc.cos.resolve(dictGet(dict, "Title"));
            const title = tNode?.kind === "string" ? decodePdfString(tNode) : "";
            const pageNumber = resolveOutlineDestPage(dict);
            const children = collectOutlines(dictGet(dict, "First"), visited);
            if (title.length > 0) {
                items.push({ title, pageNumber, children });
            }
            cur = dictGet(dict, "Next");
        }
        return items;
    };
    const catalog = doc.cos.resolveDict(doc.cos.rootRef);
    const outlinesRoot = catalog ? doc.cos.resolveDict(dictGet(catalog, "Outlines")) : undefined;
    const outlineTree = outlinesRoot ? collectOutlines(dictGet(outlinesRoot, "First")) : [];
    let outputText = "";
    if (xmlMode) {
        const fontSpecIdByKey = new Map<string, number>();
        const lines = [
            `<?xml version="1.0" encoding="${charset}"?>`,
            `<!DOCTYPE pdf2xml SYSTEM "pdf2xml.dtd">`,
            `<pdf2xml producer="@poe-code/pdf-ast" version="24.08.0">`
        ];
        for (let p = firstPage; p <= endPage; p++) {
            yield;
            const page = doc.getPage(p - 1);
            const geometry = textPageGeometry(page.getMediaBox(), page.getRotation());
            const { width, height, textTransform, pageBounds } = geometry;
            const extracted = page.extractPage({ textTransform, pageBounds, mode: "logical", preserveSpaces: true, discardInvisible: !parsed.hidden, wordBreakThreshold: parsed.wordBreakThreshold });
            const annots = extractPageAnnotations(doc.cos, page.pageDict).map(annotation => {
                const [a, b, c, d, e, f] = textTransform, [x0, y0, x1, y1] = annotation.rect;
                return { ...annotation, uri: htmlLinkUri(annotation, parsed.convertPdfLinks), rect: [a * x0 + c * y0 + e, b * x0 + d * y0 + f, a * x1 + c * y1 + e, b * x1 + d * y1 + f] as const };
            });
            const pageImages = ignoreImages ? [] : (yield* extractDocumentImagesSteps(doc.cos, { firstPage: p, lastPage: p, signal: signal }));
            const fontKeyToBaseFont = new Map<string, string>();
            const resDict = page.getResourcesDict();
            const fontSubDict = resDict ? doc.cos.resolveDict(dictGet(resDict, "Font")) : undefined;
            if (fontSubDict) {
                for (const entry of fontSubDict.entries) {
                    if (++cooperativeWork % 64 === 0)
                        yield;
                    const fDict = doc.cos.resolveDict(entry.value);
                    const bfNode = fDict ? doc.cos.resolve(dictGet(fDict, "BaseFont") ?? dictGet(fDict, "Name")) : undefined;
                    if (bfNode?.kind === "name") {
                        fontKeyToBaseFont.set(entry.key.decoded, bfNode.decoded);
                    }
                    else if (bfNode?.kind === "string") {
                        fontKeyToBaseFont.set(entry.key.decoded, decodePdfString(bfNode));
                    }
                }
            }
            const fontSpecLines: string[] = [];
            lines.push(`  <page number="${p}" position="absolute" top="0" left="0" height="${Math.trunc(height * zoom)}" width="${Math.trunc(width * zoom)}">`);
            const imageLines: string[] = [];
            for (let imgIdx = 0; imgIdx < pageImages.length; imgIdx++) {
                yield;
                const img = pageImages[imgIdx]!;
                const imgBytes = imageFmt === "jpg" ? (yield* encodeJpegSteps(img.bitmap)) : (yield* encodePngSteps(img.bitmap));
                const imgFile = `${imageBase}-${p}_${imgIdx + 1}.${imageFmt}`;
                if (!dataUrls) {
                    files.set(imageDirectory + imgFile, imgBytes);
                }
                const mime = imageFmt === "jpg" ? "image/jpeg" : "image/png";
                const src = dataUrls ? `data:${mime};base64,${encodeBase64(imgBytes)}` : escapeHtmlXml(imgFile);
                const bounds = htmlImageGeometry(img.matrix, geometry, zoom);
                imageLines.push(`    <image top="${bounds.top}" left="${bounds.left}" width="${bounds.width}" height="${bounds.height}" src="${src}"/>`);
            }
            const textLines: string[] = [];
            for (const block of extracted.blocks) {
                if (++cooperativeWork % 64 === 0)
                    yield;
                for (const line of block.lines) for (const run of htmlTextRuns(line, annots, true)) {
                    if (++cooperativeWork % 64 === 0)
                        yield;
                    const [x0, y0, x1, y1] = run.bbox;
                    const top = noRoundCoord ? ((height - y1) * zoom).toFixed(6) : Math.max(0, Math.round((height - y1) * zoom));
                    const left = noRoundCoord ? (x0 * zoom).toFixed(6) : Math.max(0, Math.round(x0 * zoom));
                    const w = noRoundCoord ? ((x1 - x0) * zoom).toFixed(6) : Math.max(1, Math.round((x1 - x0) * zoom));
                    const h = noRoundCoord ? ((y1 - y0) * zoom).toFixed(6) : Math.max(1, Math.round((y1 - y0) * zoom));
                    const rawFontName = run.fontName;
                    const fullFamily = fontKeyToBaseFont.get(rawFontName) ?? rawFontName;
                    let family = fullFamily;
                    if (!parsed.fontFullName) {
                        for (const suffix of ["-Regular", "-Bold", "-BoldOblique", "-BoldItalic", "-Oblique", "-Italic", "-Roman"]) {
                            const position = family.lastIndexOf(suffix);
                            if (position >= 0) { family = family.slice(0, position); break; }
                        }
                    }
                    const rawFontSize = run.fontSize;
                    const scaledSize = Math.max(1, Math.round(Math.abs(rawFontSize) * zoom));
                    const color = "#" + [run.color.r, run.color.g, run.color.b].map(value => Math.max(0, Math.min(255, Math.round(value * 255))).toString(16).padStart(2, "0")).join("");
                    const specKey = `${fullFamily}:${scaledSize}${color}`;
                    let specId = fontSpecIdByKey.get(specKey);
                    if (specId === undefined) {
                        specId = fontSpecIdByKey.size;
                        fontSpecIdByKey.set(specKey, specId);
                        fontSpecLines.push(`    <fontspec id="${specId}" size="${scaledSize}" family="${escapeHtmlXml(family)}" color="${color}"/>`);
                    }
                    let styledText = escapeHtmlXml(run.text);
                    const lowerFam = fullFamily.toLowerCase();
                    if (lowerFam.includes("italic") || lowerFam.includes("oblique")) {
                        styledText = `<i>${styledText}</i>`;
                    }
                    if (lowerFam.includes("bold")) {
                        styledText = `<b>${styledText}</b>`;
                    }
                    const innerXmlText = run.uri
                        ? `<a href="${escapeHtmlXml(run.uri)}">${styledText}</a>`
                        : styledText;
                    textLines.push(`    <text top="${top}" left="${left}" width="${w}" height="${h}" font="${specId}">${innerXmlText}</text>`);
                }
            }
            lines.push(...fontSpecLines, ...imageLines, ...textLines);
            lines.push(`  </page>`);
        }
        if (outlineTree.length > 0) {
            const emitXmlOutline = (items: readonly OutlineItem[], indent: string): void => {
                lines.push(`${indent}<outline>`);
                for (const it of items) {
                    lines.push(`${indent}  <item${it.pageNumber === undefined ? "" : ` page="${it.pageNumber}"`}>${escapeHtmlXml(it.title)}</item>`);
                    if (it.children.length > 0) {
                        emitXmlOutline(it.children, `${indent}  `);
                    }
                }
                lines.push(`${indent}</outline>`);
            };
            emitXmlOutline(outlineTree, "  ");
        }
        lines.push(`</pdf2xml>`);
        outputText = lines.join("\n") + "\n";
    }
    else {
        const meta = doc.getMetadata();
        const title = escapeHtmlXml(meta.title ?? inputPath);
        let metadata = `<title>${title}</title>\n<meta http-equiv="Content-Type" content="text/html; charset=${charset}"/>\n<meta name="generator" content="pdftohtml 0.36"/>\n`;
        for (const key of ["Author", "Keywords", "CreationDate", "Subject"]) {
            const raw = (key === "CreationDate" ? doc.cos.getInfoString("ModDate") ?? doc.cos.getInfoString(key) : doc.cos.getInfoString(key)) ?? "";
            const value = key === "CreationDate" ? htmlCreationDate(raw) : raw;
            if (value) metadata += `<meta name="${key === "CreationDate" ? "date" : key.toLowerCase()}" content="${escapeHtmlXml(value)}"/>\n`;
        }
        const lines = [
            `<!DOCTYPE html>`,
            `<html>`,
            `<head>${metadata}</head>`,
            `<body>`
        ];
        if (parsed.companionPath) {
            files.set(parsed.companionPath, encodeHtmlOutput([...lines, "</body>", "</html>"].join("\n") + "\n", encoding));
        }
        for (let p = firstPage; p <= endPage; p++) {
            yield;
            const page = doc.getPage(p - 1);
            const geometry = textPageGeometry(page.getMediaBox(), page.getRotation());
            const { width, height, textTransform, pageBounds } = geometry;
            const extracted = page.extractPage({ textTransform, pageBounds, mode: parsed.singleDocument ? "logical" : "layout", preserveSpaces: true, preserveMirroredOrder: parsed.singleDocument, discardInvisible: !parsed.hidden, wordBreakThreshold: parsed.wordBreakThreshold });
            const annots = extractPageAnnotations(doc.cos, page.pageDict).map(annotation => {
                const [a, b, c, d, e, f] = textTransform, [x0, y0, x1, y1] = annotation.rect;
                return { ...annotation,
                    uri: annotation.destinationPage === undefined ? htmlLinkUri(annotation, parsed.convertPdfLinks) : htmlPageHref(annotation.destinationPage, firstPage, endPage, parsed.complex && !parsed.noframes ? outPath.slice(0, -5) : undefined),
                    rect: [a * x0 + c * y0 + e, b * x0 + d * y0 + f, a * x1 + c * y1 + e, b * x1 + d * y1 + f] as const };
            });
            const pageImages = ignoreImages || parsed.singleDocument ? [] : (yield* extractDocumentImagesSteps(doc.cos, { firstPage: p, lastPage: p, signal: signal }));
            lines.push(!parsed.singleDocument ? `<a name=${p}></a><a id="page${p}"></a>` : `<a name=${p}></a><a id="page${p}"></a>\n<div class="page" id="page${p}-div" style="position:relative;width:${Math.trunc(width * zoom)}px;height:${Math.trunc(height * zoom)}px;">`);
            const fontStyles = new Map<string, number>(), fontRules: string[] = [];
            const stylePosition = lines.length;
            if (parsed.singleDocument && !ignoreImages) {
                const bitmap = yield* renderDisplayListToBitmapSteps(page.getDisplayList(), { scale: zoom, hideText: true });
                const bytes = imageFmt === "jpg" ? yield* encodeJpegSteps(bitmap) : yield* encodePngSteps(bitmap);
                const name = `${imageBase}${String(p).padStart(3, "0")}.${imageFmt}`;
                if (!dataUrls) files.set(imageDirectory + name, bytes);
                const src = dataUrls ? `data:image/${imageFmt === "jpg" ? "jpeg" : "png"};base64,${encodeBase64(bytes)}` : escapeHtmlXml(name);
                lines.push(`  <img src="${src}" width="${Math.round(width * zoom)}" height="${Math.round(height * zoom)}" style="position:absolute;left:0px;top:0px;"/>`);
            }
            for (let imgIdx = 0; imgIdx < pageImages.length; imgIdx++) {
                yield;
                const img = pageImages[imgIdx]!;
                const imgBytes = imageFmt === "jpg" ? (yield* encodeJpegSteps(img.bitmap)) : (yield* encodePngSteps(img.bitmap));
                const imgFile = `${imageBase}-${p}_${imgIdx + 1}.${imageFmt}`;
                if (!dataUrls) {
                    files.set(imageDirectory + imgFile, imgBytes);
                }
                const mime = imageFmt === "jpg" ? "image/jpeg" : "image/png";
                const src = dataUrls
                    ? `data:${mime};base64,${encodeBase64(imgBytes)}`
                    : escapeHtmlXml(imgFile);
                const bounds = htmlImageGeometry(img.matrix, geometry, zoom);
                lines.push(`  <img src="${src}" width="${bounds.width}" height="${bounds.height}"${parsed.singleDocument ? ` style="${bounds.style}"` : ""}/>`);
            }
            let previous: { bbox: import("@poe-code/pdf-ast").PdfRect; id: number; output: number; lineHeight: number | undefined; lineNumber: number; transformed: boolean } | undefined;
            let lineNumber = 0;
            for (const block of extracted.blocks) {
                if (++cooperativeWork % 64 === 0)
                    yield;
                for (const line of block.lines) {
                    lineNumber++;
                    let flowingText = "", previousSpace = false;
                    for (const run of htmlTextRuns(line, annots, parsed.singleDocument)) {
                        if (++cooperativeWork % 64 === 0)
                            yield;
                        const [x0, y1] = run.htmlAnchor ?? [run.bbox[0], run.bbox[3]];
                        const top = Math.max(0, Math.round((height - y1) * zoom));
                        const left = Math.max(0, Math.round(x0 * zoom));
                        const rawFontName = run.fontName;
                        const cleanFontKey = rawFontName.startsWith("/") ? rawFontName.slice(1) : rawFontName;
                        const resDict = page.getResourcesDict();
                        const fontSubDict = resDict ? doc.cos.resolveDict(dictGet(resDict, "Font")) : undefined;
                        const fDict = fontSubDict ? doc.cos.resolveDict(dictGet(fontSubDict, cleanFontKey)) : undefined;
                        const bfNode = fDict ? doc.cos.resolve(dictGet(fDict, "BaseFont") ?? dictGet(fDict, "Name")) : undefined;
                        const family = bfNode?.kind === "name"
                            ? bfNode.decoded
                            : bfNode?.kind === "string"
                                ? decodePdfString(bfNode)
                                : cleanFontKey;
                        const lowerFont = family.toLowerCase();
                        const separator = run.spaceBefore ? (previousSpace ? "&#160;" : " ") : "";
                        if (run.spaceBefore) previousSpace = true;
                        let styledHtmlText = escapeHtmlXml(run.text);
                        if (!parsed.singleDocument && previousSpace && styledHtmlText.startsWith(" ")) styledHtmlText = "&#160;" + styledHtmlText.slice(1);
                        styledHtmlText = styledHtmlText.replaceAll("  ", " &#160;");
                        if (styledHtmlText) previousSpace = styledHtmlText.endsWith(" ");
                        if (lowerFont.includes("italic") || lowerFont.includes("oblique")) {
                            styledHtmlText = `<i>${styledHtmlText}</i>`;
                        }
                        if (lowerFont.includes("bold")) {
                            styledHtmlText = `<b>${styledHtmlText}</b>`;
                        }
                        const innerText = run.uri
                            ? `<a href="${escapeHtmlXml(run.uri)}">${styledHtmlText}</a>`
                            : styledHtmlText;
                        if (!parsed.singleDocument) flowingText += separator + innerText;
                        else {
                            const size = Math.max(1, Math.round(Math.abs(run.fontSize) * zoom));
                            const rgb = run.color;
                            const color = "#" + [rgb?.r ?? 0, rgb?.g ?? 0, rgb?.b ?? 0].map(value => Math.max(0, Math.min(255, Math.round(value * 255))).toString(16).padStart(2, "0")).join("");
                            const key = `${family}:${size}${color}${run.htmlTransform?.join(",") ?? ""}`;
                            let id = fontStyles.get(key);
                            if (id === undefined) {
                                id = fontStyles.size; fontStyles.set(key, id);
                                let cssFamily = family;
                                for (const suffix of ["-Regular", "-Bold", "-BoldOblique", "-BoldItalic", "-Oblique", "-Italic", "-Roman", ",Regular", ",Bold", ",BoldOblique", ",BoldItalic", ",Oblique", ",Italic", ",Roman"]) {
                                    const position = cssFamily.lastIndexOf(suffix);
                                    if (position >= 0) { cssFamily = cssFamily.slice(0, position); break; }
                                }
                                cssFamily = cssFamily.replaceAll("\\", "\\\\").replaceAll('"', '\\"').replaceAll("\n", "\\a ").replaceAll("\r", "\\d ").replaceAll("\f", "\\c ").replaceAll("<", "\\3c ");
                                fontRules.push(`.ft${p - 1}${id}{font-size:${size}px;font-family:"${cssFamily}";color:${color};${run.htmlTransform ? `transform:matrix(${run.htmlTransform.join(",")},0,0);transform-origin:left 75%;` : ""}}`);
                            }
                            const spacing = !parsed.noMerge && previous && previous.id === id && previous.lineNumber !== lineNumber && !previous.transformed && !run.htmlTransform
                                ? htmlParagraphLineHeight(previous.bbox, run.bbox, zoom) : undefined;
                            if (spacing !== undefined && previous && (previous.lineHeight === undefined || previous.lineHeight === spacing)) {
                                if (previous.lineHeight === undefined) lines[previous.output] = lines[previous.output]!.replace("margin:0;", `margin:0;line-height:${spacing}px;`);
                                lines[previous.output] = lines[previous.output]!.slice(0, -4) + `<br/>${innerText}</p>`;
                                previous = { ...previous, bbox: run.bbox, lineHeight: spacing, lineNumber };
                            } else {
                                previous = { bbox: run.bbox, id, output: lines.length, lineHeight: undefined, lineNumber, transformed: !!run.htmlTransform };
                                lines.push(`  <p style="position:absolute;top:${top}px;left:${left}px;white-space:pre;margin:0;" class="ft${p - 1}${id}">${innerText}</p>`);
                            }
                        }
                    }
                    if (!parsed.singleDocument) {
                        const spacing = !parsed.noMerge && previous ? htmlParagraphLineHeight(previous.bbox, line.bbox, zoom) : undefined;
                        if (spacing !== undefined && previous) lines[previous.output] += `${flowingText}<br/>`;
                        else previous = { bbox: line.bbox, id: 0, output: lines.push(`${flowingText}<br/>`) - 1, lineHeight: undefined, lineNumber, transformed: false };
                        previous!.bbox = line.bbox;
                    }
                }
            }
            if (parsed.singleDocument) lines.splice(stylePosition, 0, '<style type="text/css">', 'p {margin: 0; padding: 0;}', ...fontRules, '</style>');
            lines.push(parsed.singleDocument ? "</div>" : "<hr/>");
            if (parsed.complex && !parsed.noframes) {
                const name = `${outPath.slice(0, -5)}-${p}.html`;
                files.set(name, encodeHtmlOutput([...lines, "</body>", "</html>"].join("\n") + "\n", encoding));
                lines.length = 4;
            }
        }
        if (!parsed.noframes && !stdoutOutput && (parsed.complex || !parsed.singleDocument)) {
            const stem = outPath.slice(0, -5);
            const navigationTitle = escapeHtmlXml(meta.title ?? stem.slice(stem.lastIndexOf("/") + 1));
            for (const index of [false, true]) {
                const name = index ? stem + "_ind.html" : outPath;
                const navigation = `<!DOCTYPE html>\n<html>\n<head><meta charset="${charset}"/><title>${index ? "" : navigationTitle}</title></head>\n`
                    + [...htmlNavigationBody(stem, firstPage, endPage, index, parsed.complex, outlineTree.length > 0)].join("");
                files.set(name, encodeHtmlOutput(navigation, encoding));
            }
        }
        if (outlineTree.length > 0) {
            lines.push(`<hr/>`, `<a name="outline"></a><h1>Document Outline</h1>`);
            const emitHtmlOutline = (items: readonly OutlineItem[]): void => {
                lines.push(`<ul>`);
                for (const it of items) {
                    const framed = parsed.complex && !parsed.noframes;
                    const href = framed ? `${escapeHtmlXml(outPath.slice(outPath.lastIndexOf("/") + 1, -5))}-${it.pageNumber}.html#${it.pageNumber}` : `#${it.pageNumber}`;
                    lines.push(it.pageNumber === undefined ? `<li>${escapeHtmlXml(it.title)}` : `<li><a href="${href}"${framed ? ' target="contents"' : ""}>${escapeHtmlXml(it.title)}</a>`);
                    if (it.children.length > 0) {
                        emitHtmlOutline(it.children);
                    }
                    lines.push(`</li>`);
                }
                lines.push(`</ul>`);
            };
            emitHtmlOutline(outlineTree);
        }
        lines.push(`</body>`, `</html>`);
        outputText = lines.join("\n") + "\n";
    }
    if (parsed.complex && !parsed.noframes && outlineTree.length > 0) files.set(outPath.slice(0, -5) + "-outline.html", encodeHtmlOutput(outputText, encoding));
    if (stdoutOutput) return { exitCode: 0, stdout: applyHtmlOutputEncoding(outputText, encoding), stderr: "" };
    if (!parsed.complex || parsed.noframes) files.set(!xmlMode && !parsed.noframes && !parsed.singleDocument ? outPath.slice(0, -5) + "s.html" : outPath, encodeHtmlOutput(outputText, encoding));
    let progress = "";
    if (parsed.complex && !parsed.quiet) for (let page = firstPage; page <= endPage; page++) progress += `Page-${page}\n`;
    return { exitCode: 0, stdout: progress, stderr: "" };
}
export async function runPdftohtmlCli(argv: readonly string[], files: Map<string, Uint8Array>, signal?: AbortSignal): Promise<{
    exitCode: number;
    stdout: string;
    stderr: string;
}> {
    return drainSteps(runPdftohtmlCliSteps(argv, files, signal), signal);
}
export function runPdftohtmlCliSync(argv: readonly string[], files: Map<string, Uint8Array>, signal?: AbortSignal): {
    exitCode: number;
    stdout: string;
    stderr: string;
} {
    const steps = runPdftohtmlCliSteps(argv, files, signal);
    let next = steps.next();
    while (!next.done) {
        next = steps.next();
    }
    return next.value;
}

export async function pdftohtml(context: CommandContext, maxInputBytes = Infinity): Promise<{ exitCode: number }> {
  const invocation = createOutputOperation(context, { write: async () => {} });
  try {
    const plan = parseHtmlArguments(getCommandArguments(context).args, true);
    const stdout = invocation.child(context.stdout);
    if ("exitCode" in plan) {
      if (plan.stdout) await writeBytes(stdout.output, new TextEncoder().encode(plan.stdout), invocation.signal);
      if (plan.stderr) await writeBytes(context.stderr, new TextEncoder().encode(plan.stderr), invocation.signal);
      return { exitCode: plan.exitCode };
    }
    return await executeRetainedHtml(context, plan, stdout.output, invocation.signal, maxInputBytes);
  } finally { await invocation.close(); }
}

export function createPdftohtmlCommand(options: PdftotextCommandOptions = {}): CommandDefinition {
  const maxInputBytes = InputByteBudget.limit(options.limits?.maxInputBytes);
  return Object.freeze({
    name: "pdftohtml",
    runtimeIdentity: commandRuntimeIdentity,
    description: "Convert PDF pages into HTML or XML layout documents via @poe-code/pdf-ast",
    execute(context: CommandContext) {
      return pdftohtml(context, maxInputBytes);
    }
  });
}

export const pdftohtmlCommand: CommandDefinition = createPdftohtmlCommand();

export function pdftotextCommands(options: PdftotextCommandsOptions = {}): VirtualShellPlugin {
  const commands = createPdftotextCommands(options);
  const replace = options.replace ?? false;
  return {
    name: "pdftotext",
    setup(host) {
      for (const command of commands) host.commands.register(command, { replace });
    }
  };
}

export type PdftotextCommandsOptions = PdftotextCommandOptions;

export function createPdftotextCommands(options: PdftotextCommandsOptions = {}): readonly CommandDefinition[] {
  return Object.freeze([createPdftotextCommand(options), createPdftohtmlCommand(options)]);
}


