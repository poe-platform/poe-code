import assert from "node:assert/strict";
import { test } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments } from "safe-bash-contracts";
import { createPdftotextCommand, runPdftotextCli } from "./index.js";

const doc = PdfDocument.create();
const page = doc.addPage([216, 144]);
page.drawText("left", { x: 20, y: 120, size: 12 });
page.drawText("right", { x: 130, y: 120, size: 12 });
const input = doc.save();
const sentinel = new TextEncoder().encode("KEEP");
const valid = ["8", "8.0", "8e0", "8E+0", "80e-1", ".8e1", "8.e0", "+8", "10", "10.0", "1e1"];
const invalid = ["10junk", "junk", "1e", "0x10", "", "NaN", "Infinity", "1e309", "8\n", undefined];

for (const operand of [...valid, ...invalid]) {
  const exitCode = operand !== undefined && valid.includes(operand) ? 0 : 99;
  const argv = ["/input.pdf", "/out.txt", "-fixed", ...(operand === undefined ? [] : [operand])];

  test(`buffered -fixed ${JSON.stringify(operand)}`, async () => {
    const files = new Map([["/input.pdf", input.slice()], ["/out.txt", sentinel.slice()]]);
    const result = await runPdftotextCli(argv, files);
    assert.equal(result.exitCode, exitCode, result.stderr);
    if (exitCode === 99) {
      assert.match(result.stderr, /-fixed/);
      assert.equal(result.output, "");
    } else {
      assert.equal(result.stderr, "");
      assert.match(result.output, /left +right/);
    }
    assert.deepEqual(files.get("/input.pdf"), input);
    assert.deepEqual(files.get("/out.txt"), sentinel);
  });

  test(`command -fixed ${JSON.stringify(operand)} preserves files on error`, async () => {
    const fs = createMemoryFuseFileSystem();
    try {
      await writeFuseFile(fs, "/input.pdf", input);
      await writeFuseFile(fs, "/out.txt", sentinel);
      const args = createCommandArguments(argv);
      const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
      const result = await createPdftotextCommand().execute({
        command: "pdftotext", args: args.args, argumentValues: args, cwd: "/", env: {}, fs,
        stdin: (async function* () {})(), signal: new AbortController().signal,
        stdout: { async write(bytes) { stdout.push(bytes.slice()); } },
        stderr: { async write(bytes) { stderr.push(bytes.slice()); } },
      });
      assert.equal(result.exitCode, exitCode, Buffer.concat(stderr).toString());
      assert.equal(Buffer.concat(stdout).length, 0);
      const output = await readFuseFile(fs, "/out.txt");
      if (exitCode === 99) {
        assert.match(Buffer.concat(stderr).toString(), /-fixed/);
        assert.deepEqual(output, sentinel);
      } else {
        assert.equal(Buffer.concat(stderr).length, 0);
        assert.match(new TextDecoder().decode(output), /left +right/);
      }
      assert.deepEqual(await readFuseFile(fs, "/input.pdf"), input);
    } finally {
      await fs.destroy();
    }
  });
}
