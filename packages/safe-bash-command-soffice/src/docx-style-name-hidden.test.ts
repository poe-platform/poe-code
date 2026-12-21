import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import recorded from "./fixtures/docx-style-name-hidden/recorded.json" with {type: "json"};

const fixture = async (id: string) => new Uint8Array(await readFile(new URL(`./fixtures/docx-style-name-hidden/${id}.docx`, import.meta.url)));
const args = ["--headless", "--convert-to", "pdf", "--outdir", "/output", "/input.docx"];
async function convert(input: Uint8Array, route: "command" | "sync" | "file" | "async", format = "pdf") {
  const original = input.slice(), options = args.map(value => value === "pdf" ? format : value);
  let output: Uint8Array;
  if (route === "sync" || route === "async") {
    const files = new Map([["/input.docx", input]]);
    const result = await (route === "sync" ? runSofficeCliSync : runSofficeCli)(options, files);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(files.get("/input.docx"), original);
    output = files.get(`/output/input.${format}`)!;
  } else {
    const fs = createMemoryFuseFileSystem();
    try {
      await writeFuseFile(fs, "/input.docx", input);
      const read = fs.read.bind(fs), write = fs.write!.bind(fs);
      fs.read = async (...args) => {assert.ok(args[3] <= 16384); return read(...args);};
      fs.write = async (...args) => {assert.ok(args[3].length <= 16384); return write(...args);};
      let stderr = "";
      const sinks = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {stderr += new TextDecoder().decode(bytes);}}};
      const result = route === "file" ? await runSofficeFileCli(options, {filesystem: fs, ...sinks}) : await createSofficeCommand().execute({
        command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(options), signal: new AbortController().signal, stdin: toByteSource(""), ...sinks
      });
      assert.equal(result.exitCode, 0, stderr);
      fs.read = read; fs.write = write;
      assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
      assert.deepEqual((await readFuseDirectory(fs, "/output")).map(entry => new TextDecoder().decode(entry.name)), [`input.${format}`]);
      output = await readFuseFile(fs, `/output/input.${format}`);
    } finally {await fs.destroy();}
  }
  assert.deepEqual(input, original);
  return output;
}
function text(bytes: Uint8Array) {
  const pdf = PdfDocument.load(bytes);
  assert.equal(pdf.pageCount, 1);
  return pdf.getPage(0).evaluateDisplayList().glyphs.map(glyph => glyph.unicode).join("");
}

// Recorded actual @matbee/libreoffice-converter 2.7.2, wrapper
// b72a3d584bc28c5111afafcf25def7a24fb5fcb0, LibreOfficeDev 24.8.8.0.0 Emscripten.
// Exact DOCX inputs; only visibility is asserted, not reference pixel/geometry parity.
// Explanatory LO d1c9e0e4e1ddeb24fe8f93e56860b3765043f8b1,
// sw/source/writerfilter/dmapper/StyleSheetTable.cxx:805-827 registers nonempty names.
for (const route of ["command", "sync"] as const) for (const sample of recorded)
it(`matches recorded character-style eligibility ${sample.id} (${route})`, async () => {
  assert.equal(text(await convert(await fixture(sample.id), route)), sample.text);
});
for (const route of ["file", "async"] as const) for (const id of ["implicit-empty", "Arial12-single-absent", "implicit-both-named"])
it(`preserves character-style eligibility through ${route}: ${id}`, async () => {
  assert.equal(text(await convert(await fixture(id), route)), recorded.find(sample => sample.id === id)!.text);
});

const namespace = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
function document(styles: string, direct = "") {
  const encode = (value: string) => new TextEncoder().encode(value);
  return createStoredZipArchive({
    "word/styles.xml": encode(`<w:styles xmlns:w="${namespace}">${styles}</w:styles>`),
    "word/document.xml": encode(`<w:document xmlns:w="${namespace}"><w:body><w:p><w:r><w:t>Before</w:t></w:r><w:r><w:rPr><w:rStyle w:val="Child"/>${direct}</w:rPr><w:t>Mix Ab12</w:t></w:r><w:r><w:t>After</w:t></w:r></w:p></w:body></w:document>`)
  });
}
const style = (id: string, name: string, properties: string, parent = "") => `<w:style w:type="character" w:styleId="${id}">${name}${parent ? `<w:basedOn w:val="${parent}"/>` : ""}<w:rPr>${properties}</w:rPr></w:style>`;
const hidden = '<w:vanish w:val="1"/>';
for (const route of ["command", "sync"] as const) {
  for (const name of ["", '<w:name/>', '<w:name w:val=""/>', '<x:name xmlns:x="urn:foreign" x:val="Child"/>']) {
    it(`ignores a single ineligible character style ${name} (${route})`, async () => {
      assert.equal(text(await convert(document(style("Child", name, hidden)), route)), "BeforeMix Ab12After");
    });
    for (const direct of [0, 1]) it(`honors direct hidden=${direct} over ineligible name ${name} (${route})`, async () => {
      const input = document(style("Child", name, hidden + '<w:b/><w:sz w:val="48"/>'), `<w:vanish w:val="${direct}"/><w:i/><w:sz w:val="28"/>`);
      const bytes = await convert(input, route);
      assert.equal(text(bytes), direct ? "BeforeAfter" : "BeforeMix Ab12After");
      if (!direct) {
        const glyphs = PdfDocument.load(bytes).getPage(0).evaluateDisplayList().glyphs.slice(6, -5);
        assert.ok(glyphs.every(glyph => glyph.fontSize === 14 && glyph.fontName.endsWith("Italic") && !glyph.fontName.includes("Bold")));
      }
    });
    it(`stops inheritance at an ineligible parent ${name} (${route})`, async () => {
      const styles = style("Grandparent", '<w:name w:val="Grandparent"/>', hidden)
        + style("Parent", name, hidden, "Grandparent") + style("Child", '<w:name w:val="Child"/>', "", "Parent");
      assert.equal(text(await convert(document(styles), route)), "BeforeMix Ab12After");
    });
  }
  for (const name of [" ", "名 &amp; Style", "a".repeat(128), "a".repeat(256)]) it(`accepts a nonempty name without trimming or truncation ${name.length} (${route})`, async () => {
    assert.equal(text(await convert(document(style("Child", `<w:name w:val="${name}"/>`, hidden)), route)), "BeforeAfter");
  });
  it(`preserves unnamed style XML and editable content (${route})`, async () => {
    const input = await fixture("implicit-empty");
    const original = readZipArchiveEntries(input), output = readZipArchiveEntries(await convert(input, route, "docx"));
    assert.deepEqual(output.get("word/styles.xml"), original.get("word/styles.xml"));
    assert.deepEqual(output.get("word/document.xml"), original.get("word/document.xml"));
  });
}

for (const route of ["command", "file"] as const) for (const failure of ["output limit", "storage failure", "cancel storage", "cancel publication"] as const)
it(`keeps unnamed-style conversion atomic and releases storage: ${failure} (${route})`, async () => {
  const input = createStoredZipArchive({...Object.fromEntries(readZipArchiveEntries(await fixture("implicit-empty"))), "padding.bin": new Uint8Array(9 * 1024 * 1024)});
  const previous = Uint8Array.of(1, 2, 3), fs = createMemoryFuseFileSystem();
  const controller = new AbortController(), stopped = new Error(failure), scratch = new Set<unknown>();
  let created = 0, closed = 0;
  try {
    await writeFuseFile(fs, "/input.docx", input);
    await mkdirFusePath(fs, "/output");
    await writeFuseFile(fs, "/output/input.pdf", previous);
    const create = fs.createAnonymous!.bind(fs), release = fs.release.bind(fs), write = fs.write!.bind(fs), publish = fs.publish!.bind(fs);
    fs.createAnonymous = async (...args) => {const entry = await create(...args); scratch.add(entry.fh); created++; return entry;};
    fs.release = async (...args) => {if (scratch.delete(args[1])) closed++; return release(...args);};
    fs.write = async (...args) => {
      if (scratch.has(args[1])) {
        assert.ok(args[3].length <= 16384);
        if (failure === "storage failure") throw stopped;
        if (failure === "cancel storage") controller.abort(stopped);
      }
      return write(...args);
    };
    fs.publish = async (parent, name, chunks, options) => publish(parent, name, (async function* () {
      for await (const bytes of chunks) {
        assert.ok(bytes.length <= 16384);
        if (failure === "cancel publication") controller.abort(stopped);
        yield bytes;
      }
    })(), options);
    const limits = failure === "output limit" ? {maxOutputBytes: 1} : {};
    const sinks = {stdout: {async write() {}}, stderr: {async write() {}}};
    await assert.rejects(async () => route === "file" ? runSofficeFileCli(args, {filesystem: fs, signal: controller.signal, limits, ...sinks})
      : createSofficeCommand({limits}).execute({command: "soffice", cwd: "/", env: {}, fs, signal: controller.signal,
        ...createCommandArguments(args), stdin: toByteSource(""), ...sinks}),
    failure === "output limit" ? {message: "Output byte limit exceeded"} : (error: unknown) => error === stopped);
    assert.ok(created > 0); assert.equal(closed, created); assert.equal(scratch.size, 0);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
    assert.deepEqual(await readFuseFile(fs, "/output/input.pdf"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "output"]);
    assert.deepEqual((await readFuseDirectory(fs, "/output")).map(entry => new TextDecoder().decode(entry.name)), ["input.pdf"]);
  } finally {await fs.destroy();}
});
it("keeps the asynchronous unnamed-style map unchanged on cancellation", async () => {
  const input = await fixture("implicit-empty"), previous = Uint8Array.of(1, 2, 3);
  const files = new Map([["/input.docx", input], ["/output/input.pdf", previous]]), controller = new AbortController();
  const conversion = runSofficeCli(args, files, "/", {signal: controller.signal});
  controller.abort();
  await assert.rejects(conversion, {name: "AbortError"});
  assert.deepEqual(files, new Map([["/input.docx", input], ["/output/input.pdf", previous]]));
});
