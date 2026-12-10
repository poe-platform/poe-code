import { mkdirFusePath, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";

import assert from "node:assert/strict";
import { test } from "node:test";
import { PdfDocument, PdfError, PdfRetainedDocument, cosStream, dictSet } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments } from "safe-bash-contracts/command";
import { Shell } from "../../src/shell/index.js";
import { createPdftotextCommand, createPdftohtmlCommand, pdftotextCommands, extractPdfToTextBytes, runPdftotextCli, runPdftohtmlCli, runPdftohtmlCliSync } from "../../../safe-bash-command-pdftotext/src/index.js";
import { createPdfimagesCommand, pdfimagesCommands, runPdfimagesCli, runPdfimagesCliSync } from "../../../safe-bash-command-pdfimages/src/index.js";

function pdf(malformed = true) {
  const doc = PdfDocument.create();
  const page = doc.addPage();
  page.drawText("Healthy page", { x: 20, y: 100, size: 12 });
  page.drawImage(doc.embedRgbImage(1, 1, new Uint8Array([255, 0, 0])), { x: 20, y: 20, width: 10, height: 10 });
  if (malformed) dictSet(doc.addPage().pageDict, "Contents", doc.cos.allocateObject(cosStream(new TextEncoder().encode(")"))));
  return doc.save();
}

const cases = [
  { command: createPdftotextCommand(), args: ["/input.pdf", "/output.txt"] },
  { command: createPdftotextCommand(), args: ["-raw", "/input.pdf", "/output.txt"] },
  { command: createPdftotextCommand(), args: ["-layout", "/input.pdf", "/output.txt"] },
  { command: createPdftotextCommand(), args: ["-bbox", "/input.pdf", "/output.txt"] },
  { command: createPdftohtmlCommand(), args: ["-xml", "-i", "/input.pdf", "/output.xml"] },
  { command: createPdftohtmlCommand(), args: ["-i", "/input.pdf", "/output.html"] },
  { command: createPdfimagesCommand(), args: ["-list", "/input.pdf"] },
  { command: createPdfimagesCommand(), args: ["/input.pdf", "/image"] }
];
const seeded = ["/output.txt", "/output.xml", "/output.html", "/outputs.html", "/image-000.ppm"];

for (const command of [createPdftotextCommand(), createPdftohtmlCommand(), createPdfimagesCommand()]) {
  test(`${command.name} preserves resource, cancellation and unrelated page errors`, async t => {
    const fs = createMemoryFuseFileSystem();
    await mkdirFusePath(fs, "/tmp");
    await writeFuseFile(fs, "/input.pdf", pdf(false));
    const carrier = createCommandArguments(["/input.pdf", "/output"]);
    for (const failure of [new PdfError("E_LIMIT", "page budget"), new PdfError("E_CANCELLED", "cancelled"), new Error("unexpected bug")]) {
      const mocked = t.mock.method(PdfRetainedDocument.prototype, "pages", async function* () { yield await Promise.reject(failure); });
      try {
        await assert.rejects(async () => command.execute({
          command: command.name, args: carrier.args, argumentValues: carrier, fs: fs, cwd: "/", env: {},
          signal: new AbortController().signal, stdin: (async function* () {})(),
          stdout: { async write() { assert.fail("unexpected stdout"); } },
          stderr: { async write() { assert.fail("unexpected diagnostic"); } }
        }), error => error === failure);
      } finally { mocked.mock.restore(); }
    }
  });
}

for (const { command, args } of cases) {
  for (const throughShell of [false, true]) test(`${command.name} ${args.join(" ")} reports malformed content (${throughShell ? "Shell" : "direct"})`, async () => {
    const fs = createMemoryFuseFileSystem(), input = pdf(), saved = input.slice();
    await mkdirFusePath(fs, "/tmp");
    await writeFuseFile(fs, "/input.pdf", input);
    const sentinel = new TextEncoder().encode("existing destination");
    for (const path of seeded) await writeFuseFile(fs, path, sentinel);
    const shell = new Shell({ fs: fs }).use(pdftotextCommands()).use(pdfimagesCommands());
    try {
      const errors: Uint8Array[] = [], output: Uint8Array[] = [];
      const carrier = createCommandArguments(args);
      const result = throughShell ? await shell.exec([command.name, ...args].join(" ")) : await command.execute({
        command: command.name, args: carrier.args, argumentValues: carrier, fs: fs, cwd: "/", env: {},
        signal: new AbortController().signal, stdin: (async function* () {})(),
        stdout: { async write(bytes) { output.push(bytes.slice()); } },
        stderr: { async write(bytes) { errors.push(bytes.slice()); } }
      });
      const stderr = "stderr" in result ? result.stderr : Buffer.concat(errors).toString();
      assert.equal(result.exitCode, 1);
      assert.ok(stderr.includes(`${command.name}:`), stderr);
      assert.ok(stderr.includes("/input.pdf"), stderr);
      assert.ok(stderr.includes("Unexpected closing parenthesis"), stderr);
      assert.equal("stdout" in result ? result.stdout : Buffer.concat(output).toString(), "");
      assert.deepEqual(await readFuseFile(fs, "/input.pdf"), saved);
      assert.deepEqual(input, saved);
      for (const path of seeded) assert.deepEqual(await readFuseFile(fs, path), sentinel);
    } finally { await shell.dispose(); }
  });
}

test("buffered async and sync APIs preserve typed malformed-content errors and input maps", async () => {
  const input = pdf(), saved = input.slice(), sentinel = new TextEncoder().encode("existing output");
  const files = new Map([["/input.pdf", input], ["/output.xml", sentinel], ["/image-000.ppm", sentinel]]);
  const expected = (error: unknown) => error instanceof PdfError && error.code === "E_PARSE" && error.message.includes("Unexpected closing parenthesis");
  assert.throws(() => extractPdfToTextBytes(input), expected);
  await assert.rejects(runPdftotextCli(["/input.pdf", "-"], files), expected);
  assert.throws(() => runPdftohtmlCliSync(["-xml", "-i", "/input.pdf", "/output.xml"], files), expected);
  await assert.rejects(runPdftohtmlCli(["-xml", "-i", "/input.pdf", "/output.xml"], files), expected);
  assert.throws(() => runPdfimagesCliSync(["/input.pdf", "/image"], files), expected);
  await assert.rejects(runPdfimagesCli(["/input.pdf", "/image"], files), expected);
  assert.deepEqual(input, saved);
  assert.deepEqual([...files.keys()], ["/input.pdf", "/output.xml", "/image-000.ppm"]);
  assert.equal(files.get("/output.xml"), sentinel);
  assert.equal(files.get("/image-000.ppm"), sentinel);
});

test("healthy pages still extract through Shell", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input.pdf", pdf(false));
  const shell = new Shell({ fs: fs }).use(pdftotextCommands()).use(pdfimagesCommands());
  try {
    for (const command of ["pdftotext /input.pdf -", "pdftohtml -xml -i -stdout /input.pdf", "pdfimages -list /input.pdf"]) {
      const result = await shell.exec(command);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stderr, "");
      assert.ok(result.stdout.includes(command.startsWith("pdfimages") ? "page" : "Healthy page"), result.stdout);
    }
  } finally { await shell.dispose(); }
});
