import {expect, it, vi} from "vitest";
import {SaxesParser} from "saxes";
import {readZipArchiveEntries} from "@poe-code/office-package/zip-sync";
import {createMemoryFuseFileSystem, readFuseDirectory} from "@poe-code/safe-fs/core";
import {convert, convertToOutput} from "./engine.js";
import {ExecutionContext} from "./execution.js";
import cases from "./odt-font-size-cases.json" with {type: "json"};

// Recorded intermediate ASTs and size maps from @matbee/libreoffice-converter 2.7.2,
// wrapper b72a3d584bc28c5111afafcf25def7a24fb5fcb0 with pinned fonts.
// The original HTML default, span, paragraph, container, reset, 11pt, px and cell
// cases were independently reread as ODT; this checks size semantics only.
function inspect(bytes: Uint8Array) {
  const parts = readZipArchiveEntries(bytes), xml = new TextDecoder().decode(parts.get("content.xml"));
  const styles = new Map<string, number>(), stack: number[] = [], characters: {text: string; size: number}[] = [];
  let name = "", body = false, paragraphs = 0, cells = 0;
  const parser = new SaxesParser({xmlns: true});
  const append = (value: string) => {if (body) for (const text of value) characters.push({text, size: stack.at(-1) ?? 12});};
  parser.on("opentag", tag => {
    if (tag.name === "style:style") name = tag.attributes["style:name"]!.value;
    if (tag.name === "style:text-properties" && tag.attributes["fo:font-size"]) styles.set(name, Number(tag.attributes["fo:font-size"].value.slice(0, -2)));
    if (tag.name === "office:text") body = true;
    stack.push(styles.get(tag.attributes["text:style-name"]?.value ?? "") ?? stack.at(-1) ?? 12);
    if (tag.name === "text:s") append(" ");
    if (tag.name === "text:p") paragraphs++;
    if (tag.name === "table:table-cell") cells++;
  });
  parser.on("text", append);
  parser.on("closetag", tag => {stack.pop(); if (tag.name === "office:text") body = false;});
  parser.write(xml).close();
  return {parts, xml, styles, characters, paragraphs, cells};
}

for (const sample of cases) it(`preserves recorded ODT font sizes in both writers: ${sample.name}`, async () => {
  const bytes = new TextEncoder().encode(JSON.stringify(sample.document)), original = bytes.slice();
  const options = {from: "json", to: "odt"}, eager = await convert([{bytes}], options, {});
  if (eager.kind !== "binary") throw new Error("Expected ODT");
  const fs = createMemoryFuseFileSystem(), chunks: Uint8Array[] = [];
  const acquire = vi.spyOn(ExecutionContext.prototype, "acquire").mockRejectedValue(new Error("Collector forbidden"));
  try {
    await convertToOutput([{bytes}], options, {workingFiles: {fs, directory: "/", cacheBytes: 16384}, output: {
      async write(chunk) {expect(chunk.length).toBeLessThanOrEqual(16384); chunks.push(chunk.slice());}, async close() {}, async abort() {}
    }});
    expect(acquire).not.toHaveBeenCalled();
    expect(await readFuseDirectory(fs, "/")).toEqual([]);
    expect(Buffer.concat(chunks)).toEqual(Buffer.from(eager.bytes));
  } finally {acquire.mockRestore(); await fs.destroy();}
  const result = inspect(eager.bytes);
  expect(result.characters).toEqual(sample.runs.flatMap(run => [...run.text].map(text => ({text, size: run.size}))));
  expect(result.paragraphs).toBe(1);
  expect(result.cells).toBe(sample.name === "cell" ? 1 : 0);
  expect(result.styles.size).toBe(new Set(sample.runs.map(run => run.size)).size);
  expect(bytes).toEqual(original);
});

it("preserves nested resets, unrelated formatting and unstyled package members", async () => {
  const html = '<p><span style="font-size:18pt">A<b>B</b><span style="font-size:12pt">C<i>D</i></span>E</span>F<span style="font-size:18pt">G</span></p>';
  const convertHtml = (html: string) => convert([{bytes: new TextEncoder().encode(html)}], {from: "html", to: "odt"}, {});
  const output = await convertHtml(html), control = await convertHtml('<p>A<b>B</b>C<i>D</i>EFG</p>');
  if (output.kind !== "binary" || control.kind !== "binary") throw new Error("Expected ODT");
  const actual = inspect(output.bytes), before = inspect(control.bytes);
  expect(actual.characters).toEqual([..."ABCDEFG"].map((text, i) => ({text, size: [18,18,12,12,18,12,18][i]})));
  expect(actual.styles.size).toBe(2);
  expect(actual.xml).toContain('<text:span text:style-name="Strong">B</text:span>');
  expect(actual.xml).toContain('<text:span text:style-name="Emph">D</text:span>');
  for (const [name, bytes] of before.parts) if (name !== "content.xml") expect(actual.parts.get(name)).toEqual(bytes);
});

for (const limits of [{references: 0}, {retainedBytes: 1024}, {outputBytes: 64}]) it(`cleans retained size styles after a ${Object.keys(limits)[0]} limit`, async () => {
  const bytes = new TextEncoder().encode(JSON.stringify(cases.find(c => c.name === "span")!.document));
  const options = {from: "json", to: "odt"}, fs = createMemoryFuseFileSystem(), write = vi.fn();
  const expected = await convert([{bytes}], options, {limits}).catch(error => error);
  expect(expected).toMatchObject({code: "E_LIMIT"});
  try {
    await expect(convertToOutput([{bytes}], options, {limits, workingFiles: {fs, directory: "/", cacheBytes: 16384}, output: {write, async close() {}, async abort() {}}}))
      .rejects.toMatchObject({code: expected.code});
    expect(write).not.toHaveBeenCalled();
    expect(await readFuseDirectory(fs, "/")).toEqual([]);
  } finally {await fs.destroy();}
});

it("ignores unrelated, invalid and quoted declarations without losing a later point size", async () => {
  const style = 'font-family:"ignore; font-size:99pt";' + 'unrelated:x;'.repeat(1600) + 'font-size:18.5pt;font-size:invalid;font-size:-12pt;color:red';
  const sample = {"pandoc-api-version": [1,23,1,2], meta: {}, blocks: [{t: "Para", c: [{t: "Span", c: [["", [], [["style", style]]], [{t: "Str", c: "A"}]]}]}]};
  const bytes = new TextEncoder().encode(JSON.stringify(sample)), options = {from: "json", to: "odt"};
  const eager = await convert([{bytes}], options, {});
  if (eager.kind !== "binary") throw new Error("Expected ODT");
  expect(inspect(eager.bytes).characters).toEqual([{text: "A", size: 18.5}]);
  const fs = createMemoryFuseFileSystem(), chunks: Uint8Array[] = [];
  try {
    await convertToOutput([{bytes}], options, {workingFiles: {fs, directory: "/", cacheBytes: 16384}, output: {
      async write(chunk) {chunks.push(chunk.slice());}, async close() {}, async abort() {}
    }});
    expect(Buffer.concat(chunks)).toEqual(Buffer.from(eager.bytes));
    expect(await readFuseDirectory(fs, "/")).toEqual([]);
  } finally {await fs.destroy();}
});
