import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {it} from "node:test";
import {PDFArray, PDFDict, PDFDocument, PDFName, PDFNumber} from "pdf-lib";
import {PdfDocument} from "@poe-code/pdf-ast";
import {parse, serialize, type DefaultTreeAdapterMap} from "parse5";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import cases from "./html-html-bookmark-cases.json" with {type: "json"};
import reference from "./html-pdf-internal-links.json" with {type: "json"};

// Recorded @matbee/libreoffice-converter 2.7.2 WASM direct HTML PDF exports,
// wrapper b72a3d584bc28c5111afafcf25def7a24fb5fcb0, with pinned fonts.
// Archive SHA-256: 9c0df8824bbd66966b6b7915e8038d4b2131269412bbc528533173b706899aa3.
// Retain recorded label/page ownership; measure coordinates from our rendered
// target glyphs rather than imposing the reference's unrelated layout.
const encode = (text: string) => new TextEncoder().encode(text);
const decode = (bytes: Uint8Array) => new TextDecoder().decode(bytes);
function unlink(node: DefaultTreeAdapterMap["node"]): void {
  if ("attrs" in node) for (const attr of node.attrs) if (attr.name === "href") attr.value = "";
  if ("childNodes" in node) node.childNodes.forEach(unlink);
}
async function inspect(bytes: Uint8Array, sample: typeof cases[number]) {
  const expected = reference.find(record => record.name === sample.name)!;
  const pdf = await PDFDocument.load(bytes), display = PdfDocument.load(bytes);
  assert.equal(pdf.getPageCount(), expected.pages);
  const pages = pdf.getPages().map((page, index) => ({page, display: display.getPage(index).evaluateDisplayList()}));
  assert.equal(pages.map(({display}) => display.glyphs.map(glyph => glyph.unicode).join("")).join(""), sample.text.join(""));
  const annotations = pages.flatMap(({page}, index) => (page.node.Annots()?.asArray() ?? []).map(ref => ({link: pdf.context.lookup(ref, PDFDict), page: index})));
  assert.equal(annotations.length, expected.links.length);
  for (const [index, {link, page}] of annotations.entries()) {
    const recorded = expected.links[index]!, target = sample.targets.find(target => "#" + target.name === sample.links[index]!.uri)!;
    assert.equal(page, recorded.page);
    assert.equal(link.lookup(PDFName.of("Subtype"), PDFName).toString(), "/Link");
    const action = link.lookupMaybe(PDFName.of("A"), PDFDict);
    if (action) {
      assert.equal(action.lookup(PDFName.of("S"), PDFName).toString(), "/GoTo");
      assert.equal(action.has(PDFName.of("URI")), false);
    }
    const destination = link.lookupMaybe(PDFName.of("Dest"), PDFArray) ?? action!.lookup(PDFName.of("D"), PDFArray);
    assert.equal(destination.get(0).toString(), pdf.getPage(recorded.destinationPage).ref.toString());
    assert.equal(destination.get(1).toString(), "/XYZ");
    const glyphs = pages[recorded.destinationPage]!.display.glyphs;
    const offset = glyphs.map(glyph => glyph.unicode).join("").indexOf(target.text);
    assert.ok(offset >= 0);
    const first = glyphs[offset]!;
    assert.ok(Math.abs(destination.lookup(2, PDFNumber).asNumber() - first.matrix[4]) < 1);
    // Destinations use the line's upper selection edge, above the glyph ink.
    assert.ok(destination.lookup(3, PDFNumber).asNumber() > first.baselineY);
    assert.ok(destination.lookup(3, PDFNumber).asNumber() <= first.baselineY + first.fontSize);
    const rect = link.lookup(PDFName.of("Rect"), PDFArray).asArray().map(value => (value as PDFNumber).asNumber());
    assert.equal(pages[page]!.display.glyphs.filter(glyph => {
      const x = (glyph.bbox[0] + glyph.bbox[2]) / 2, y = (glyph.bbox[1] + glyph.bbox[3]) / 2;
      return x > rect[0]! && x < rect[2]! && y > rect[1]! && y < rect[3]!;
    }).map(glyph => glyph.unicode).join(""), recorded.text);
  }
  return display;
}

for (const sample of cases) it(`resolves recorded direct HTML PDF fragment links: ${sample.name}`, async t => {
  const fetch = t.mock.method(globalThis, "fetch", async () => {throw new Error("Must not fetch fragment links");});
  const input = encode(sample.html), original = input.slice(), files = new Map([["/input.html", input]]);
  assert.equal(createHash("sha256").update(input).digest("hex"), sample.inputSHA256);
  const result = runSofficeCliSync(["--convert-to", "pdf", "/input.html"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const display = await inspect(files.get("/input.pdf")!, sample);
  const plain = parse(sample.html); unlink(plain);
  const control = new Map([["/input.html", encode(serialize(plain))]]);
  assert.equal(runSofficeCliSync(["--convert-to", "pdf", "/input.html"], control).exitCode, 0);
  const unlinked = PdfDocument.load(control.get("/input.pdf")!);
  assert.equal(display.pageCount, unlinked.pageCount);
  for (let index = 0; index < display.pageCount; index++) {
    assert.deepEqual(display.getPage(index).getContentAst(), unlinked.getPage(index).getContentAst());
    assert.deepEqual({...display.getPage(index).evaluateDisplayList(), annotations: []}, {...unlinked.getPage(index).evaluateDisplayList(), annotations: []});
    assert.equal(unlinked.getPage(index).evaluateDisplayList().annotations.length, 0);
  }
  assert.deepEqual(input, original);
  assert.deepEqual([...files.keys()].sort(), ["/input.html", "/input.pdf"]);
  assert.equal(fetch.mock.callCount(), 0);
});

const sinks = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {assert.fail(decode(bytes));}}};
for (const route of ["async", "file", "command"] as const) it(`resolves the second-page HTML destination through ${route}`, async () => {
  const sample = cases.find(sample => sample.name === "second-page")!, input = encode(sample.html), files = new Map([["/input.htm", input]]), fs = createMemoryFuseFileSystem();
  const args = ["--convert-to", "pdf", "/input.htm"];
  try {
    await writeFuseFile(fs, "/input.htm", input);
    const result = route === "async" ? await runSofficeCli(args, files) : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...sinks}) : await createSofficeCommand().execute({
      command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...sinks
    });
    assert.equal(result.exitCode, 0);
    await inspect(route === "async" ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf"), sample);
    assert.deepEqual(await readFuseFile(fs, "/input.htm"), encode(sample.html));
    assert.deepEqual(files.get("/input.htm"), encode(sample.html));
    assert.deepEqual(route === "async" ? [...files.keys()].sort() : (await readFuseDirectory(fs, "/")).map(entry => "/" + decode(entry.name)).sort(), ["/input.htm", "/input.pdf"]);
  } finally {await fs.destroy();}
});

for (const failure of ["input limit", "output limit", "cancel"] as const) it(`keeps internal-link PDF output atomic on ${failure}`, async () => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), reason = new Error("cancel HTML PDF"), handles = new Set<unknown>();
  const input = encode(cases.find(sample => sample.name === "second-page")!.html), previous = encode("previous PDF");
  const fs = {...backing,
    async createAnonymous(...args: Parameters<NonNullable<typeof backing.createAnonymous>>) {const entry = await backing.createAnonymous!(...args); handles.add(entry.fh); return entry;},
    async release(...args: Parameters<typeof backing.release>) {handles.delete(args[1]); return backing.release(...args);}
  };
  try {
    await writeFuseFile(backing, "/input.htm", input); await writeFuseFile(backing, "/input.pdf", previous);
    await assert.rejects(runSofficeFileCli(["--convert-to", "pdf", "/input.htm"], {
      filesystem: fs, signal: controller.signal,
      limits: failure === "input limit" ? {maxInputBytes: input.length - 1} : failure === "output limit" ? {maxOutputBytes: 1} : {},
      stderr: sinks.stderr, stdout: {async write() {if (failure === "cancel") controller.abort(reason);}}
    }), failure === "cancel" ? reason : {name: "RangeError"});
    assert.equal(handles.size, 0);
    assert.deepEqual(await readFuseFile(backing, "/input.htm"), input);
    assert.deepEqual(await readFuseFile(backing, "/input.pdf"), previous);
    assert.deepEqual((await readFuseDirectory(backing, "/")).map(entry => decode(entry.name)).sort(), ["input.htm", "input.pdf"]);
  } finally {await backing.destroy();}
});
