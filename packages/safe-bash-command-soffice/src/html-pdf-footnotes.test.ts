import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFileSync} from "node:fs";
import {test} from "node:test";
import {dictGet, PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import reference from "./fixtures/html-pdf-footnotes/reference.json" with {type: "json"};

const encoder = new TextEncoder(), decoder = new TextDecoder();
const source = (name: string) => new Uint8Array(readFileSync(new URL(`./fixtures/html-pdf-footnotes/${name}`, import.meta.url)));
const args = ["--headless", "--convert-to", "pdf", "/input.html"];

function convert(input: Uint8Array) {
  const files = new Map([["/input.html", input]]), original = input.slice();
  const result = runSofficeCliSync(args, files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(input, original);
  return files.get("/input.pdf")!;
}

for (const entry of reference.cases) test(`HTML PDF note placement matches recorded reference: ${entry.file}`, () => {
  const input = source(entry.file);
  assert.equal(createHash("sha256").update(input).digest("hex"), entry.inputSha256);
  const pdf = PdfDocument.load(convert(input));
  assert.equal(pdf.pageCount, 1);
  const page = pdf.getPage(0), display = page.evaluateDisplayList();
  assert.equal(display.glyphs.map(g => g.unicode).join(""), entry.rows.map(row => row.text).join(""));
  const expectedNotes = entry.rows.filter(row => row.baseline > 700);
  const notes = display.glyphs.filter(g => g.baselineY < 100);
  assert.equal(notes.map(g => g.unicode).join(""), expectedNotes.map(row => row.text).join(""));
  let offset = 0;
  for (const row of expectedNotes) {
    const glyphs = notes.slice(offset, offset + row.text.length);
    for (const glyph of glyphs) {
      assert.ok(Math.abs(page.height - glyph.baselineY - row.baseline) < 1, `note baseline ${page.height - glyph.baselineY}, expected ${row.baseline}`);
      assert.deepEqual(glyph.color, {r: 0, g: 0, b: 0});
    }
    offset += row.text.length;
  }
  if (expectedNotes.length) {
    const anchor = display.glyphs.find(g => g.unicode === "1")!;
    assert.ok(anchor.baselineY > display.glyphs[0]!.baselineY, "reference is superscript");
    assert.equal(anchor.fontSize, 7);
    assert.deepEqual(anchor.color, {r: 0, g: 0, b: 0});
    assert.equal(display.annotations.length, 0, "note anchors are not ordinary hyperlinks");
    assert.ok(display.paths.length > 0, "note area has a separator");
  } else if (entry.file.includes("ordinary-links")) {
    // Writer ignores name on an anchor with href. Explicit IDs make these
    // ordinary links resolvable without turning them into footnote anchors.
    assert.equal(dictGet(page.dict, "Annots"), undefined);
    const linked = PdfDocument.load(convert(encoder.encode(decoder.decode(input).replaceAll("name=", "id="))));
    const links = linked.cos.resolveArray(dictGet(linked.getPage(0).dict, "Annots"))!.items;
    assert.equal(links.length, 2, "ordinary internal hyperlinks stay clickable");
    for (const link of links) {
      const destination = linked.cos.resolveArray(dictGet(linked.cos.resolveDict(link)!, "Dest"));
      assert.equal(linked.cos.resolveDict(destination?.items[0]), linked.getPage(0).dict);
    }
    assert.ok(display.glyphs.some(g => g.unicode === "1" && g.color.b > 0));
  } else assert.equal(display.paths.length, 0);
});

test("HTML footnotes stay on their reference page", () => {
  const input = encoder.encode(decoder.decode(source("footnote-pair.html")).replace("<p>Second reference", '<p style="page-break-before:always">Second reference'));
  const pdf = PdfDocument.load(convert(input));
  assert.equal(pdf.pageCount, 2);
  for (const [index, note] of ["1Before Base after", "2Second note."].entries()) {
    const display = pdf.getPage(index).evaluateDisplayList();
    assert.equal(display.glyphs.filter(g => g.baselineY < 100).map(g => g.unicode).join(""), note);
    assert.ok(display.glyphs.some(g => g.baselineY > 400 && g.unicode === String(index + 1)));
    assert.ok(display.paths.length > 0);
  }
});

test("HTML footnote paragraphs wrap within the bottom note area", () => {
  const text = "Long footnote words. ".repeat(20).trim();
  const input = encoder.encode(decoder.decode(source("footnote-plain.html")).replace("Before Base after", text + "</p><p><b>Final paragraph.</b>"));
  const pdf = PdfDocument.load(convert(input));
  assert.equal(pdf.pageCount, 1);
  const notes = pdf.getPage(0).evaluateDisplayList().glyphs.filter(g => g.baselineY < 200);
  assert.equal(notes.map(g => g.unicode).join("").split(" ").join(""), ("1" + text + "Final paragraph.").split(" ").join(""));
  assert.ok(new Set(notes.map(g => g.baselineY)).size > 3);
  assert.ok(notes.every(g => g.bbox[0] >= 56.7 && g.bbox[2] <= 583.65));
  assert.ok(notes.at(-1)!.fontName.includes("Bold"));
  assert.ok(Math.abs(notes.at(-1)!.baselineY - 30.95) < 1);
});

test("HTML PDF keeps reference spans when note numbers gain a second digit", () => {
  const numbers = Array.from({length: 10}, (_, index) => index + 1);
  const html = "<p>Before " + numbers.map(number => `<a class="sdfootnoteanc" name="sdfootnote${number}anc" href="#sdfootnote${number}sym"><sup>${number}</sup></a>after `).join("") + "end.</p>" +
    numbers.map(number => `<div id="sdfootnote${number}"><p><a class="sdfootnotesym" name="sdfootnote${number}sym" href="#sdfootnote${number}anc">${number}</a>Note ${number}.</p></div>`).join("");
  const pdf = PdfDocument.load(convert(encoder.encode(html)));
  assert.equal(pdf.pageCount, 1);
  const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
  assert.equal(glyphs.filter(g => g.baselineY > 400).map(g => g.unicode).join(""), "Before " + numbers.map(number => `${number}after `).join("") + "end.");
  assert.equal(glyphs.filter(g => g.baselineY < 400).map(g => g.unicode).join(""), numbers.map(number => `${number}Note ${number}.`).join(""));
});

for (const route of ["async", "file", "command"] as const) test(`HTML footnote PDF agrees through ${route}`, async () => {
  const input = source("footnote-pair.html"), original = input.slice(), expected = convert(input);
  if (route === "async") {
    const files = new Map([["/input.html", input]]);
    const result = await runSofficeCli(args, files);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(files.get("/input.pdf"), expected);
    assert.deepEqual(input, original);
    return;
  }
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.html", input);
    const sinks = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {assert.fail(decoder.decode(bytes));}}};
    const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...sinks}) :
      await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
        ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...sinks});
    assert.equal(result.exitCode, 0);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), expected);
    assert.deepEqual(await readFuseFile(fs, "/input.html"), original);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => decoder.decode(entry.name)).sort(), ["input.html", "input.pdf"]);
  } finally {await fs.destroy();}
});

for (const failure of ["input limit", "output limit", "cancellation", "oversize"] as const)
test(`HTML footnote PDF preserves output and cleans up on ${failure}`, async () => {
  const input = failure === "oversize" ? encoder.encode(decoder.decode(source("footnote-plain.html")).replace("Before Base after", "Long note words. ".repeat(3000))) : source("footnote-plain.html");
  const previous = encoder.encode("previous PDF"), fs = createMemoryFuseFileSystem(), controller = new AbortController();
  const reason = new Error("cancel footnote PDF"), handles = new Set<unknown>();
  const filesystem = {...fs,
    async createAnonymous(...args: Parameters<NonNullable<typeof fs.createAnonymous>>) {const entry = await fs.createAnonymous!(...args); handles.add(entry.fh); return entry;},
    async release(...args: Parameters<typeof fs.release>) {handles.delete(args[1]); return fs.release(...args);}
  };
  try {
    await writeFuseFile(fs, "/input.html", input); await writeFuseFile(fs, "/input.pdf", previous);
    let stderr = "";
    const pending = createSofficeCommand({limits: failure === "input limit" ? {maxInputBytes: 1} : failure === "output limit" ? {maxOutputBytes: 1} : {}}).execute({
      command: "soffice", cwd: "/", env: {}, fs: filesystem, ...createCommandArguments(args), signal: controller.signal, stdin: toByteSource(""),
      stdout: {async write() {if (failure === "cancellation") controller.abort(reason);}}, stderr: {async write(bytes) {stderr += decoder.decode(bytes);}}
    });
    if (failure === "oversize") {assert.equal((await pending).exitCode, 1); assert.match(stderr, /fit|height|limit/i);}
    else await assert.rejects(async () => await pending, error => failure === "cancellation" ? error === reason : error instanceof Error && error.message.toLowerCase().includes("limit"));
    assert.deepEqual(await readFuseFile(fs, "/input.html"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
    assert.equal(handles.size, 0);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => decoder.decode(entry.name)).sort(), ["input.html", "input.pdf"]);
  } finally {await fs.destroy();}
});
