import { readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import { test } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments } from "safe-bash-contracts";
import { parseHtmlArguments } from "./html-arguments.js";
import { createPdftohtmlCommand, runPdftohtmlCli, runPdftohtmlCliSync } from "./index.js";

for (const route of ["command", "async", "sync"]) {
  for (const option of ["-bogus", "--not-a-real-option"]) {
    for (const offset of [0, 3, 5]) {
      test(`unknown HTML option preserves files (${route}, ${option}, position ${offset})`, async () => {
        const doc = PdfDocument.create();
        doc.addPage().drawText("Preserve output", { x: 20, y: 100 });
        const input = doc.save(), seed = new TextEncoder().encode("QA-preserve-output-593\n");
        const files = new Map<string, Uint8Array>([["/input.pdf", input.slice()], ["/doc.html", seed.slice()]]);
        const args = ["-i", "-s", "-noframes", "/input.pdf", "/doc.html"];
        args.splice(offset, 0, option);
        let result;
        if (route === "command") {
          const fs = createMemoryFuseFileSystem();
          for (const [path, bytes] of files) await writeFuseFile(fs, path, bytes);
          const carrier = createCommandArguments(args);
          let stdout = "", stderr = "";
          const status = await createPdftohtmlCommand().execute({
            command: "pdftohtml", args: carrier.args, argumentValues: carrier, cwd: "/", env: {}, fs: fs,
            stdin: (async function* () { yield assert.fail("invalid options must not consume stdin"); })(),
            signal: new AbortController().signal,
            stdout: { async write(bytes: Uint8Array) { stdout += new TextDecoder().decode(bytes); } },
            stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
          });
          result = { ...status, stdout, stderr };
          for (const path of files.keys()) files.set(path, await readFuseFile(fs, path));
          assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["doc.html", "input.pdf"]);
        } else {
          result = await (route === "async" ? runPdftohtmlCli : runPdftohtmlCliSync)(args, files);
        }
        assert.notEqual(result.exitCode, 0);
        assert.equal(result.stdout, "");
        assert.ok(result.stderr.includes(`Unknown option '${option}'`), result.stderr);
        assert.deepEqual(files.get("/input.pdf"), input);
        assert.deepEqual(files.get("/doc.html"), seed);
        assert.equal(files.size, 2);
      });
    }
  }
}

test("HTML options retain stdin and end-of-options operands", () => {
  for (const [args, inputPath, outPath] of [
    [["-i", "-s", "-noframes", "-zoom", "2", "-", "doc.html"], "-", "doc.html"],
    [["-i", "-s", "-noframes", "-zoom", "2", "--", "-input.pdf", "-bogus"], "-input.pdf", "-bogus.html"]
  ] as const) {
    const plan = parseHtmlArguments(args);
    assert.ok(!("exitCode" in plan));
    assert.equal(plan.inputPath, inputPath);
    assert.equal(plan.outPath, outPath);
    assert.equal(plan.zoom, 2);
    assert.equal(plan.ignoreImages, true);
  }
  const plan = parseHtmlArguments([], true);
  assert.ok(!("exitCode" in plan));
  assert.equal(plan.inputPath, "-");
});
