import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createCommandArguments } from "safe-bash-contracts";
import { parseHtmlArguments } from "./html-arguments.js";
import { createPdftohtmlCommand, runPdftohtmlCliSync } from "./index.js";

// Poppler utils/pdftohtml.cc declares -f/-l as argInt, accepts at most two
// operands, and exits 1 for argument errors. Keep the package's concise errors.
for (const flag of ["-f", "-l"]) {
  for (const value of ["1.5", "nonsense", "1.0", "1e2", "0x10", "Infinity", " 2", "2 ", "", "+", "9007199254740992", undefined]) {
    test(`pdftohtml rejects ${flag} ${JSON.stringify(value)}`, () => {
      assert.deepEqual(parseHtmlArguments(["input.pdf", flag, ...(value === undefined ? [] : [value])]), {
        exitCode: 1, stdout: "", stderr: `Command Line Error: Invalid ${flag} page number\n`
      });
    });
  }
}

for (const separator of [[], ["--"]]) {
  test(`pdftohtml rejects excess operands (${separator})`, () => {
    assert.deepEqual(parseHtmlArguments([...separator, "input.pdf", "output.html", "extra.html"]), {
      exitCode: 1, stdout: "", stderr: "Usage: pdftohtml [options] <PDF-file> [<html-file>]\n"
    });
  });
}

for (const [flags, firstPage, lastPage] of [
  [[], 1, 0], [["-f", "+02", "-l", "003"], 2, 3], [["-f", "-2", "-l", "-3"], 1, 0]
] as const) {
  test(`pdftohtml preserves integer page arguments (${flags})`, () => {
    const plan = parseHtmlArguments([...flags, "--", "input.pdf", "output.html"]);
    assert.ok(!("exitCode" in plan));
    assert.equal(plan.firstPage, firstPage);
    assert.equal(plan.lastPage, lastPage);
    assert.equal(plan.outPath, "output.html");
  });
}

for (const invalid of [undefined, "page", "operand"]) {
  test(`pdftohtml entry points validate arguments before publishing (${invalid ?? "valid"})`, async () => {
    const doc = PdfDocument.create();
    doc.addPage().drawText("First page", { x: 20, y: 100 });
    doc.addPage().drawText("Second page", { x: 20, y: 100 });
    const input = doc.save(), previous = new TextEncoder().encode("existing output");
    const args = ["-xml", "-i", "-f", invalid === "page" ? "nonsense" : "+2", "-l", "2", "/input.pdf", "/output.xml"];
    if (invalid === "operand") args.push("/extra.xml");
    const files = new Map([["/input.pdf", input], ["/output.xml", previous]]);
    const result = runPdftohtmlCliSync(args, files);
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/input.pdf", input);
    await writeFuseFile(fs, "/output.xml", previous);
    const directory = await readFuseDirectory(fs, "/");
    const carrier = createCommandArguments(args), stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
    const retained = await createPdftohtmlCommand().execute({
      command: "pdftohtml", args: carrier.args, argumentValues: carrier, cwd: "/", env: { TMPDIR: "/scratch" }, fs,
      stdin: (async function* () { yield assert.fail("file input must not consume stdin"); })(),
      signal: new AbortController().signal,
      stdout: { async write(bytes) { stdout.push(bytes.slice()); } },
      stderr: { async write(bytes) { stderr.push(bytes.slice()); } }
    });
    assert.equal(result.exitCode, invalid ? 1 : 0);
    assert.equal(retained.exitCode, result.exitCode);
    assert.equal(result.stdout, "");
    assert.equal(Buffer.concat(stdout).toString(), "");
    assert.equal(result.stderr, invalid === "page" ? "Command Line Error: Invalid -f page number\n"
      : invalid === "operand" ? "Usage: pdftohtml [options] <PDF-file> [<html-file>]\n" : "");
    assert.equal(Buffer.concat(stderr).toString(), result.stderr);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), input);
    assert.deepEqual(await readFuseFile(fs, "/output.xml"), files.get("/output.xml"));
    if (invalid) {
      assert.deepEqual(files.get("/output.xml"), previous);
      assert.deepEqual(await readFuseDirectory(fs, "/"), directory);
    } else {
      const output = new TextDecoder().decode(files.get("/output.xml"));
      assert.ok(output.includes("Second page"));
      assert.ok(!output.includes("First page"));
      assert.deepEqual(await readFuseDirectory(fs, "/scratch"), []);
    }
  });
}
