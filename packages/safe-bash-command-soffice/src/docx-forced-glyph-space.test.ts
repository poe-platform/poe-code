import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";
import reference from "./fixtures/docx-forced-glyph-space/wasm-metrics.json" with {type: "json"};

// Recorded @matbee/libreoffice-converter 2.7.2 WASM, wrapper b72a3d5.
// Decode PDF glyphs: blank glyphs are invisible but must remain in the text.
for (const route of ["sync", "async", "file", "command"])
for (const sample of reference.filter(sample => route === "sync" || route === "async"
  || ["narrow-first-character-one-w160", "narrow-first-character-three-w160",
    "narrow-first-character-one-w161", "oversized-column-character-tight-w440"].includes(sample.name)))
it(`retains spaces after a forced glyph: ${sample.name} (${route})`, async () => {
  const page = (await convert(sample.name, route))!;
  assert.equal(page.glyphs.map(g => g.unicode).join(""), sample.glyphs.map(g => g[0]).join(""));
  const visible = page.glyphs;
  const expected = sample.glyphs;
  assert.equal(visible.length, expected.length);
  visible.forEach((glyph, index) => {
    const target = expected[index]!;
    const position = target.at(-1) as number[];
    const tolerance = 0.001;
    assert.ok(Math.abs(glyph.matrix[4] - position[0]!) < tolerance);
    assert.ok(Math.abs(glyph.baselineY - (792 - position[1]!)) < 0.001);
    assert.equal(glyph.fontSize, target[2]);
  });
});

for (const failure of ["cancellation", "output limit"] as const)
it(`keeps forced-glyph output atomic on ${failure}`, async () => {
  await convert("narrow-first-character-three-w160", "command", failure);
});

async function convert(name: string, route: string, failure?: "cancellation" | "output limit") {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/docx-forced-glyph-space/${name}.docx`, import.meta.url)));
  const original = input.slice(), previous = Uint8Array.of(1, 2, 3);
  const fs = createMemoryFuseFileSystem(), files = new Map([["/input.docx", input], ["/input.pdf", previous]]);
  try {
    for (const [path, bytes] of files) await writeFuseFile(fs, path, bytes);
    const read = fs.read.bind(fs), write = fs.write!.bind(fs);
    fs.read = async (...args) => { assert.ok(args[3] <= 16384); return read(...args); };
    fs.write = async (...args) => { assert.ok(args[3].length <= 16384); return write(...args); };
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
    fs.read = read; fs.write = write;
    assert.deepEqual(input, original);
    assert.deepEqual(files.get("/input.docx"), original);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.pdf"]);
    if (failure) { assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous); return; }
    const pdf = PdfDocument.load(route === "sync" || route === "async" ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf"));
    assert.equal(pdf.pageCount, 1);
    return pdf.getPage(0).evaluateDisplayList();
  } finally { await fs.destroy(); }
}
