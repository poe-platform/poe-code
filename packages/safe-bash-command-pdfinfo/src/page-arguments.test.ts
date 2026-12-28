import assert from "node:assert/strict";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createPdfinfoCommand, runPdfinfoCli } from "./index.js";

const doc = PdfDocument.create();
for (const width of [100, 200, 300]) doc.addPage([width, 400]);
const pdf = doc.save();
const brokenPdf = new TextEncoder().encode("not a PDF");

const runners = {
  buffered: (args: string[], input: Uint8Array) => runPdfinfoCli(args, new Map([["in.pdf", input]])),
  retained: async (args: string[], input: Uint8Array) => {
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/in.pdf", input);
    let stdout = "", stderr = "";
    const result = await createPdfinfoCommand().execute({
      command: "pdfinfo", args, cwd: "/", env: {}, fs,
      signal: new AbortController().signal,
      stdin: { async *[Symbol.asyncIterator]() {} },
      stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
      stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } },
    });
    return { ...result, stdout, stderr };
  },
};

for (const [api, run] of Object.entries(runners)) {
  for (const flag of ["-f", "-l"]) {
    for (const value of ["2junk", "2.5", "2e0", "0x2", " 2", "2 ", "2\n", "", "+", "-"]) {
      it(`${api} rejects ${flag} ${JSON.stringify(value)} before PDF inspection`, async () => {
        for (const input of [pdf, brokenPdf]) {
          assert.deepEqual(await run([flag, value, "-box", "in.pdf"], input), {
            exitCode: 99,
            stdout: "",
            stderr: `Invalid ${flag} page number\n`,
          });
        }
      });
    }

    it(`${api} rejects a missing ${flag} operand`, async () => {
      assert.deepEqual(await run(["in.pdf", flag], pdf), {
        exitCode: 99, stdout: "", stderr: `Invalid ${flag} page number\n`,
      });
    });

    it(`${api} reaches PDF inspection with valid ${flag} and failing input`, async () => {
      const result = await run([flag, "2", "-box", "in.pdf"], brokenPdf);
      assert.equal(result.exitCode, 1);
      assert.equal(result.stdout, "");
      assert.match(result.stderr, /Syntax Error/);
    });

    for (const value of ["2", "+2"]) {
      it(`${api} preserves page selection for ${flag} ${value}`, async () => {
        const bounds = flag === "-f" ? ["-l", "3"] : ["-f", "1"];
        const result = await run([...bounds, flag, value, "-box", "in.pdf"], pdf);
        assert.equal(result.exitCode, 0);
        assert.equal(result.stderr, "");
        const pages = flag === "-f" ? [2, 3] : [1, 2];
        assert.deepEqual(result.stdout.split("\n").filter(line => /^Page.* size:/.test(line)),
          pages.map(page => `Page    ${page} size:  ${page * 100} x 400 pts`));
      });
    }
  }

  for (const value of ["0", "+0", "-0", "-2"]) {
    it(`${api} preserves zero/default and negative bounds for ${value}`, async () => {
      const first = await run(["-f", value, "-box", "in.pdf"], pdf);
      assert.deepEqual(first, await run(["-box", "in.pdf"], pdf));
      const last = await run(["-l", value, "-box", "in.pdf"], pdf);
      assert.equal(last.exitCode, 0);
      assert.equal(last.stderr, "");
      if (value === "-2") {
        assert.deepEqual(last.stdout.split("\n").filter(line => /^Page.* size:/.test(line)),
          [1, 2, 3].map(page => `Page    ${page} size:  ${page * 100} x 400 pts`));
      } else {
        assert.deepEqual(last, first);
      }
    });
  }
}
