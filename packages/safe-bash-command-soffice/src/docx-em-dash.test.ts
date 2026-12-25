import assert from "node:assert/strict";
import { it } from "node:test";
import { PagedStorage } from "@poe-code/safe-fs/storage";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";
import emReference from "./fixtures/docx-em-dash/wasm-metrics.json" with {type: "json"};
import enReference from "./fixtures/docx-en-dash/wasm-metrics.json" with {type: "json"};

const reference = [...emReference, ...enReference];

// Recorded @matbee/libreoffice-converter 2.7.2 WASM, wrapper b72a3d5.
// Compare every glyph position; punctuation controls omit the known trailing-space difference.
for (const route of ["sync", "async", "file", "command"])
for (const sample of reference)
it(`wraps at legal dash boundaries: ${sample.name} (${route})`, async () => {
  const page = (await convert(sample.name, route))!;
  const visible = sample.negative ? page.glyphs.filter(g => g.unicode !== " ") : page.glyphs;
  const expected = sample.negative ? sample.glyphs.filter(g => g[0] !== " ") : sample.glyphs;
  assert.equal(visible.length, expected.length);
  visible.forEach((glyph, index) => {
    const target = expected[index]!;
    const position = target.at(-1) as number[];
    const tolerance = 0.001;
    assert.equal(glyph.unicode, target[0]);
    assert.equal(glyph.fontName.split("+").at(-1), target[1]);
    assert.ok(Math.abs(glyph.matrix[4] - position[0]!) < tolerance, `glyph ${index} ${glyph.unicode}: ${glyph.matrix[4]} vs ${position[0]}`);
    assert.ok(Math.abs(glyph.baselineY - (792 - position[1]!)) < 0.001);
    assert.equal(glyph.fontSize, target[2]);
  });
});

for (const kind of ["em", "en"])
for (const failure of ["cancellation", "output limit"] as const)
it(`keeps ${kind}-dash output atomic on ${failure}`, async () => {
  await convert(`dash-wrap-Arial-b0-${kind}-2-w1100`, "command", failure);
});

for (const kind of ["em", "en"])
it(`cleans up ${kind}-dash rendering after a storage failure`, async t => {
  const write = PagedStorage.prototype.write;
  let injected = false;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    if (new TextDecoder().decode(bytes).includes("LiberationSans")) {
      injected = true;
      throw new Error("font storage failed");
    }
    return write.call(this, position, bytes);
  });
  await convert(`dash-wrap-Arial-b0-${kind}-2-w1100`, "command", "storage");
  assert.ok(injected);
});

async function convert(name: string, route: string, failure?: "cancellation" | "output limit" | "storage") {
  // These recorded advances use unkerned glyphs; keep that input explicit.
  const input = createStoredZipArchive({"word/document.xml": new TextEncoder().encode(reference.find(sample => sample.name === name)!.xml.replaceAll("<w:rPr>", '<w:rPr><w:kern w:val="0"/>'))});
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
    if (failure === "storage") {
      assert.equal((await execute()).exitCode, 1);
      assert.ok(diagnostic.includes("font storage failed"));
    }
    else if (failure) await assert.rejects(execute, failure === "cancellation" ? {name: "AbortError"} : {message: "Output byte limit exceeded"});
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
