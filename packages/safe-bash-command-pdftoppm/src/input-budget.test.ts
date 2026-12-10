import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { test, expect } from "vitest";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments } from "safe-bash-contracts";
import { createPdftoppmCommand, createPdftocairoCommand } from "./index.js";

for (const entry of [
  { title: "only budgets source bytes: Pdftoppm -r 72 in.pdf out", args: ["-r", "72", "in.pdf", "out"], create: createPdftoppmCommand, stdin: false },
  { title: "only budgets source bytes: Pdftoppm -r 72 - out", args: ["-r", "72", "-", "out"], create: createPdftoppmCommand, stdin: true },
  { title: "only budgets source bytes: Pdftocairo -png -r 72 in.pdf out", args: ["-png", "-r", "72", "in.pdf", "out"], create: createPdftocairoCommand, stdin: false },
  { title: "only budgets source bytes: Pdftocairo -png -r 72 - out", args: ["-png", "-r", "72", "-", "out"], create: createPdftocairoCommand, stdin: true }
]) {
  test(entry.title, async () => {
    const doc = PdfDocument.create();
    const page = doc.addPage([8, 8]);
    page.drawImage(doc.embedRgbImage(1, 1, new Uint8Array([255, 0, 0])), { x: 0, y: 0, width: 8, height: 8 });
    const input = doc.save();
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/in.pdf", input);
    for (const path of ["/out.pdf", "/out.txt", "/out.html", "/out", "/out-%d.pdf"]) {
      await writeFuseFile(fs, path, new Uint8Array(input.byteLength * 2));
    }
    const args = createCommandArguments(entry.args);
    const command = entry.create({ limits: { maxInputBytes: input.byteLength } });
    const result = await command.execute({
      command: command.name, args: args.args, argumentValues: args, cwd: "/", env: {}, fs: fs,
      stdin: (async function* () { if (entry.stdin) yield input; })(), signal: new AbortController().signal,
      stdout: { write: async () => {} }, stderr: { write: async () => {} },
    });
    expect(result.exitCode).toBe(0);
  });
}
