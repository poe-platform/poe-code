import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments } from "safe-bash-contracts";
import { createQpdfCommand, runQpdfCliSync } from "./index.js";

// Recorded QPDF 12.4.3 results: real tokens are skipped; integer 45 stops inheritance.
const cases: { name: string; parent: string; leaf: string; delta: string; expected: number; cycle?: boolean; ancestor?: string; pageParent?: string }[] = JSON.parse(
  await readFile(new URL("./fixtures/rotation-inheritance.json", import.meta.url), "utf8")
);

for (const route of ["buffered", "split"] as const) for (const test of
  route === "split" ? cases.filter(test => ["p90-v90.5-+90", "p0-v90.0-+90"].includes(test.name)) : cases) {
  it(`${route}: rotation inheritance ${test.name}`, async () => {
    const bodies = [
      "<< /Type /Catalog /Pages 2 0 R >>",
      `<< /Type /Pages /Count 1 /Kids [3 0 R] /Rotate ${test.parent} /MediaBox [0 0 30 40] /Resources << >> ${(test.cycle || test.ancestor) ? "/Parent 7 0 R" : ""} >>`,
      `<< /Type /Page /Parent ${test.pageParent ?? "2 0 R"} /Contents 4 0 R /CropBox [1 2 28 37] ${test.leaf ? `/Rotate ${test.leaf}` : ""} >>`,
      "<< /Length 4 >>\nstream\nq Q\n\nendstream", "90", "90.0", `<< /Parent 2 0 R /Rotate ${test.ancestor ?? "null"} >>`
    ];
    let pdf = "%PDF-1.7\n";
    const offsets = [0];
    for (const [i, body] of bodies.entries()) { offsets.push(pdf.length); pdf += `${i + 1} 0 obj\n${body}\nendobj\n`; }
    const xref = pdf.length;
    pdf += `xref\n0 ${offsets.length}\n0000000000 65535 f \n` + offsets.slice(1).map(n => `${String(n).padStart(10, "0")} 00000 n \n`).join("");
    pdf += `trailer\n<< /Size ${offsets.length} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
    const input = Buffer.from(pdf), keep = Buffer.from("KEEP");
    const args = ["in.pdf", `--rotate=${test.delta}`, ...(route === "split" ? ["--split-pages"] : []), "out.pdf"];
    let output: Uint8Array;
    if (route === "buffered") {
      const files = new Map<string, Uint8Array>([["in.pdf", input], ["out.pdf", keep]]);
      const result = runQpdfCliSync(args, files);
      assert.deepEqual(result, { exitCode: 0, stdout: "", stderr: "" });
      output = files.get("out.pdf")!;
      assert.deepEqual(files.get("in.pdf"), input);
    } else {
      const fs = createMemoryFuseFileSystem();
      await mkdirFusePath(fs, "/scratch");
      await writeFuseFile(fs, "/in.pdf", input);
      await writeFuseFile(fs, "/out.pdf", keep);
      const carrier = createCommandArguments(args), errors: Uint8Array[] = [], stdout: Uint8Array[] = [];
      const result = await createQpdfCommand().execute({
        command: "qpdf", args: carrier.args, argumentValues: carrier, cwd: "/", env: { TMPDIR: "/scratch" }, fs,
        signal: new AbortController().signal, stdin: (async function* () {})(),
        stdout: { async write(bytes: Uint8Array) { stdout.push(bytes.slice()); } },
        stderr: { async write(bytes: Uint8Array) { errors.push(bytes.slice()); } }
      });
      assert.deepEqual([result.exitCode, Buffer.concat(stdout).toString(), Buffer.concat(errors).toString()], [0, "", ""]);
      output = await readFuseFile(fs, route === "split" ? "/out-1.pdf" : "/out.pdf");
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in.pdf")), input);
      assert.deepEqual(await readFuseDirectory(fs, "/scratch"), []);
    }
    const page = PdfDocument.load(output).getPage(0);
    assert.equal(page.getRotation(), test.expected);
    assert.deepEqual(page.getMediaBox(), [0, 0, 30, 40]);
    assert.deepEqual(page.getCropBox(), [1, 2, 28, 37]);
    assert.equal(Buffer.from(page.getRawContentStream()).toString(), "q Q\n");
  });
}
