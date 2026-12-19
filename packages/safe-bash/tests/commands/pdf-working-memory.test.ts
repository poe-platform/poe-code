import assert from "node:assert/strict";
import { test } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createQpdfCommand } from "../../src/commands/qpdf/index.js";
import { createPdftkCommand } from "../../src/commands/pdftk/index.js";
import { setup } from "../shell/helpers.js";

for (const [command, args] of [
  [createQpdfCommand({ limits: { memoryBytes: 32 * 1024 * 1024 } }), ["/in.pdf", "--rotate=90", "/out.pdf"]],
  [createPdftkCommand(), ["/in.pdf", "cat", "1east", "output", "/out.pdf"]],
] as const) test(`${command.name} published command shares the shell memory allowance`, async t => {
  const { shell, fs, commands } = setup();
  t.after(() => shell.dispose());
  commands.register(command);
  const document = PdfDocument.create();
  document.addPage().drawText("budgeted PDF", { x: 10, y: 20 });
  await writeFuseFile(fs, "/in.pdf", document.save());
  const original = new TextEncoder().encode("KEEP");
  await writeFuseFile(fs, "/out.pdf", original);
  const script = [command.name, ...args].join(" ");
  await assert.rejects(shell.exec(script, { limits: { maxMemoryBytes: 2048 } }), /memory/i);
  assert.deepEqual(await readFuseFile(fs, "/out.pdf"), original);

  const maximum = 34 * 1024 * 1024;
  assert.equal((await shell.exec(script, { limits: { maxMemoryBytes: maximum } })).exitCode, 0);
  const output = await readFuseFile(fs, "/out.pdf");
  assert.equal(PdfDocument.load(output).getPage(0).getRotation(), 90);
  assert.equal((await shell.exec(script)).exitCode, 0);
  assert.equal(PdfDocument.load(await readFuseFile(fs, "/out.pdf")).getPage(0).getRotation(), 90);
  await writeFuseFile(fs, "/out.pdf", output);

  commands.register({ name: "compose-pdf", async execute(context) {
    assert.ok(context.memoryBudget);
    const release = context.memoryBudget.reserve(maximum - 2048);
    try {
      await assert.rejects(context.invoke!(command.name, args), /memory/i);
      assert.deepEqual(await readFuseFile(fs, "/out.pdf"), output);
    } finally { release(); }
    return { exitCode: 0 };
  } });
  await assert.rejects(shell.exec("compose-pdf", { limits: { maxMemoryBytes: maximum } }), /memory/i);
  assert.equal((await shell.exec(script, { limits: { maxMemoryBytes: maximum } })).exitCode, 0);
});
