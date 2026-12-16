import assert from "node:assert/strict";
import { test } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments } from "safe-bash-contracts";
import { createPdftotextCommand, extractPdfToTextBytes, runPdftotextCli } from "./index.js";

const passwordError = "Command Line Error: Incorrect password\n";
const originalOutput = new TextEncoder().encode("existing output");
const expectedText = "Protected text\n\n\f";

// Owner and user flags authenticate their respective roles, as in pdftohtml.
// Text extraction intentionally ignores copy restrictions after authentication.
for (const revision of [3, 6] as const) {
  const doc = PdfDocument.create(); doc.addPage().drawText("Protected text", { x: 10, y: 100 });
  const input = doc.save({ encrypt: { revision, userPassword: "reader", ownerPassword: "owner", permissions: { copy: false } } });
  const cases = [
    { args: ["-opw", "wrong", "-upw", "reader"], success: true },
    { args: ["-upw", "reader", "-opw", "wrong"], success: true },
    { args: ["-opw", "owner", "-upw", "wrong"], success: true },
    { args: ["-opw", "reader", "-upw", "reader"], success: true },
    { args: ["-upw", "reader"], success: true },
    { args: ["-opw", "owner"], success: true },
    { args: ["-upw", "owner"], success: false },
    { args: ["-opw", "reader"], success: false },
    { args: ["-opw", "wrong", "-upw", "wrong"], success: false },
    { args: ["-q", "-opw", "wrong", "-upw", "wrong"], success: false },
    { args: [], success: false }
  ];
  for (const route of ["retained", "buffered"]) for (const scenario of cases) {
    test(`text password roles R${revision}, ${route}, ${scenario.args.join(" ")}`, async () => {
      let output: Uint8Array, stderr = "", exitCode: number;
      if (route === "retained") {
        const fs = createMemoryFuseFileSystem();
        await writeFuseFile(fs, "/input.pdf", input); await writeFuseFile(fs, "/output.txt", originalOutput);
        const carrier = createCommandArguments([...scenario.args, "/input.pdf", "/output.txt"]);
        let stdout = "";
        const result = await createPdftotextCommand().execute({
          command: "pdftotext", args: carrier.args, argumentValues: carrier, cwd: "/", env: { TMPDIR: "/scratch" }, fs,
          stdin: (async function* () {})(), signal: new AbortController().signal,
          stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
          stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
        });
        exitCode = result.exitCode; output = await readFuseFile(fs, "/output.txt");
        assert.equal(stdout, "");
        assert.deepEqual(await readFuseFile(fs, "/input.pdf"), input);
        assert.deepEqual(await readFuseDirectory(fs, "/scratch"), []);
      } else {
        const result = extractPdfToTextBytes(input, scenario.args);
        ({ exitCode, stderr } = result); output = new TextEncoder().encode(result.output);
      }
      assert.equal(exitCode, scenario.success ? 0 : 1, stderr);
      assert.equal(stderr, scenario.success || scenario.args.includes("-q") ? "" : passwordError);
      assert.deepEqual(output, scenario.success ? new TextEncoder().encode(expectedText) : route === "retained" ? originalOutput : new Uint8Array());
    });
  }
  test(`async text CLI falls back to the user password R${revision}`, async () => {
    const result = await runPdftotextCli(["-opw", "wrong", "-upw", "reader", "input.pdf", "-"], new Map([["input.pdf", input]]));
    assert.equal(result.exitCode, 0); assert.equal(result.stderr, ""); assert.equal(result.output, expectedText);
  });
}
