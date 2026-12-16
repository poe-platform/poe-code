import { readFuseFile } from "@poe-code/safe-fs/runtime-core";
import type { PdfDocument } from "@poe-code/pdf-ast";
import { commandRuntimeIdentity, getCommandArguments, type CommandDefinition, type VirtualShellPlugin } from "safe-bash-contracts";
import { InputByteBudget, writeBytes } from "safe-bash-contracts/io";
import { resolvePath } from "safe-bash-contracts/path";
import { drainCooperativeSteps, yieldTurn } from "safe-bash-contracts/yield";

export interface DiffpdfLimits { readonly maxInputBytes: number; readonly maxPages: number }
export interface DiffpdfCommandsOptions { readonly limits?: Partial<DiffpdfLimits>; readonly replace?: boolean }

function normalizeBox([x0, y0, x1, y1]: [number, number, number, number]): [number, number, number, number] {
  return [Math.min(x0, x1), Math.min(y0, y1), Math.max(x0, x1), Math.max(y0, y1)];
}

export function createDiffpdfCommand(options: DiffpdfCommandsOptions = {}): CommandDefinition {
  const maxInputBytes = InputByteBudget.limit(options.limits?.maxInputBytes ?? 32 * 1024 * 1024);
  const maxPages = InputByteBudget.limit(options.limits?.maxPages ?? 1000);
  return {
    name: "diffpdf", runtimeIdentity: commandRuntimeIdentity,
    async execute(context) {
      return new InputByteBudget(maxInputBytes, context.inputBudget).run(context, async context => {
        let mode: "text" | "layout" | "words" | "characters" = "text";
        const files: string[] = []; let positional = false;
        for (const arg of getCommandArguments(context).args) {
          if (!positional && arg === "--") { positional = true; continue; }
          if (!positional && (arg === "--text" || arg === "--layout")) { mode = arg === "--text" ? "text" : "layout"; continue; }
          if (!positional && (arg === "--words" || arg === "-w")) { mode = "words"; continue; }
          if (!positional && (arg === "--characters" || arg === "-c")) { mode = "characters"; continue; }
          if (!positional && (arg === "--help" || arg === "-h")) {
            await writeBytes(context.stdout, new TextEncoder().encode("Usage: diffpdf [--text|--layout|--words|-w|--characters|-c] OLD.pdf NEW.pdf\n  --help, -h  Show help.\nExit 0: equal, 1: different, 2: invalid invocation.\n"), context.signal);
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
        const { PdfDocument, PdfError, dictGet } = await import("@poe-code/pdf-ast");
        const documents: PdfDocument[] = [];
        for (const file of files) {
          const bytes = await readFuseFile(context.fs, resolvePath(context.cwd, file), { signal: context.signal, maxBytes: maxInputBytes });
          context.signal.throwIfAborted();
          let doc: PdfDocument;
          try {
            doc = await drainCooperativeSteps(PdfDocument.loadSteps(bytes), context.signal);
          } catch (error) {
            context.signal.throwIfAborted();
            if (!(error instanceof PdfError)) throw error;
            await writeBytes(context.stderr, new TextEncoder().encode(`diffpdf: ${file}: ${error.message}\n`), context.signal);
            return { exitCode: 2 };
          }
          if (doc.pageCount > maxPages) throw new RangeError("diffpdf: page limit exceeded");
          documents.push(doc);
        }
        const [a, b] = documents as [PdfDocument, PdfDocument];
        let changed = false;
        for (let index = 0; index < Math.max(a.pageCount, b.pageCount); index++) {
          await yieldTurn(context.signal);
          const signature = (doc: PdfDocument) => {
            if (index >= doc.pageCount) return undefined;
            const page = doc.getPage(index);
            const lines = page.extractPage().blocks.flatMap(block => block.lines);
            if (mode === "text") return JSON.stringify(lines.map(line => line.text));
            if (mode === "words" || mode === "characters") {
              const words = lines.flatMap(line => line.words.map(word => word.text));
              return mode === "words" ? JSON.stringify(words) : words.join("");
            }
            const mediaBox = normalizeBox(page.getMediaBox());
            const cropBox = normalizeBox(page.getCropBox());
            const x0 = Math.max(mediaBox[0], cropBox[0]), y0 = Math.max(mediaBox[1], cropBox[1]);
            const x1 = Math.min(mediaBox[2], cropBox[2]), y1 = Math.min(mediaBox[3], cropBox[3]);
            const unit = page.cosDoc.resolve(dictGet(page.dict, "UserUnit"));
            return JSON.stringify({
              mediaBox, cropBox: x0 < x1 && y0 < y1 ? [x0, y0, x1, y1] : null,
              userUnit: unit?.kind === "number" && Number.isFinite(unit.value) && unit.value > 0 ? unit.value : 1,
              rotation: page.getRotation(),
              lines: lines.map(line => ({ text: line.text, bbox: line.bbox,
                words: line.words.map(word => ({ text: word.text, bbox: word.bbox, fontSize: word.fontSize, fontName: word.fontName })) })),
            });
          };
          if (signature(a) !== signature(b)) {
            changed = true;
            await writeBytes(context.stdout, new TextEncoder().encode(`Page ${index + 1} differs (${mode})\n`), context.signal);
          }
        }
        return { exitCode: changed ? 1 : 0 };
      });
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
