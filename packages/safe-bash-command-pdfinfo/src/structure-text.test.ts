import { readFuseDirectory, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createPdfinfoCommand, inspectPdfBytes, runPdfinfoCli } from "./index.js";

for (const retained of [false, true]) {
  it(`preserves trailing structure text spaces through the ${retained ? "retained command" : "buffered API"}`, async () => {
    const bytes = await readFile(new URL("../../pdf-ast/src/fixtures/pdfjs-issue17069.pdf", import.meta.url));
    const args = ["-struct-text", "in.pdf"];
    let stdout = "", stderr = "", exitCode: number;
    if (retained) {
      const fs = createMemoryFuseFileSystem();
      await writeFuseFile(fs, "/in.pdf", bytes);
      const result = await createPdfinfoCommand().execute({
        command: "pdfinfo", args, cwd: "/", env: {}, fs: fs,
        signal: new AbortController().signal,
        stdin: { async *[Symbol.asyncIterator]() {} },
        stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
        stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } },
      });
      exitCode = result.exitCode;
    } else {
      ({ stdout, stderr, exitCode } = await runPdfinfoCli(args, new Map([["in.pdf", bytes]])));
    }
    assert.equal(exitCode, 0);
    assert.equal(stderr, "");
    const payloads = stdout.split("\n").map(line => line.trimStart())
      .filter(line => line.startsWith('"')).map(line => line.slice(1, -1));
    // Poppler 26.08.0 emits this payload; indentation and role labels are independent.
    assert.deepEqual(payloads, ["Test doc "]);
  });
}

for (const scope of ["crossed", "balanced"]) {
  it(`preserves marked text across ${scope} graphics scopes in all routes`, async () => {
    // ASCII controls derived from veraPDF corpus bb75f4f, 8.4.4-t02-pass-j.pdf.
    // Native Poppler pdfinfo -struct-text prints this exact output for both.
    const bytes = await readFile(new URL(`./fixtures/ascii-${scope}.pdf`, import.meta.url));
    const args = ["-struct-text", "in.pdf"];
    const expected = { exitCode: 0, stderr: "", stdout: 'Document\n  P (block)\n    "Readable ASCII"\n' };
    assert.deepEqual(inspectPdfBytes(bytes, args), expected);
    assert.deepEqual(await runPdfinfoCli(args, new Map([["in.pdf", bytes]])), expected);
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/in.pdf", bytes);
    let stdout = "", stderr = "";
    const result = await createPdfinfoCommand().execute({
      command: "pdfinfo", args, cwd: "/", env: {}, fs: fs,
      signal: new AbortController().signal,
      stdin: { async *[Symbol.asyncIterator]() {} },
      stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
      stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } },
    });
    assert.deepEqual({ exitCode: result.exitCode, stdout, stderr }, expected);
    assert.deepEqual(await readFuseDirectory(fs, "/tmp"), []);
  });
}
