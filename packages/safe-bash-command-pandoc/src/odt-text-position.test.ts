import {expect, it, vi} from "vitest";
import {readZipArchiveEntries} from "@poe-code/office-package/zip-sync";
import {createMemoryFuseFileSystem, readFuseDirectory} from "@poe-code/safe-fs/core";
import {convert, convertToOutput} from "./engine.js";
import {ExecutionContext} from "./execution.js";
import {SaxesParser} from "saxes";
import cases from "./odt-text-position-cases.json" with {type: "json"};

const encode = (text: string) => new TextEncoder().encode(text);
const content = (bytes: Uint8Array) => new TextDecoder().decode(readZipArchiveEntries(bytes).get("content.xml"));
const document = (style: string) => encode(JSON.stringify({"pandoc-api-version": [1, 23, 1, 2], meta: {}, blocks: [
  {t: "Para", c: [{t: "Str", c: "Before "}, {t: "Span", c: [["", [], [["style", style]]], [{t: "Strong", c: [{t: "Str", c: "Target"}]}]]}, {t: "Str", c: " After."}]}
]}));

for (const sample of cases) it(`preserves recorded per-character ODT script properties: ${sample.name}`, async () => {
  const bytes = encode(sample.html), original = bytes.slice();
  const eager = await convert([{bytes}], {from: "html", to: "odt"}, {});
  const json = await convert([{bytes}], {from: "html", to: "json"}, {});
  if (eager.kind !== "binary" || json.kind !== "text") throw new Error("Expected ODT and JSON");
  const styles = new Map<string, {size?: number; position?: string}>(), stack: {size: number; position: string}[] = [];
  const characters: {text: string; size: number; position: string}[] = [];
  let name = "", body = false, cells = 0;
  const parser = new SaxesParser({xmlns: true});
  const append = (text: string) => {
    const {size, position} = stack.at(-1)!;
    if (body) for (const character of text) characters.push({text: character, size: size * Number(position.split(" ")[1]!.slice(0, -1)) / 100, position});
  };
  parser.on("opentag", tag => {
    if (tag.name === "style:style") name = tag.attributes["style:name"]!.value;
    if (tag.name === "style:text-properties") {
      const size = tag.attributes["fo:font-size"]?.value, position = tag.attributes["style:text-position"]?.value;
      styles.set(name, {...(size ? {size: Number(size.slice(0, -2))} : {}), ...(position ? {position} : {})});
    }
    if (tag.name === "office:text") body = true;
    stack.push({...stack.at(-1) ?? {size: 12, position: "0% 100%"}, ...styles.get(tag.attributes["text:style-name"]?.value ?? "")});
    if (tag.name === "text:s") append(" ");
    if (tag.name === "table:table-cell") cells++;
  });
  parser.on("text", append);
  parser.on("closetag", tag => {stack.pop(); if (tag.name === "office:text") body = false;});
  parser.write(content(eager.bytes)).close();
  expect(characters).toEqual(sample.runs.flatMap(run => [...run.text].map(text => ({...run, text}))));
  expect(cells).toBe(sample.name.endsWith("cell") ? 1 : 0);
  const fs = createMemoryFuseFileSystem(), chunks: Uint8Array[] = [];
  try {
    await convertToOutput([{bytes: encode(json.text)}], {from: "json", to: "odt"}, {workingFiles: {fs, directory: "/", cacheBytes: 16384}, output: {
      async write(chunk) {chunks.push(chunk.slice());}, async close() {}, async abort() {}
    }});
    expect(Buffer.concat(chunks)).toEqual(Buffer.from(eager.bytes));
    expect(await readFuseDirectory(fs, "/")).toEqual([]);
  } finally {await fs.destroy();}
  expect(bytes).toEqual(original);
});

// Recorded LibreOffice WASM 2.7.2 ODT properties, wrapper
// b72a3d584bc28c5111afafcf25def7a24fb5fcb0. Source packet SHA-256:
// f6b3f504770b3f17f573235828f0851d1b1765018959b320cead02e581e441fd.
for (const position of ["33% 80%", "-8% 80%"]) it(`writes HTML-origin ${position} in eager and retained ODT`, async () => {
  const bytes = document(`font-size:12pt;color:#123456;-soffice-text-position:${position}`), original = bytes.slice();
  const options = {from: "json", to: "odt"};
  const result = await convert([{bytes}], options, {});
  if (result.kind !== "binary") throw new Error("Expected ODT");
  const xml = content(result.bytes);
  expect(xml).toContain(`style:text-position="${position}"`);
  expect(xml).toContain('fo:font-size="12pt"');
  expect(xml).toContain('fo:color="#123456"');
  expect(xml).toContain('<text:span text:style-name="Strong">Target</text:span>');
  expect(xml).not.toContain('text:style-name="Superscript"');
  expect(xml).not.toContain('text:style-name="Subscript"');
  const fs = createMemoryFuseFileSystem(), chunks: Uint8Array[] = [];
  const acquire = vi.spyOn(ExecutionContext.prototype, "acquire").mockRejectedValue(new Error("Collector forbidden"));
  try {
    await convertToOutput([{bytes}], options, {workingFiles: {fs, directory: "/", cacheBytes: 16384}, output: {
      async write(chunk) {expect(chunk.length).toBeLessThanOrEqual(16384); chunks.push(chunk.slice());}, async close() {}, async abort() {}
    }});
    expect(acquire).not.toHaveBeenCalled();
    expect(Buffer.concat(chunks)).toEqual(Buffer.from(result.bytes));
    expect(await readFuseDirectory(fs, "/")).toEqual([]);
  } finally {acquire.mockRestore(); await fs.destroy();}
  expect(bytes).toEqual(original);
});

for (const tag of ["sup", "sub"]) it(`overrides the semantic ${tag} fallback without applying its generic scale`, async () => {
  const position = tag === "sup" ? "33% 80%" : "-8% 80%";
  const bytes = encode(`<p><${tag} style="font-size:12pt;-soffice-text-position:${position}"><b>Target</b></${tag}></p>`);
  const eager = await convert([{bytes}], {from: "html", to: "odt"}, {});
  const json = await convert([{bytes}], {from: "html", to: "json"}, {});
  if (eager.kind !== "binary" || json.kind !== "text") throw new Error("Expected ODT and JSON");
  expect(content(eager.bytes)).toContain(`style:text-position="${position}"`);
  expect(content(eager.bytes)).not.toContain(`text:style-name="${tag === "sup" ? "Superscript" : "Subscript"}"`);
  const fs = createMemoryFuseFileSystem(), chunks: Uint8Array[] = [];
  try {
    await convertToOutput([{bytes: encode(json.text)}], {from: "json", to: "odt"}, {workingFiles: {fs, directory: "/", cacheBytes: 16384}, output: {
      async write(chunk) {chunks.push(chunk.slice());}, async close() {}, async abort() {}
    }});
    expect(Buffer.concat(chunks)).toEqual(Buffer.from(eager.bytes));
    expect(await readFuseDirectory(fs, "/")).toEqual([]);
  } finally {await fs.destroy();}
});

it("keeps generic script defaults and unrelated package parts unchanged", async () => {
  const options = {from: "html", to: "odt"};
  const result = await convert([{bytes: encode('<p>A<sup>B</sup><sub>C</sub>D</p>')}], options, {});
  const scoped = await convert([{bytes: encode('<p>A<span style="-soffice-text-position:33% 80%">B</span><span style="-soffice-text-position:-8% 80%">C</span>D</p>')}], options, {});
  if (result.kind !== "binary" || scoped.kind !== "binary") throw new Error("Expected ODT");
  expect(content(result.bytes)).toContain('style:text-position="super 58%"');
  expect(content(result.bytes)).toContain('style:text-position="sub 58%"');
  expect(content(result.bytes)).toContain('text:style-name="Superscript"');
  expect(content(result.bytes)).toContain('text:style-name="Subscript"');
  const parts = readZipArchiveEntries(scoped.bytes);
  for (const [name, bytes] of readZipArchiveEntries(result.bytes)) if (name !== "content.xml") expect(parts.get(name)).toEqual(bytes);
});

it("bounds the resolved property and ignores malformed or oversized declarations", async () => {
  const bytes = document('-soffice-text-position:33% 80%;font-family:"ignore;-soffice-text-position:-8% 80%";' +
    'unrelated:x;'.repeat(1600) + '-soffice-text-position:super 58%;-soffice-text-position:' + 'x'.repeat(4200) + ';font-size:12pt');
  const result = await convert([{bytes}], {from: "json", to: "odt"}, {});
  if (result.kind !== "binary") throw new Error("Expected ODT");
  expect(content(result.bytes)).toContain('style:text-position="33% 80%"');
  expect(content(result.bytes)).not.toContain('style:text-position="-8% 80%"');
});

for (const limits of [{references: 0}, {retainedBytes: 1024}, {outputBytes: 64}]) it(`cleans script styles after a ${Object.keys(limits)[0]} limit`, async () => {
  const bytes = document('-soffice-text-position:33% 80%'), options = {from: "json", to: "odt"};
  const fs = createMemoryFuseFileSystem(), write = vi.fn();
  await expect(convert([{bytes}], options, {limits})).rejects.toMatchObject({code: "E_LIMIT"});
  try {
    await expect(convertToOutput([{bytes}], options, {limits, workingFiles: {fs, directory: "/", cacheBytes: 16384}, output: {write, async close() {}, async abort() {}}}))
      .rejects.toMatchObject({code: "E_LIMIT"});
    expect(write).not.toHaveBeenCalled();
    expect(await readFuseDirectory(fs, "/")).toEqual([]);
  } finally {await fs.destroy();}
});
