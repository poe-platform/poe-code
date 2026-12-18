import { FsError } from "@poe-code/safe-fs/runtime-core";
import type { PdfRetainedDocument, PdfRetainedPage, PdfFileSource, PdfMemoryBudget, PdfTextLine } from "@poe-code/pdf-ast";
import { commandRuntimeIdentity, getCommandArguments, type CommandDefinition, type VirtualShellPlugin } from "safe-bash-contracts";
import { InputByteBudget, writeBytes } from "safe-bash-contracts/io";
import { resolvePath } from "safe-bash-contracts/path";
import { yieldTurn } from "safe-bash-contracts/yield";

import { canonicalizeText } from "./text.js";
import { describeChanges } from "./details.js";
import { sameLayout } from "./layout.js";
import { extractLines } from "./page.js";

export interface DiffpdfLimits { readonly maxInputBytes: number; readonly maxPages: number; readonly maxDiffCells: number }
export interface DiffpdfCommandsOptions { readonly limits?: Partial<DiffpdfLimits>; readonly replace?: boolean; readonly details?: boolean; readonly password1?: string; readonly password2?: string }

function normalizeBox([x0, y0, x1, y1]: readonly [number, number, number, number]): [number, number, number, number] {
  return [Math.min(x0, x1), Math.min(y0, y1), Math.max(x0, x1), Math.max(y0, y1)];
}

function selectPages(range: string | undefined, count: number, maxPages: number, memory?: PdfMemoryBudget): number[] | undefined {
  if (range === undefined) { memory?.reserve(64 + count * 16); return Array.from({ length: count }, (_, index) => index); }
  memory?.reserve(64 + range.length * 32);
  const pages: number[] = [];
  for (const part of range.split(",")) {
    const ends = part.trim().split("-");
    if (ends.length > 2 || ends.some(end => !end.length || [...end].some(char => char < "0" || char > "9"))) return undefined;
    const start = Number(ends[0]), end = Number(ends[1] ?? ends[0]);
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 1 || end < start || end > count
      || pages.length + end - start + 1 > maxPages) return undefined;
    memory?.reserve((end - start + 1) * 16);
    for (let page = start; page <= end; page++) pages.push(page - 1);
  }
  return pages;
}

function excludeMargins(lines: PdfTextLine[], [x0, y0, x1, y1]: number[]): PdfTextLine[] {
  return lines.flatMap(line => {
    const words = line.words.filter(({ bbox }) => bbox[0] >= x0! && bbox[1] >= y0! && bbox[2] <= x1! && bbox[3] <= y1!);
    if (!words.length) return [];
    if (words.length === line.words.length) return [line];
    const bbox: [number, number, number, number] = [Infinity, Infinity, -Infinity, -Infinity];
    for (const word of words) {
      bbox[0] = Math.min(bbox[0], word.bbox[0]); bbox[1] = Math.min(bbox[1], word.bbox[1]);
      bbox[2] = Math.max(bbox[2], word.bbox[2]); bbox[3] = Math.max(bbox[3], word.bbox[3]);
    }
    return [{ ...line, words, bbox, text: words.map(word => word.text).join(" ") }];
  });
}

export function createDiffpdfCommand(options: DiffpdfCommandsOptions = {}): CommandDefinition {
  const maxInputBytes = InputByteBudget.limit(options.limits?.maxInputBytes ?? 32 * 1024 * 1024);
  const maxPages = InputByteBudget.limit(options.limits?.maxPages ?? 1000);
  const maxDiffCells = InputByteBudget.limit(options.limits?.maxDiffCells ?? 1_000_000);
  return {
    name: "diffpdf", runtimeIdentity: commandRuntimeIdentity,
    async execute(context) {
      const inputBudget = new InputByteBudget(maxInputBytes, context.inputBudget);
      let mode: "text" | "layout" | "words" | "characters" = "text";
      const files: string[] = []; let positional = false;
      const selections: (string | undefined)[] = [];
      let margins: number[] | undefined;
      const passwords = [options.password1, options.password2];
      let details = options.details ?? false;
      const args = getCommandArguments(context).args[Symbol.iterator]();
      for (const arg of args) {
        if (!positional && arg === "--") { positional = true; continue; }
        if (!positional && (arg === "--text" || arg === "--layout")) { mode = arg === "--text" ? "text" : "layout"; continue; }
        if (!positional && (arg === "--words" || arg === "-w")) { mode = "words"; continue; }
        if (!positional && (arg === "--characters" || arg === "-c")) { mode = "characters"; continue; }
        if (!positional && arg === "--details") { details = true; continue; }
        if (!positional && (arg === "--pages1" || arg === "--pages2")) {
          selections[arg === "--pages1" ? 0 : 1] = args.next().value ?? "";
          continue;
        }
        if (!positional && (arg === "--password1" || arg === "--password2")) {
          const password = args.next().value;
          if (password === undefined) {
            await writeBytes(context.stderr, new TextEncoder().encode(`diffpdf: expected password after ${arg}\n`), context.signal);
            return { exitCode: 2 };
          }
          passwords[arg === "--password1" ? 0 : 1] = password;
          continue;
        }
        if (!positional && arg === "--margins") {
          const parts = (args.next().value ?? "").split(",");
          margins = parts.map(Number);
          if (parts.length !== 4 || parts.some(part => !part.trim()) || margins.some(value => !Number.isFinite(value) || value < 0)) {
            await writeBytes(context.stderr, new TextEncoder().encode("diffpdf: expected --margins TOP,RIGHT,BOTTOM,LEFT with nonnegative finite points\n"), context.signal);
            return { exitCode: 2 };
          }
          continue;
        }
        if (!positional && (arg === "--help" || arg === "-h")) {
          await writeBytes(context.stdout, new TextEncoder().encode("Usage: diffpdf [--text|--layout|--words|-w|--characters|-c] [OPTIONS] OLD.pdf NEW.pdf\n  --pages1 LIST  Old PDF pages, e.g. 1-3,5 (default: all)\n  --pages2 LIST  New PDF pages, paired in list order (default: all)\n  --margins TOP,RIGHT,BOTTOM,LEFT  Exclude margins in points\n  --password1 PASSWORD  Authenticate the old PDF\n  --password2 PASSWORD  Authenticate the new PDF\n  --details  Show removed (-) and added (+) text with positions\n  --help, -h  Show help.\nExit 0: equal, 1: different, 2: invalid invocation.\n"), context.signal);
          return { exitCode: 0 };
        }
        if (!positional && arg.startsWith("-")) {
          await writeBytes(context.stderr, new TextEncoder().encode(`diffpdf: unsupported option ${arg}\n`), context.signal);
          return { exitCode: 2 };
        }
        files.push(arg);
      }
      if (files.length !== 2) {
        await writeBytes(context.stderr, new TextEncoder().encode("diffpdf: expected two PDF files\n"), context.signal);
        return { exitCode: 2 };
      }
      const { PdfRetainedDocument, PdfFileSource, PdfError, PdfMemoryBudget } = await import("@poe-code/pdf-ast");
      const parentMemory = context.memoryBudget;
      const memory = parentMemory ? new PdfMemoryBudget(undefined, {
        reserve(bytes) {
          try { return parentMemory.reserve(bytes); }
          catch (error) { throw new PdfError("E_LIMIT", error instanceof Error ? error.message : "diffpdf: host working-memory admission failed"); }
        },
      }) : undefined;
      const storage = { fs: context.fs, directory: context.cwd, ...(memory ? { memoryBudget: memory } : {}) };
      const documents: PdfRetainedDocument[] = [], sources: PdfFileSource[] = [];
      const documentPages: PdfRetainedPage[][] = [];
      let failed = false;
      try {
        for (const file of files) {
          try {
            await yieldTurn(context.signal);
            const source = await PdfFileSource.open(context.fs, resolvePath(context.cwd, file), {
              signal: context.signal, maxInputBytes, ...(memory ? { memoryBudget: memory } : {}),
            });
            sources.push(source);
            inputBudget.charge(source.size);
            const doc = await PdfRetainedDocument.open(source, storage, { signal: context.signal, password: passwords[documents.length] ?? "", maxPages: Infinity });
            documents.push(doc);
            const pages: PdfRetainedPage[] = [];
            for await (const page of doc.pages()) {
              if (pages.length >= maxPages) throw new RangeError("diffpdf: page limit exceeded");
              memory?.reserve(512);
              pages.push(page);
            }
            documentPages.push(pages);
          } catch (error) {
            context.signal.throwIfAborted();
            if (!(error instanceof PdfError && error.code !== "E_LIMIT" && error.code !== "E_CANCELLED")
              && !(error instanceof FsError && ["ENOENT", "ENOTDIR", "EISDIR", "EACCES", "EPERM", "ELOOP", "ENAMETOOLONG", "EINVAL", "EIO"].includes(error.code))) throw error;
            await writeBytes(context.stderr, new TextEncoder().encode(`diffpdf: ${file}: ${error.message}\n`), context.signal);
            return { exitCode: 2 };
          }
        }
        const selected: number[][] = [];
        for (let side = 0; side < documents.length; side++) {
          const pages = selectPages(selections[side], documentPages[side]!.length, maxPages, memory);
          if (!pages) {
            await writeBytes(context.stderr, new TextEncoder().encode(`diffpdf: invalid --pages${side + 1} page range\n`), context.signal);
            return { exitCode: 2 };
          }
          selected.push(pages);
        }
        const geometry = async (page: PdfRetainedPage) => {
          const attributes = await page.attributes();
          const mediaBox = normalizeBox(attributes.mediaBox), cropBox = normalizeBox(attributes.cropBox);
          const x0 = Math.max(mediaBox[0], cropBox[0]), y0 = Math.max(mediaBox[1], cropBox[1]);
          const x1 = Math.min(mediaBox[2], cropBox[2]), y1 = Math.min(mediaBox[3], cropBox[3]);
          return { mediaBox, cropBox: x0 < x1 && y0 < y1 ? [x0, y0, x1, y1] : null,
            userUnit: attributes.userUnit, rotation: attributes.rotation };
        };
        let file = files[0]!;
        try {
          const areas: number[][][] = [[], []];
          if (margins) for (let side = 0; side < documents.length; side++) {
            for (const index of selected[side]!) {
              await yieldTurn(context.signal);
              file = files[side]!;
              memory?.reserve(256);
              const { cropBox, userUnit, rotation } = await geometry(documentPages[side]![index]!);
              const [top, right, bottom, left] = margins.map((_, edge) => margins![(edge + rotation / 90) % 4]! / userUnit);
              const area = cropBox && [cropBox[0]! + left!, cropBox[1]! + bottom!, cropBox[2]! - right!, cropBox[3]! - top!];
              if (!area || area[0]! >= area[2]! || area[1]! >= area[3]!) {
                await writeBytes(context.stderr, new TextEncoder().encode(`diffpdf: margins leave no comparison area on ${files[side]} page ${index + 1}\n`), context.signal);
                return { exitCode: 2 };
              }
              areas[side]!.push(area);
            }
          }
          let changed = false;
          for (let pair = 0; pair < Math.max(selected[0]!.length, selected[1]!.length); pair++) {
            await yieldTurn(context.signal);
            const pageMemory = memory ? new PdfMemoryBudget(undefined, memory) : undefined;
            try {
              const tokens: string[][] = [[], []];
              const signature = async (side: number) => {
                const index = selected[side]![pair];
                if (index === undefined) return undefined;
                file = files[side]!;
                const page = documentPages[side]![index]!;
                let lines = await extractLines(page, storage, context.signal, pageMemory);
                // Covers filtered lines, canonicalized text, token arrays, JSON escaping and output encoding.
                let comparisonBytes = 256;
                for (const line of lines) {
                  comparisonBytes += 256 + line.text.length * 32;
                  for (const word of line.words) comparisonBytes += 128 + word.text.length * 32;
                }
                pageMemory?.reserve(comparisonBytes);
                if (margins) lines = excludeMargins(lines, areas[side]![pair]!);
                if (mode === "text") {
                  const text = lines.map(line => line.text);
                  await canonicalizeText(text, context.signal);
                  if (details) tokens[side] = text;
                  return text;
                }
                if (mode === "words" || mode === "characters") {
                  const words = lines.flatMap(line => line.words.map(word => word.text));
                  await canonicalizeText(words, context.signal);
                  if (details) tokens[side] = mode === "characters" ? [...words.join("")] : words;
                  return mode === "words" ? words : words.join("");
                }
                if (details) tokens[side] = lines.flatMap(line => line.words.map(word => word.text));
                return { ...await geometry(page), lines };
              };
              const left = await signature(0), right = await signature(1);
              const equal = Array.isArray(left) && Array.isArray(right)
                ? left.length === right.length && left.every((text, index) => text === right[index])
                : typeof left === "object" && !Array.isArray(left) && typeof right === "object" && !Array.isArray(right)
                  ? sameLayout(left, right) : left === right;
              if (!equal) {
                const changes = details ? await describeChanges(tokens[0]!, tokens[1]!,
                  mode === "text" ? "lines" : mode === "characters" ? "characters" : "words", maxDiffCells, context.signal, pageMemory) : [];
                changed = true;
                const a = selected[0]![pair], b = selected[1]![pair];
                const label = selections.some(value => value !== undefined) && a !== b
                  ? `Pages ${a === undefined ? "-" : a + 1} / ${b === undefined ? "-" : b + 1} differ`
                  : `Page ${(a ?? b)! + 1} differs`;
                await writeBytes(context.stdout, new TextEncoder().encode(`${label} (${mode})\n`), context.signal);
                for (const change of changes) await writeBytes(context.stdout, new TextEncoder().encode(change), context.signal);
                if (details && mode === "layout" && !changes.length && a !== undefined && b !== undefined) {
                  await writeBytes(context.stdout, new TextEncoder().encode("  Page or text geometry differs; text is unchanged.\n"), context.signal);
                }
              }
            } finally { pageMemory?.close(); }
          }
          return { exitCode: changed ? 1 : 0 };
        } catch (error) {
          context.signal.throwIfAborted();
          if (!(error instanceof PdfError) || error.code === "E_LIMIT" || error.code === "E_CANCELLED") throw error;
          await writeBytes(context.stderr, new TextEncoder().encode(`diffpdf: ${file}: ${error.message}\n`), context.signal);
          return { exitCode: 2 };
        }
      } catch (error) { failed = true; throw error; }
      finally {
        const results = await Promise.allSettled(documents.map(doc => doc.close()));
        results.push(...await Promise.allSettled(sources.map(source => source.close())));
        memory?.close();
        if (!failed) for (const result of results) if (result.status === "rejected") await Promise.reject(result.reason);
      }
    },
  };
}
export function createDiffpdfCommands(options: DiffpdfCommandsOptions = {}): readonly CommandDefinition[] {
  const command = createDiffpdfCommand(options);
  return [command, { ...command, name: "pdfdiff" }];
}
export function diffpdfCommands(options: DiffpdfCommandsOptions = {}): VirtualShellPlugin {
  const commands = createDiffpdfCommands(options);
  return { name: "diffpdf", setup(host) {
    if (!options.replace) for (const command of commands) if (host.commands.has(command.name)) throw new Error(`Command already registered: ${command.name}`);
    for (const command of commands) host.commands.register(command, { replace: options.replace ?? false });
  } };
}
