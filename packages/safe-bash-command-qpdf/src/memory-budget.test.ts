import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { PdfDocument, PdfMemoryBudget } from "@poe-code/pdf-ast";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createQpdfCommand } from "./index.js";

test("qpdf enforces command and shared memory limits before replacing a destination", async () => {
  const fs = createMemoryFuseFileSystem(), document = PdfDocument.create();
  document.addPage().drawText("memory budget", { x: 10, y: 20 });
  await writeFuseFile(fs, "/in.pdf", document.save());
  await writeFuseFile(fs, "/out.pdf", new TextEncoder().encode("KEEP"));
  const memoryBudget = new PdfMemoryBudget(16 * 1024 * 1024);
  const args = createCommandArguments(["in.pdf", "out.pdf", "--rotate=+90:1"]);
  const context = { command: "qpdf", args: args.args, argumentValues: args, fs, cwd: "/", env: {}, memoryBudget,
    signal: new AbortController().signal, stdin: { async *[Symbol.asyncIterator]() {} },
    stdout: { async write() {} }, stderr: { async write() {} } };
  try {
    await assert.rejects(async () => createQpdfCommand({ limits: { maxMemoryBytes: 2048 } }).execute(context), /working-memory/);
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/out.pdf")), "KEEP");
    assert.equal(memoryBudget.liveBytes, 0);
    const release = memoryBudget.reserve(memoryBudget.maxMemoryBytes - 2048);
    await assert.rejects(async () => createQpdfCommand().execute(context), /working-memory/);
    release();
    assert.equal(memoryBudget.liveBytes, 0);
    assert.equal((await createQpdfCommand({ limits: { maxMemoryBytes: 16 * 1024 * 1024 } }).execute(context)).exitCode, 0);
    const output = await readFuseFile(fs, "/out.pdf");
    assert.equal(PdfDocument.load(output).getPage(0).getRotation(), 90);
    assert.equal(memoryBudget.liveBytes, 0);
    await writeFuseFile(fs, "/out.pdf", new TextEncoder().encode("KEEP"));
    const { memoryBudget: ignored, ...unlimited } = context;
    await createQpdfCommand().execute(unlimited);
    assert.deepEqual(await readFuseFile(fs, "/out.pdf"), output);
  } finally { await fs.destroy(); }
});

for (const cancel of [false, true]) test(`qpdf releases memory after stdin ${cancel ? "cancellation" : "failure"}`, async () => {
  const fs = createMemoryFuseFileSystem(), memoryBudget = new PdfMemoryBudget(1048576), controller = new AbortController();
  const reason = new Error("stop PDF input"), args = createCommandArguments(["-", "out.pdf"]);
  await writeFuseFile(fs, "/out.pdf", new TextEncoder().encode("KEEP"));
  try {
    await assert.rejects(async () => createQpdfCommand().execute({ command: "qpdf", args: args.args, argumentValues: args, fs, cwd: "/", env: {}, memoryBudget,
      signal: controller.signal, stdin: { async *[Symbol.asyncIterator]() {
        yield Uint8Array.of(37); if (cancel) controller.abort(reason); throw reason;
      } }, stdout: { async write() {} }, stderr: { async write() {} } }), error => error === reason);
    assert.equal(memoryBudget.liveBytes, 0);
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/out.pdf")), "KEEP");
  } finally { await fs.destroy(); }
});
