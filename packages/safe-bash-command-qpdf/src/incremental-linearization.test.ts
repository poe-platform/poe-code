import { mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createQpdfCommand, runQpdfCli, runQpdfCliSync } from "./index.js";

// Apache PDFBox (Apache-2.0), commit 289a0b2c5bb15f5657ec8caa12da34532bf72cb9:
// pdfbox/src/test/resources/org/apache/pdfbox/pdmodel/interactive/form/MultilineFields.pdf.
const incremental = readFileSync(new URL("./fixtures/incremental-linearized.pdf", import.meta.url));
const renamed = Buffer.from(incremental);
renamed.write("/LinearizXd", renamed.indexOf("/Linearized"));
const active = incremental.subarray(0, 527601);
const valid = readFileSync(new URL("./fixtures/linearized.pdf", import.meta.url));
const edited = PdfDocument.load(valid);
edited.setTitle("Incremental revision");
const saved = edited.save({ incremental: true });

it("pins the incremental Adobe PDF and its current page and form fields", () => {
  assert.equal(createHash("sha256").update(incremental).digest("hex"), "683af3f0d82eb9ac46e9f9fc72068b720615b944b5355c8cb5d32e879d466e08");
  const doc = PdfDocument.load(incremental);
  assert.equal(doc.getPageCount(), 1);
  assert.equal(doc.getFormFields().length, 24);
});

for (const mode of ["sync", "async", "command"] as const) {
  for (const [name, input, linearized, warnings] of [
    ["incremental Adobe revision", incremental, false, false],
    ["renamed stale marker", renamed, false, false],
    ["incrementally saved native output", saved, false, false],
    ["active malformed Adobe revision", active, true, true],
    ["valid native linearization", valid, true, false]
  ] as const) for (const flag of ["--check", "--check-linearization", "--show-linearization"]) {
    it(`${flag} recognizes ${name} (${mode})`, async () => {
      const before = Buffer.from(input), args = [flag, "in.pdf"];
      const files = new Map<string, Uint8Array>([["in.pdf", input]]);
      const fs = createMemoryFuseFileSystem();
      await mkdirFusePath(fs, "/scratch"); await writeFuseFile(fs, "/in.pdf", input);
      let result;
      if (mode === "sync") result = runQpdfCliSync(args, files);
      else if (mode === "async") result = await runQpdfCli(args, files);
      else {
        const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
        const guarded = new Proxy(fs, { get(target, key) {
          if (key === "readFile" || key === "writeFile") return () => { throw new Error("Whole-file I/O forbidden"); };
          const value = Reflect.get(target, key); return typeof value === "function" ? value.bind(target) : value;
        } });
        const execution = await createQpdfCommand().execute({ command: "qpdf", args, cwd: "/", env: { TMPDIR: "/scratch" }, fs: guarded,
          signal: new AbortController().signal, stdin: (async function* () {})(),
          stdout: { async write(bytes) { stdout.push(bytes.slice()); } }, stderr: { async write(bytes) { stderr.push(bytes.slice()); } } });
        result = { ...execution, stdout: Buffer.concat(stdout).toString(), stderr: Buffer.concat(stderr).toString() };
      }
      assert.equal(result.exitCode, warnings ? 3 : 0, result.stderr);
      if (warnings) {
        assert.ok(result.stderr.includes("WARNING:"), result.stderr);
        assert.ok(!result.stderr.includes("file size mismatch"), result.stderr);
      } else assert.equal(result.stderr, "");
      if (flag === "--check") assert.ok(result.stdout.includes(`File is ${linearized ? "" : "not "}linearized\n`), result.stdout);
      else if (!linearized) assert.equal(result.stdout, "in.pdf is not linearized\n");
      else if (flag === "--check-linearization" && !warnings) assert.equal(result.stdout, "in.pdf: no linearization errors\n");
      assert.ok(before.equals(input));
      assert.ok(before.equals(await readFuseFile(fs, "/in.pdf")));
      assert.deepEqual(await readFuseDirectory(fs, "/scratch"), []);
    });
  }
}
