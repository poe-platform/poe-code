import {expect, it, vi} from "vitest";
import {SaxesParser} from "saxes";
import {readZipArchiveEntries} from "@poe-code/office-package/zip-sync";
import {createMemoryFuseFileSystem, readFuseDirectory} from "@poe-code/safe-fs/core";
import {convert, convertToOutput} from "./engine.js";
import {ExecutionContext} from "./execution.js";
import cases from "./odt-background-cases.json" with {type: "json"};

// Corrected intermediate HTML and recorded per-character shading from
// @matbee/libreoffice-converter 2.7.2, wrapper
// b72a3d584bc28c5111afafcf25def7a24fb5fcb0 with pinned fonts.
// Source packet SHA-256: cd89ce86815f8e2f90f3b5692510d454a13b23489e7a6357839285b6e9f16fcf.
function inspect(bytes: Uint8Array) {
  const parts = readZipArchiveEntries(bytes), xml = new TextDecoder().decode(parts.get("content.xml"));
  const styles = new Map<string, string>(), stack: string[] = [], characters: {text: string; shade: number | null}[] = [];
  let name = "", body = false, paragraphs = 0, cells = 0;
  const parser = new SaxesParser({xmlns: true});
  const append = (value: string) => {
    const background = stack.at(-1) ?? "transparent";
    if (body) for (const text of value) characters.push({text, shade: background === "transparent" ? null : Number.parseInt(background.slice(1), 16)});
  };
  parser.on("opentag", tag => {
    if (tag.name === "style:style") name = tag.attributes["style:name"]!.value;
    if (tag.attributes["fo:background-color"]) {
      expect(tag.name).toBe("style:text-properties");
      styles.set(name, tag.attributes["fo:background-color"].value);
    }
    if (tag.name === "office:text") body = true;
    stack.push(styles.get(tag.attributes["text:style-name"]?.value ?? "") ?? stack.at(-1) ?? "transparent");
    if (tag.name === "text:s") append(" ");
    if (tag.name === "text:p") paragraphs++;
    if (tag.name === "table:table-cell") cells++;
  });
  parser.on("text", append);
  parser.on("closetag", tag => {stack.pop(); if (tag.name === "office:text") body = false;});
  parser.write(xml).close();
  return {parts, xml, styles, characters, paragraphs, cells};
}

async function retained(bytes: Uint8Array, from = "html") {
  if (from !== "json") {
    const document = await convert([{bytes}], {from, to: "json"}, {});
    if (document.kind !== "text") throw new Error("Expected JSON");
    bytes = new TextEncoder().encode(document.text);
  }
  const fs = createMemoryFuseFileSystem(), chunks: Uint8Array[] = [];
  const acquire = vi.spyOn(ExecutionContext.prototype, "acquire").mockRejectedValue(new Error("Collector forbidden"));
  try {
    await convertToOutput([{bytes}], {from: "json", to: "odt"}, {workingFiles: {fs, directory: "/", cacheBytes: 16384}, output: {
      async write(chunk) {expect(chunk.length).toBeLessThanOrEqual(16384); chunks.push(chunk.slice());}, async close() {}, async abort() {}
    }});
    expect(acquire).not.toHaveBeenCalled();
    expect(await readFuseDirectory(fs, "/")).toEqual([]);
    return Buffer.concat(chunks);
  } finally {acquire.mockRestore(); await fs.destroy();}
}

for (const sample of cases) it(`preserves recorded ODT backgrounds in both writers: ${sample.name}`, async () => {
  const bytes = new TextEncoder().encode(sample.html), original = bytes.slice();
  const eager = await convert([{bytes}], {from: "html", to: "odt"}, {});
  if (eager.kind !== "binary") throw new Error("Expected ODT");
  expect(await retained(bytes)).toEqual(Buffer.from(eager.bytes));
  const result = inspect(eager.bytes);
  expect(result.characters).toEqual(sample.runs.flatMap(run => [...run.text].map(text => ({text, shade: run.shade}))));
  expect(result.paragraphs).toBe(1);
  expect(result.cells).toBe(sample.name === "cell" ? 1 : 0);
  expect(bytes).toEqual(original);
});

it("keeps nested transparent resets, other text formatting and unrelated package members", async () => {
  const html = '<p><span style="background-color:#c02030;color:#123456;font-size:18pt;font-family:Arial">A<b>B</b><span style="background-color:transparent">C<i>D</i></span>E</span>F<span style="background-color:#C02030;color:#123456;font-size:18pt;font-family:Arial">G</span></p>';
  const bytes = new TextEncoder().encode(html);
  const eager = await convert([{bytes}], {from: "html", to: "odt"}, {});
  const control = await convert([{bytes: new TextEncoder().encode('<p>A<b>B</b>C<i>D</i>EFG</p>')}], {from: "html", to: "odt"}, {});
  if (eager.kind !== "binary" || control.kind !== "binary") throw new Error("Expected ODT");
  expect(await retained(bytes)).toEqual(Buffer.from(eager.bytes));
  const result = inspect(eager.bytes);
  expect(result.characters).toEqual([..."ABCDEFG"].map((text, i) => ({text, shade: [0xc02030, 0xc02030, null, null, 0xc02030, null, 0xc02030][i]})));
  expect(result.styles.size).toBe(2);
  expect(result.xml).toContain('fo:font-size="18pt"');
  expect(result.xml).toContain('fo:color="#123456"');
  expect(result.xml).toContain('svg:font-family="Arial"');
  expect(result.xml).toContain('<text:span text:style-name="Strong">B</text:span>');
  expect(result.xml).toContain('<text:span text:style-name="Emph">D</text:span>');
  for (const [name, part] of inspect(control.bytes).parts) if (name !== "content.xml") expect(result.parts.get(name)).toEqual(part);
});

it("streams long attributes and ignores invalid backgrounds without hiding valid declarations", async () => {
  const style = 'font-family:"ignore; background-color:#ffffff";' + 'unrelated:x;'.repeat(1600) + 'background-color:#C02030;background-color:invalid;background-color:#12345g;background-color:' + 'x'.repeat(4200) + ';color:#abcdef;font-size:18.5pt';
  const document = {"pandoc-api-version": [1,23,1,2], meta: {}, blocks: [{t: "Para", c: [{t: "Span", c: [["", [], [["style", style]]], [{t: "Str", c: "A"}]]}]}]};
  const bytes = new TextEncoder().encode(JSON.stringify(document));
  const eager = await convert([{bytes}], {from: "json", to: "odt"}, {});
  if (eager.kind !== "binary") throw new Error("Expected ODT");
  expect(await retained(bytes, "json")).toEqual(Buffer.from(eager.bytes));
  const result = inspect(eager.bytes);
  expect(result.characters).toEqual([{text: "A", shade: 0xc02030}]);
  expect(result.xml).toContain('fo:color="#abcdef"');
  expect(result.xml).toContain('fo:font-size="18.5pt"');
});

for (const limits of [{references: 0}, {retainedBytes: 1024}, {outputBytes: 64}]) it(`cleans retained backgrounds after a ${Object.keys(limits)[0]} limit`, async () => {
  const bytes = new TextEncoder().encode('<p><span style="background-color:#c02030">Target</span></p>');
  const options = {from: "html", to: "odt"}, fs = createMemoryFuseFileSystem(), write = vi.fn();
  await expect(convert([{bytes}], options, {limits})).rejects.toMatchObject({code: "E_LIMIT"});
  try {
    await expect(convertToOutput([{bytes}], options, {limits, workingFiles: {fs, directory: "/", cacheBytes: 16384}, output: {write, async close() {}, async abort() {}}}))
      .rejects.toMatchObject({code: "E_LIMIT"});
    expect(write).not.toHaveBeenCalled();
    expect(await readFuseDirectory(fs, "/")).toEqual([]);
  } finally {await fs.destroy();}
});
