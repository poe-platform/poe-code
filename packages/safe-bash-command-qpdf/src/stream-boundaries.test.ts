import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createQpdfCommand, runQpdfCli, runQpdfCliSync } from "./index.js";

const { cases } = JSON.parse(readFileSync(new URL("./fixtures/stream-boundaries.json", import.meta.url), "utf8")) as {
  cases: Record<string, { pdf: string; stream: string; status: number }>;
};

for (const [name, fixture] of Object.entries(cases)) for (const route of ["sync", "async", "retained"] as const) {
  it(`matches native QPDF stream boundaries: ${name}, ${route}`, async () => {
    const input = Buffer.from(fixture.pdf, "base64");
    const expected = Buffer.from(fixture.stream, "hex");
    const files = new Map<string, Uint8Array>([["in.pdf", input.slice()]]);
    const fs = createMemoryFuseFileSystem();
    await mkdirFusePath(fs, "/scratch");
    await writeFuseFile(fs, "/in.pdf", input);
    for (const flags of [["--check"], ["--show-object=4"], ["--show-object=4", "--raw-stream-data"], ["-"], ["--pages", ".", "1", "--", "-"], ["--empty", "--pages", "in.pdf", "1", "--", "-"]]) {
      const args = flags[0] === "--empty" ? flags : ["in.pdf", ...flags];
      let status: number, stderr: string, stdout: Uint8Array;
      if (route === "retained") {
        const output: Uint8Array[] = [], diagnostics: Uint8Array[] = [];
        const result = await createQpdfCommand().execute({
          command: "qpdf", args, cwd: "/", env: { TMPDIR: "/scratch" }, fs,
          signal: new AbortController().signal, stdin: (async function* () {})(),
          stdout: { async write(bytes) { output.push(bytes.slice()); } },
          stderr: { async write(bytes) { diagnostics.push(bytes.slice()); } }
        });
        status = result.exitCode; stderr = Buffer.concat(diagnostics).toString(); stdout = Buffer.concat(output);
      } else {
        const result = await (route === "sync" ? runQpdfCliSync : runQpdfCli)(args, files);
        status = result.exitCode; stderr = result.stderr; stdout = result.stdoutBytes ?? Buffer.from(result.stdout);
      }
      assert.equal(status, fixture.status, `${args}: ${stderr}`);
      if (fixture.status === 3) assert.ok(stderr.includes("Recovered stream length"), stderr);
      else assert.equal(stderr, "");
      if (flags.includes("--raw-stream-data")) assert.deepEqual(Buffer.from(stdout), expected);
      if (flags.at(-1) === "-") {
        // Reopen and decode the referenced page content; compression and object IDs may differ.
        const output = PdfDocument.load(route === "retained" ? stdout : files.get("-")!);
        assert.equal(output.getPageCount(), 1);
        assert.deepEqual(Buffer.from(output.getPage(0).getRawContentStream()), expected);
      }
      assert.deepEqual(files.get("in.pdf"), input);
      assert.deepEqual(await readFuseFile(fs, "/in.pdf"), new Uint8Array(input));
      assert.deepEqual(await readFuseDirectory(fs, "/scratch"), []);
    }
  });
}

for (const [name, fixture] of Object.entries(cases)) it(`preserves default PDF repair boundaries: ${name}`, () => {
  const input = Buffer.from(fixture.pdf, "base64");
  const original = input.slice();
  const document = PdfDocument.load(input, { recovery: "repair" });
  const expected = fixture.status === 3 ? Buffer.from("A\x00\xff endstream ignored\r\nreal payload", "latin1") : Buffer.from(fixture.stream, "hex");
  assert.deepEqual(Buffer.from(document.getPage(0).getRawContentStream()), expected);
  assert.deepEqual(input, original);
});
