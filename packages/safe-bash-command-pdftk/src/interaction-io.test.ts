import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createCommandArguments, type CommandContext } from "safe-bash-contracts/command";
import { expect, it } from "vitest";
import { createPdftkCommand } from "./index.js";

async function fixture(args: string[], stdin: CommandContext["stdin"]) {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/scratch");
  const carrier = createCommandArguments(args);
  let stderr = "";
  const context: CommandContext = {
    command: "pdftk", args: carrier.args, argumentValues: carrier, cwd: "/", env: { TMPDIR: "/scratch" }, fs, stdin,
    signal: new AbortController().signal,
    stdout: { async write() { throw new Error("unexpected stdout"); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  };
  return { context, errors: () => stderr };
}

it("retains PDF bytes after a prompt answer in the same stdin chunk", async () => {
  const doc = PdfDocument.create(); doc.addPage();
  const pdf = doc.save();
  const stdin = new Uint8Array(pdf.length + 2); stdin.set([45, 10]); stdin.set(pdf, 2);
  const { context, errors } = await fixture(["PROMPT", "output", "out.pdf"], (async function* () { yield stdin; })());
  try {
    const result = await createPdftkCommand({ limits: { maxInputBytes: stdin.length } }).execute(context);
    expect(result.exitCode, errors()).toBe(0);
    expect(PdfDocument.load(await readFuseFile(context.fs, "/out.pdf")).pageCount).toBe(1);
    expect(await readFuseDirectory(context.fs, "/scratch")).toEqual([]);
  } finally { await context.fs.destroy(); }
});

it("charges prompt answers and PDF sources to one input budget", async () => {
  const doc = PdfDocument.create(); doc.addPage();
  const pdf = doc.save();
  const { context } = await fixture(["PROMPT", "output", "out.pdf"], (async function* () { yield new TextEncoder().encode("in.pdf\n"); })());
  try {
    await writeFuseFile(context.fs, "/in.pdf", pdf);
    await expect(createPdftkCommand({ limits: { maxInputBytes: pdf.length + 6 } }).execute(context)).rejects.toThrow("input byte limit");
    expect(await readFuseDirectory(context.fs, "/scratch")).toEqual([]);
    await expect(readFuseFile(context.fs, "/out.pdf")).rejects.toMatchObject({ code: "ENOENT" });
  } finally { await context.fs.destroy(); }
});

it("propagates cancellation while waiting for an answer and closes stdin", async () => {
  const controller = new AbortController();
  const reason = new Error("cancel prompt");
  let closed = false;
  const stdin: CommandContext["stdin"] = {
    [Symbol.asyncIterator]() {
      return {
        next() { controller.abort(reason); return new Promise<IteratorResult<Uint8Array>>(() => {}); },
        async return() { closed = true; return { done: true, value: undefined }; },
      };
    },
  };
  const { context } = await fixture(["PROMPT", "output", "out.pdf"], stdin);
  try {
    await expect(createPdftkCommand().execute({ ...context, signal: controller.signal })).rejects.toBe(reason);
    expect(closed).toBe(true);
    expect(await readFuseDirectory(context.fs, "/scratch")).toEqual([]);
  } finally { await context.fs.destroy(); }
});

it("leaves following stdin data available through the shell's shared cursor", async () => {
  const bytes = new TextEncoder().encode("in.pdf\nKEEP\n");
  let position = 0;
  const { context, errors } = await fixture(["PROMPT", "output", "out.pdf"], (async function* () {
    const rest = bytes.subarray(position); position = bytes.length; yield rest;
  })());
  const doc = PdfDocument.create(); doc.addPage();
  try {
    await writeFuseFile(context.fs, "/in.pdf", doc.save());
    const result = await createPdftkCommand().execute({ ...context, stdinInput: {
      get position() { return position; },
      async read(maxBytes) {
        const value = bytes.subarray(position, position + maxBytes); position += value.length;
        return value.length ? { done: false, value } : { done: true, value: undefined };
      },
      async readAvailable(maxBytes) {
        const newline = bytes.indexOf(10, position);
        const end = Math.min(position + maxBytes, newline < 0 ? bytes.length : newline + 1);
        const value = bytes.subarray(position, end); position = end;
        return value.length ? { done: false, value } : { done: true, value: undefined };
      },
    } });
    expect(result.exitCode, errors()).toBe(0);
    expect(new TextDecoder().decode(bytes.subarray(position))).toBe("KEEP\n");
  } finally { await context.fs.destroy(); }
});
