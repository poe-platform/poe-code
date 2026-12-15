import assert from "node:assert/strict";
import {it} from "node:test";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, runSofficeFileCli} from "./index.js";
import {parseHtmlBlocks} from "./html.js";

// Recorded LibreOffice WASM 24.8.8.0.0 (@matbee/libreoffice-converter 2.7.2):
// these four heading overrides render regular Target text, including italic-only.
const cases = [
  {name: "direct off", paragraphBold: true, properties: '<w:b w:val="0"/>', bold: false},
  {name: "character off", paragraphBold: true, properties: '<w:rStyle w:val="Regular"/>', bold: false},
  {name: "paragraph off", paragraphBold: false, properties: "", bold: false},
  {name: "italic off", paragraphBold: true, properties: '<w:b w:val="0"/><w:i/>', bold: false},
  {name: "inherited bold", paragraphBold: true, properties: "", bold: true},
  {name: "direct bold", paragraphBold: true, properties: "<w:b/>", bold: true},
  {name: "bold over normal paragraph", paragraphBold: false, properties: "<w:b/>", bold: true},
  {name: "ordinary paragraph", paragraphBold: true, properties: '<w:b w:val="0"/>', bold: false}
];
const namespace = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
const run = (text: string, properties: string) => `<w:r><w:rPr><w:rFonts w:ascii="Times New Roman" w:hAnsi="Times New Roman"/><w:sz w:val="24"/>${properties}</w:rPr><w:t xml:space="preserve">${text}</w:t></w:r>`;
const inputFor = (test: typeof cases[number], target = "Target&lt;&amp;&gt;") => {
  const heading = test.name !== "ordinary paragraph", style = heading ? "Heading1" : "Normal";
  return createStoredZipArchive({
    "word/document.xml": new TextEncoder().encode(`<w:document xmlns:w="${namespace}"><w:body><w:p><w:pPr><w:pStyle w:val="${style}"/></w:pPr><w:bookmarkStart w:id="0" w:name="TargetBookmark"/>${run("Before ", "<w:b/>")}${run(target, test.properties)}${run(" After", "<w:b/>")}<w:bookmarkEnd w:id="0"/></w:p></w:body></w:document>`),
    "word/styles.xml": new TextEncoder().encode(`<w:styles xmlns:w="${namespace}"><w:style w:type="paragraph" w:styleId="${style}"><w:name w:val="${style}"/><w:pPr><w:outlineLvl w:val="${heading ? 0 : 9}"/></w:pPr><w:rPr><w:b w:val="${test.paragraphBold ? 1 : 0}"/></w:rPr></w:style><w:style w:type="character" w:styleId="Regular"><w:rPr><w:b w:val="0"/></w:rPr></w:style></w:styles>`)
  });
};
const sinks = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {assert.fail(new TextDecoder().decode(bytes));}}};

for (const route of ["command", "file"] as const)
for (const test of route === "command" ? cases : [cases[3]!])
it(`retains DOCX heading weight: ${test.name} (${route})`, async () => {
  const input = inputFor(test), original = input.slice(), fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.docx", input);
    const args = ["--headless", "--convert-to", "html", "/input.docx"];
    const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...sinks}) : await createSofficeCommand().execute({
      command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...sinks
    });
    assert.equal(result.exitCode, 0);
    const html = new TextDecoder().decode(await readFuseFile(fs, "/input.html"));
    const heading = test.name !== "ordinary paragraph";
    assert.ok(html.includes(heading ? "<h1" : "<p"), html);
    assert.ok(html.includes(heading ? "</h1>" : "</p>"), html);
    assert.ok(html.includes('<a name="TargetBookmark"></a>'), html);
    assert.ok(html.includes("Target&lt;&amp;&gt;"), html);
    const [block] = parseHtmlBlocks(html);
    assert.equal(block?.kind, heading ? "heading" : "paragraph");
    assert.equal(block.text, "Before Target<&> After");
    const targetStart = block.text.indexOf("Target"), targetEnd = block.text.indexOf(" After"), styles = block.styles;
    for (let index = 0; index < block.text.length; index++) {
      const style = styles?.find(run => run.start <= index && index < run.end);
      const target = index >= targetStart && index < targetEnd;
      assert.equal(style?.bold, target ? test.bold : true, `${test.name}: character ${index}`);
      assert.equal(style?.italic, target && test.name === "italic off");
      assert.equal(style?.size, 12);
      assert.equal(style?.fontFamily, "Times New Roman");
    }
    assert.equal(html.includes("font-weight:normal"), heading && !test.bold);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.html"]);
  } finally {await fs.destroy();}
});

for (const mode of ["cancel", "budget"] as const) it(`keeps heading-weight HTML atomic on ${mode}`, async () => {
  const input = inputFor(cases[0]!), fs = createMemoryFuseFileSystem(), controller = new AbortController(), reason = new Error("cancelled");
  const saved = new TextEncoder().encode("existing output");
  try {
    await writeFuseFile(fs, "/input.docx", input);
    await writeFuseFile(fs, "/input.html", saved);
    const filesystem = new Proxy(fs, {get(target, key) {
      if (key === "publish") return async (...args: Parameters<NonNullable<typeof fs.publish>>) => {
        controller.abort(reason);
        return target.publish!(...args);
      };
      const value = Reflect.get(target, key, target);
      return typeof value === "function" ? value.bind(target) : value;
    }});
    await assert.rejects(runSofficeFileCli(["--convert-to", "html", "/input.docx"], {
      filesystem, signal: controller.signal, limits: mode === "budget" ? {maxOutputBytes: 10} : {}, ...sinks
    }), error => mode === "cancel" ? error === reason : error instanceof RangeError);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.html"), saved);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.html"]);
  } finally {await fs.destroy();}
});

it("streams regular heading text through bounded storage reads", async context => {
  const target = "Target&amp;".repeat(8000), input = inputFor(cases[0]!, target), fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.docx", input);
    const reads = context.mock.method(PagedStorage.prototype, "read");
    const result = await runSofficeFileCli(["--convert-to", "html", "/input.docx"], {filesystem: fs, ...sinks});
    assert.equal(result.exitCode, 0);
    const html = new TextDecoder().decode(await readFuseFile(fs, "/input.html"));
    assert.ok(html.includes(target));
    assert.ok(html.includes("font-weight:normal"));
    assert.ok(reads.mock.calls.length > 0);
    assert.ok(reads.mock.calls.every(call => call.arguments[1] <= 65536));
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.html"]);
  } finally {await fs.destroy();}
});
