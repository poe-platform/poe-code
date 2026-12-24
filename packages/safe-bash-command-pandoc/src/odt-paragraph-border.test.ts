import {createHash} from "node:crypto";
import {describe, expect, it, vi} from "vitest";
import {SaxesParser} from "saxes";
import {readZipArchiveEntries} from "@poe-code/office-package/zip-sync";
import {createMemoryFuseFileSystem, readFuseDirectory} from "@poe-code/safe-fs/core";
import {convert, convertToOutput} from "./engine.js";
import {ExecutionContext} from "./execution.js";
import bottomCases from "./odt-bottom-border-cases.json" with {type: "json"};
import topCases from "./odt-top-border-cases.json" with {type: "json"};
import leftCases from "./odt-left-border-cases.json" with {type: "json"};
import rightCases from "./odt-right-border-cases.json" with {type: "json"};

// Recorded @matbee/libreoffice-converter 2.7.2 WASM, wrapper
// b72a3d584bc28c5111afafcf25def7a24fb5fcb0. Packet SHA-256:
// bc12defc76c6016fc5f6a86e02be2d537c81bbea91b97389ae28c9d3b958def3.
const encode = (text: string) => new TextEncoder().encode(text);
function inspect(bytes: Uint8Array) {
  const parts = readZipArchiveEntries(bytes), xml = new TextDecoder().decode(parts.get("content.xml"));
  const styles = new Map<string, Record<string, string>>(), paragraphs: {text: string; properties: Record<string, string>}[] = [];
  let name = "", paragraph: typeof paragraphs[number] | undefined;
  const parser = new SaxesParser({xmlns: true});
  parser.on("opentag", tag => {
    if (tag.name === "style:style") name = tag.attributes["style:name"]!.value;
    if (tag.name === "style:paragraph-properties") styles.set(name, Object.fromEntries(Object.values(tag.attributes).map(a => [a.name, a.value])));
    if (tag.name === "text:p") {paragraph = {text: "", properties: styles.get(tag.attributes["text:style-name"]?.value ?? "") ?? {}}; paragraphs.push(paragraph);}
    if (tag.name === "text:s" && paragraph) paragraph.text += " ";
  });
  parser.on("text", text => {if (paragraph) paragraph.text += text;});
  parser.on("closetag", tag => {if (tag.name === "text:p") paragraph = undefined;});
  parser.write(xml).close();
  return {parts, xml, paragraphs};
}

describe.each([["bottom", bottomCases], ["top", topCases], ["left", leftCases], ["right", rightCases]] as const)("ODT %s paragraph borders", (side, cases) => {
  for (const sample of cases) it(`preserves recorded ${side} border semantics in both ODT writers: ${sample.name}`, async () => {
    const bytes = encode(sample.html), original = bytes.slice();
    expect(createHash("sha256").update(bytes).digest("hex")).toBe(sample.inputSha256);
    const eager = await convert([{bytes}], {from: "html", to: "odt"}, {});
    if (eager.kind !== "binary") throw new Error("Expected ODT");
    const json = await convert([{bytes}], {from: "html", to: "json"}, {});
    if (json.kind !== "text") throw new Error("Expected AST");
    const fs = createMemoryFuseFileSystem(), chunks: Uint8Array[] = [];
    const acquire = vi.spyOn(ExecutionContext.prototype, "acquire").mockRejectedValue(new Error("Collector forbidden"));
    try {
      await convertToOutput([{bytes: encode(json.text)}], {from: "json", to: "odt"}, {
        workingFiles: {fs, directory: "/", cacheBytes: 16384}, output: {
          async write(chunk) {expect(chunk.length).toBeLessThanOrEqual(16384); chunks.push(chunk.slice());}, async close() {}, async abort() {}
        }
      });
      expect(acquire).not.toHaveBeenCalled();
      expect(Buffer.concat(chunks)).toEqual(Buffer.from(eager.bytes));
      expect(await readFuseDirectory(fs, "/")).toEqual([]);
    } finally {acquire.mockRestore(); await fs.destroy();}
    const {paragraphs} = inspect(eager.bytes);
    expect(paragraphs.map(p => p.text)).toEqual(sample.paragraphs.map(p => p.text));
    for (const [index, paragraph] of paragraphs.entries()) {
      const expected = sample.paragraphs[index]!;
      for (const other of ["top", "bottom", "left", "right"].filter(value => value !== side)) expect(paragraph.properties[`fo:border-${other}`] ?? "none").toBe("none");
      if (!expected.border) expect(paragraph.properties[`fo:border-${side}`] ?? "none").toBe("none");
      else {
        expect(paragraph.properties[`fo:border-${side}`]).toBeDefined();
        const [width, style, color] = paragraph.properties[`fo:border-${side}`]!.split(" ");
        expect(style).toBe("solid"); expect(color).toBe("#cc0000");
        expect(Math.abs(parseFloat(width!) - parseFloat(expected.border))).toBeLessThanOrEqual(0.011);
        expect(Math.abs(parseFloat(paragraph.properties[`fo:padding-${side}`]!) - parseFloat(expected.padding!) * 72)).toBeLessThan(0.011);
      }
    }
    expect(bytes).toEqual(original);
  });

  it("streams large style attributes, ignores invalid declarations and reuses the resolved style", async () => {
    const css = `font-family:"ignore; border-${side}:99pt solid #123456";` + "unrelated:x;".repeat(1600)
      + `border-${side}:2pt solid #cc0000;border-${side}:-1pt solid #123456;`
      + `border-${side}:` + "0".repeat(5000) + "pt solid #123456;"
      + `padding-${side}:2.5pt;padding-${side}:invalid`;
    const paragraph = {t: "Div", c: [["", [], [["style", css]]], [{t: "Para", c: [{t: "Str", c: "A"}]}]]};
    const bytes = encode(JSON.stringify({"pandoc-api-version": [1,23,1,2], meta: {}, blocks: [paragraph, paragraph]}));
    const options = {from: "json", to: "odt"}, eager = await convert([{bytes}], options, {});
    if (eager.kind !== "binary") throw new Error("Expected ODT");
    const actual = inspect(eager.bytes);
    expect(actual.paragraphs.map(p => p.properties)).toEqual(Array(2).fill({[`fo:border-${side}`]: "2pt solid #cc0000", [`fo:padding-${side}`]: "2.5pt"}));
    expect(actual.xml.split(`fo:border-${side}="2pt solid #cc0000"`).length).toBe(2);
    const fs = createMemoryFuseFileSystem(), chunks: Uint8Array[] = [];
    try {
      await convertToOutput([{bytes}], options, {workingFiles: {fs, directory: "/", cacheBytes: 16384},
        output: {async write(chunk) {chunks.push(chunk.slice());}, async close() {}, async abort() {}}});
      expect(Buffer.concat(chunks)).toEqual(Buffer.from(eager.bytes));
      expect(await readFuseDirectory(fs, "/")).toEqual([]);
    } finally {await fs.destroy();}
  });

  it("inherits the existing paragraph style and scopes a nested none reset", async () => {
    const result = await convert([{bytes: encode(`<blockquote><p style="border-${side}:2pt solid #cc0000">Quote</p></blockquote><div style="border-${side}:2pt solid #cc0000"><p>A</p><div style="border-${side}:none"><p>B</p></div><p>C</p></div><p>D</p>`)}], {from: "html", to: "odt"}, {});
    if (result.kind !== "binary") throw new Error("Expected ODT");
    const {paragraphs, xml} = inspect(result.bytes);
    expect(paragraphs.map(p => p.properties[`fo:border-${side}`] ?? "none")).toEqual(["2pt solid #cc0000", "2pt solid #cc0000", "none", "2pt solid #cc0000", "none"]);
    expect(xml).toContain('style:parent-style-name="Quotations"');
  });

  it("keeps multiple edges in one style and resets only the selected edge", async () => {
    const css = "border-top:2pt solid #cc0000;padding-top:1.4pt;border-bottom:1pt solid #0000cc;padding-bottom:2.5pt;border-left:3pt solid #00cc00;padding-left:4pt;border-right:4pt solid #cccc00;padding-right:5pt";
    const bytes = encode(`<p style="${css}">Both</p><p style="${css};border-${side}:none">Reset</p><p style="${css};border-${side}:0pt solid #cc0000">Zero</p>`);
    const eager = await convert([{bytes}], {from: "html", to: "odt"}, {});
    if (eager.kind !== "binary") throw new Error("Expected ODT");
    const {paragraphs} = inspect(eager.bytes);
    expect(paragraphs[0]!.properties).toEqual({"fo:border-top": "2pt solid #cc0000", "fo:padding-top": "1.4pt", "fo:border-bottom": "1pt solid #0000cc", "fo:padding-bottom": "2.5pt", "fo:border-left": "3pt solid #00cc00", "fo:padding-left": "4pt", "fo:border-right": "4pt solid #cccc00", "fo:padding-right": "5pt"});
    for (const paragraph of paragraphs.slice(1)) {
      expect(paragraph.properties[`fo:border-${side}`]).toBe("none");
      expect(paragraph.properties[`fo:padding-${side}`]).toBe("0pt");
      for (const other of ["top", "bottom", "left", "right"].filter(value => value !== side)) {
        expect(paragraph.properties[`fo:border-${other}`]).toBe(paragraphs[0]!.properties[`fo:border-${other}`]);
        expect(paragraph.properties[`fo:padding-${other}`]).toBe(paragraphs[0]!.properties[`fo:padding-${other}`]);
      }
    }
    const json = await convert([{bytes}], {from: "html", to: "json"}, {});
    if (json.kind !== "text") throw new Error("Expected AST");
    const fs = createMemoryFuseFileSystem(), chunks: Uint8Array[] = [];
    try {
      await convertToOutput([{bytes: encode(json.text)}], {from: "json", to: "odt"}, {workingFiles: {fs, directory: "/", cacheBytes: 16384},
        output: {async write(chunk) {chunks.push(chunk.slice());}, async close() {}, async abort() {}}});
      expect(Buffer.concat(chunks)).toEqual(Buffer.from(eager.bytes));
      expect(await readFuseDirectory(fs, "/")).toEqual([]);
    } finally {await fs.destroy();}
  });

  it("cleans retained border storage when output is cancelled", async () => {
    const json = await convert([{bytes: encode(cases[0]!.html)}], {from: "html", to: "json"}, {});
    if (json.kind !== "text") throw new Error("Expected AST");
    const bytes = encode(json.text), fs = createMemoryFuseFileSystem(), controller = new AbortController();
    try {
      await expect(convertToOutput([{bytes}], {from: "json", to: "odt"}, {signal: controller.signal,
        workingFiles: {fs, directory: "/", cacheBytes: 16384},
        output: {async write() {controller.abort();}, async close() {}, async abort() {}}})).rejects.toMatchObject({code: "E_CANCELLED"});
      expect(await readFuseDirectory(fs, "/")).toEqual([]);
    } finally {await fs.destroy();}
  });

  it(`keeps ${side} styles scoped, preserves formatting and lets later none reset an edge`, async () => {
    const result = await convert([{bytes: encode(`<p>A</p><p style="border-${side}:2pt solid #cc0000;padding-${side}:1.4pt"><b>B</b></p><p style="border-${side}:2pt solid #cc0000;border-${side}:none"><i>C</i></p><p>D</p>`)}], {from: "html", to: "odt"}, {});
    if (result.kind !== "binary") throw new Error("Expected ODT");
    const {paragraphs, xml, parts} = inspect(result.bytes);
    expect(paragraphs.map(p => p.properties[`fo:border-${side}`] ?? "none")).toEqual(["none", "2pt solid #cc0000", "none", "none"]);
    expect(xml).toContain('<text:span text:style-name="Strong">B</text:span>');
    expect(xml).toContain('<text:span text:style-name="Emph">C</text:span>');
    const control = await convert([{bytes: encode('<p>A</p><p><b>B</b></p><p><i>C</i></p><p>D</p>')}], {from: "html", to: "odt"}, {});
    if (control.kind !== "binary") throw new Error("Expected ODT");
    for (const [name, bytes] of inspect(control.bytes).parts) if (name !== "content.xml") expect(parts.get(name)).toEqual(bytes);
  });

  for (const limits of [{references: 0}, {retainedBytes: 1024}, {outputBytes: 64}]) it(`cleans ${side} border styles after a ${Object.keys(limits)[0]} limit`, async () => {
    const json = await convert([{bytes: encode(cases[0]!.html)}], {from: "html", to: "json"}, {});
    if (json.kind !== "text") throw new Error("Expected AST");
    const bytes = encode(json.text), options = {from: "json", to: "odt"}, fs = createMemoryFuseFileSystem(), write = vi.fn();
    try {
      await expect(convert([{bytes}], options, {limits})).rejects.toMatchObject({code: "E_LIMIT"});
      await expect(convertToOutput([{bytes}], options, {limits, workingFiles: {fs, directory: "/", cacheBytes: 16384},
        output: {write, async close() {}, async abort() {}}})).rejects.toMatchObject({code: "E_LIMIT"});
      expect(write).not.toHaveBeenCalled();
      expect(await readFuseDirectory(fs, "/")).toEqual([]);
    } finally {await fs.destroy();}
  });
});
