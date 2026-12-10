import { mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import { it } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { PdfDocument, dictGet } from "@poe-code/pdf-ast";
import { createQpdfCommand, runQpdfCli, runQpdfCliSync } from "./index.js";

// Build the input independently of the writer under test, including literal and
// escaped UTF-8, a multibyte dictionary key, delimiters, and a literal #C3 name.
const names = ["plain", "accenté", "漢😀", " /()<>[]{}%", "#C3"];
const key = "clé漢😀";
const objects = [
  `<< /Type /Catalog /Pages 2 0 R /clé漢😀 [/plain /accent#c3#a9 /漢😀 /#20#2f#28#29#3c#3e#5b#5d#7b#7d#25 /#23C3] >>`,
  "<< /Type /Pages /Count 0 /Kids [] >>",
];
let pdf = "%PDF-1.7\n";
const offsets = [0];
for (const [index, body] of objects.entries()) {
  offsets.push(Buffer.byteLength(pdf));
  pdf += `${index + 1} 0 obj\n${body}\nendobj\n`;
}
const xref = Buffer.byteLength(pdf);
pdf += `xref\n0 3\n0000000000 65535 f \n${offsets.slice(1).map(offset => `${String(offset).padStart(10, "0")} 00000 n \n`).join("")}trailer\n<< /Size 3 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
const input = new TextEncoder().encode(pdf);

for (const route of ["async", "sync", "command"] as const) {
  for (const operation of ["rewrite", "json1", "json2"] as const) {
    it(`preserves UTF-8 names through ${route} ${operation}`, async () => {
      const args = operation === "rewrite" ? ["in.pdf", "out.pdf"] : [`--json=${operation === "json1" ? 1 : 2}`, "in.pdf"];
      let output: Uint8Array | undefined;
      let stdout: string;
      if (route === "command") {
        const fs = createMemoryFuseFileSystem();
        await mkdirFusePath(fs, "/scratch");
        await writeFuseFile(fs, "/in.pdf", input);
        const chunks: Uint8Array[] = [], errors: Uint8Array[] = [];
        const result = await createQpdfCommand().execute({ command: "qpdf", args, cwd: "/", env: { TMPDIR: "/scratch" }, fs: fs,
          signal: new AbortController().signal, stdin: (async function* () {})(),
          stdout: { async write(bytes: Uint8Array) { chunks.push(bytes.slice()); } },
          stderr: { async write(bytes: Uint8Array) { errors.push(bytes.slice()); } } });
        assert.equal(result.exitCode, 0, Buffer.concat(errors).toString());
        stdout = Buffer.concat(chunks).toString();
        if (operation === "rewrite") output = await readFuseFile(fs, "/out.pdf");
        assert.deepEqual(await readFuseDirectory(fs, "/scratch"), []);
      } else {
        const files = new Map([["in.pdf", input]]);
        const result = await (route === "sync" ? runQpdfCliSync : runQpdfCli)(args, files);
        assert.equal(result.exitCode, 0, result.stderr);
        stdout = result.stdout;
        output = files.get("out.pdf");
      }
      if (operation === "rewrite") {
        const doc = PdfDocument.load(output!);
        const catalog = doc.cos.resolve(dictGet(doc.cos.revisions[0]!.trailer, "Root"));
        assert.equal(catalog?.kind, "dict");
        if (catalog?.kind !== "dict") throw new Error("Missing catalog");
        const entry = catalog.entries.find(entry => entry.key.decoded === key);
        assert.deepEqual(entry?.key.rawBytes, new TextEncoder().encode(key));
        assert.equal(entry?.value.kind, "array");
        if (entry?.value.kind !== "array") throw new Error("Missing names");
        assert.deepEqual(entry.value.items.map(node => {
          assert.equal(node.kind, "name");
          return node.kind === "name" ? Array.from(node.rawBytes) : [];
        }), names.map(name => Array.from(new TextEncoder().encode(name))));
      } else {
        const expected = await runQpdfCli(args, new Map([["in.pdf", input]]));
        assert.deepEqual(JSON.parse(stdout), JSON.parse(expected.stdout));
        if (operation === "json2") {
          assert.ok(stdout.includes("accenté"));
          assert.ok(stdout.includes("漢😀"));
        }
        assert.ok(!stdout.includes("�"));
      }
    });
  }
}
