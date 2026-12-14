import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";
import cases from "./fixtures/docx-space-only/metrics.json" with {type: "json"};

const near = (actual: number, expected: number) => assert.ok(Math.abs(actual - expected) < 0.06, `${actual} != ${expected}`);
// Direct DOCX PDFs recorded from LibreOffice WASM 2.7.2, not ODT rereads.
for (const route of ["sync", "async", "file", "command"]) for (const sample of cases)
it(`paints preserved single-space paragraphs: ${sample.id} (${route})`, async () => {
  const page = (await convert(sample.id, route))!;
  assert.equal(page.glyphs.map(g => g.unicode).join(""), sample.text);
  for (const glyph of page.glyphs) {
    assert.equal(glyph.fontSize, sample.size);
    near(glyph.matrix[4], 90.1);
    near(glyph.baselineY, 792 - 82.3);
  }
  assert.equal(page.paths.length, sample.drawings.length);
  page.paths.forEach((path, index) => {
    const expected = sample.drawings[index]!;
    if (expected.fill) {
      assert.deepEqual(path.fillColor, {r: 1, g: 1, b: 0});
      const rect = path.segments[0]!;
      assert.equal(rect.kind, "rect");
      if (rect.kind !== "rect") throw new Error("expected background rectangle");
      [rect.x, 792 - rect.y - rect.height, rect.x + rect.width, 792 - rect.y].forEach((value, coordinate) => near(value, expected.rect[coordinate]!));
    } else {
      const [start, end] = path.segments;
      assert.equal(start?.kind, "move"); assert.equal(end?.kind, "line");
      if (start?.kind !== "move" || end?.kind !== "line") throw new Error("expected underline");
      [start.x, 792 - start.y, end.x, 792 - end.y].forEach((value, coordinate) => near(value, expected.rect[coordinate]!));
      near(path.strokeWidth, expected.width!);
    }
  });
});
for (const failure of ["cancellation", "output limit"] as const) it(`keeps space-only output atomic on ${failure}`, async () => {await convert(cases[0]!.id, "command", failure);});

async function convert(name: string, route: string, failure?: "cancellation" | "output limit") {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/docx-space-only/${name}.docx`, import.meta.url)));
  const original = input.slice(), previous = Uint8Array.of(1, 2, 3);
  const backing = createMemoryFuseFileSystem(), scratch = new Set<unknown>();
  const fs = {...backing,
    async createAnonymous(...args: Parameters<NonNullable<typeof backing.createAnonymous>>) {const entry = await backing.createAnonymous!(...args); scratch.add(entry.fh); return entry;},
    async release(...args: Parameters<typeof backing.release>) {scratch.delete(args[1]); return backing.release(...args);},
    async read(...args: Parameters<typeof backing.read>) {assert.ok(args[3] <= 16384); return backing.read(...args);},
    async write(...args: Parameters<NonNullable<typeof backing.write>>) {assert.ok(args[3].length <= 16384); return backing.write!(...args);}
  };
  const files = new Map([["/input.docx", input], ["/input.pdf", previous]]);
  try {
    for (const [path, bytes] of files) await writeFuseFile(backing, path, bytes);
    const controller = new AbortController(), args = ["--headless", "--convert-to", "pdf", "/input.docx"];
    let diagnostic = "";
    const io = {stdout: {async write() { if (failure === "cancellation") controller.abort(); }},
      stderr: {async write(bytes: Uint8Array) { diagnostic += new TextDecoder().decode(bytes); }}};
    const execute = async () => route === "sync" ? runSofficeCliSync(args, files)
      : route === "async" ? await runSofficeCli(args, files)
      : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io})
      : await createSofficeCommand({limits: failure === "output limit" ? {maxOutputBytes: 1} : {}}).execute({
        command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
        signal: controller.signal, stdin: toByteSource(""), ...io});
    if (failure) await assert.rejects(execute, failure === "cancellation" ? {name: "AbortError"} : {message: "Output byte limit exceeded"});
    else {
      const result = await execute();
      assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : diagnostic);
    }
    assert.equal(scratch.size, 0);
    assert.deepEqual(input, original);
    assert.deepEqual(files.get("/input.docx"), original);
    assert.deepEqual(await readFuseFile(backing, "/input.docx"), original);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.pdf"]);
    if (failure) { assert.deepEqual(await readFuseFile(backing, "/input.pdf"), previous); return; }
    const pdf = PdfDocument.load(route === "sync" || route === "async" ? files.get("/input.pdf")! : await readFuseFile(backing, "/input.pdf"));
    assert.equal(pdf.pageCount, 1);
    return pdf.getPage(0).evaluateDisplayList();
  } finally { await fs.destroy(); }
}
