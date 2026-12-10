import { mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createQpdfCommand, runQpdfCli, runQpdfCliSync } from "./index.js";

// Source: https://github.com/corkami/pocs/blob/6d277c83efdceb6916ee8c6efe6ff0639cc6193f/pdf/syntax/whitespace/text-ws00max.pdf
// Original SHA256: 669ac1155b5d0fd828c1e8230ac031cab19a7aa16092ef158f74337970919685
// Corkami text-ws00max.pdf and the isolated controls from its native-normalized
// form: only xref line endings, or only ordinary body spaces, replaced by NUL.
const expectedText = PdfDocument.load(readFileSync(new URL("./fixtures/canonical.pdf", import.meta.url))).extractText();

for (const name of ["nul-original", "xref-nul", "canonical", "nul-valid"]) {
  for (const mode of ["check", "copy", "linearize"]) for (const option of ["", "--no-warn", "--warning-exit-0"]) {
    it(`${name}: ${mode} ${option} preserves qpdf recovery and output semantics`, async () => {
      const input = readFileSync(new URL(`./fixtures/${name}.pdf`, import.meta.url));
      const seed = new TextEncoder().encode("existing output");
      const args = mode === "check" ? ["--check", "in.pdf"] : ["in.pdf", "out.pdf", ...(mode === "linearize" ? ["--linearize"] : [])];
      if (option) args.push(option);
      const fatal = name === "nul-original", repaired = name === "xref-nul";
      const expected = fatal ? 2 : repaired && option !== "--warning-exit-0" ? 3 : 0;
      for (const route of ["async", "sync", "command"]) {
        let result: { exitCode: number; stderr: string }, output: Uint8Array;
        if (route === "command") {
          const fs = createMemoryFuseFileSystem();
          await mkdirFusePath(fs, "/scratch"); await writeFuseFile(fs, "/in.pdf", input); await writeFuseFile(fs, "/out.pdf", seed);
          const stderr: Uint8Array[] = [];
          const response = await createQpdfCommand().execute({ command: "qpdf", args, cwd: "/", env: { TMPDIR: "/scratch" }, fs: fs, signal: new AbortController().signal,
            stdin: (async function* () {})(), stdout: { async write() {} }, stderr: { async write(bytes) { stderr.push(bytes.slice()); } } });
          result = { exitCode: response.exitCode, stderr: Buffer.concat(stderr).toString() };
          output = await readFuseFile(fs, "/out.pdf");
          assert.deepEqual(await readFuseDirectory(fs, "/scratch"), []);
        } else {
          const files = new Map<string, Uint8Array>([["in.pdf", input], ["out.pdf", seed]]);
          result = await (route === "sync" ? runQpdfCliSync : runQpdfCli)(args, files);
          output = files.get("out.pdf")!;
        }
        assert.equal(result.exitCode, expected, `${route}: ${result.stderr}`);
        if (fatal) assert.ok(result.stderr.length > 0);
        else if (repaired && option !== "--no-warn") assert.ok(result.stderr.includes("reconstructing cross-reference table"), result.stderr);
        else assert.equal(result.stderr, "");
        if (fatal || mode === "check") assert.deepEqual(output, seed);
        else {
          const document = PdfDocument.load(output);
          assert.equal(document.getPageCount(), 1);
          assert.ok(expectedText.includes("http"));
          assert.equal(document.extractText(), expectedText);
          const checked = runQpdfCliSync(["--check", "out.pdf"], new Map([["out.pdf", output]]));
          assert.equal(checked.exitCode, 0, checked.stderr);
        }
      }
    });
  }
}
