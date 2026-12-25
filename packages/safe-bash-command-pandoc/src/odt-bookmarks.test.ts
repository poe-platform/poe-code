import {expect, it, vi} from "vitest";
import {SaxesParser} from "saxes";
import {encodeXML} from "entities";
import {readZipArchiveEntries} from "@poe-code/office-package/zip-sync";
import {createMemoryFuseFileSystem, readFuseDirectory} from "@poe-code/safe-fs/core";
import {convert, convertToOutput} from "./engine.js";
import {ExecutionContext} from "./execution.js";
import cases from "./odt-bookmark-cases.json" with {type: "json"};

// Corrected HTML intermediates and point offsets/link ownership recorded from
// @matbee/libreoffice-converter 2.7.2 WASM DOCX imports, wrapper
// b72a3d584bc28c5111afafcf25def7a24fb5fcb0 with pinned fonts.
// Archive SHA-256: 9c0df8824bbd66966b6b7915e8038d4b2131269412bbc528533173b706899aa3.
// Adding only ODT point bookmarks restored the recorded destinations on WASM
// reread without changing pixels at 72/144 DPI. Page-break loss is separate.
const encode = (value: string) => new TextEncoder().encode(value);
const content = (bytes: Uint8Array) => new TextDecoder().decode(readZipArchiveEntries(bytes).get("content.xml"));
function inspect(xml: string) {
  const paragraphs: string[] = [], bookmarks: {name: string; paragraph: number; offset: number}[] = [];
  const links: {href: string; paragraph: number; text: string}[] = [];
  let paragraph = -1, inParagraph = false, link: typeof links[number] | undefined;
  const append = (value: string) => {if (inParagraph) paragraphs[paragraph] += value; if (link) link.text += value;};
  const parser = new SaxesParser({xmlns: true});
  parser.on("opentag", tag => {
    if (tag.name === "text:p" || tag.name === "text:h") {paragraph++; paragraphs.push(""); inParagraph = true;}
    if (tag.name.startsWith("text:bookmark")) {
      expect(tag.name).toBe("text:bookmark");
      bookmarks.push({name: tag.attributes["text:name"]!.value, paragraph, offset: paragraphs[paragraph]!.length});
    }
    if (tag.name === "text:a") {link = {href: tag.attributes["xlink:href"]!.value, paragraph, text: ""}; links.push(link);}
    if (tag.name === "text:s") append(" ");
  });
  parser.on("text", append);
  parser.on("closetag", tag => {
    if (tag.name === "text:p" || tag.name === "text:h") inParagraph = false;
    if (tag.name === "text:a") link = undefined;
  });
  parser.write(xml).close();
  return {paragraphs, bookmarks, links};
}

async function write(bytes: Uint8Array, retained: boolean, from = "html") {
  if (!retained) {
    const result = await convert([{bytes}], {from, to: "odt"}, {});
    if (result.kind !== "binary") throw new Error("Expected ODT");
    return result.bytes;
  }
  if (from !== "json") {
    const json = await convert([{bytes}], {from, to: "json"}, {});
    if (json.kind !== "text") throw new Error("Expected JSON");
    bytes = encode(json.text);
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

for (const retained of [false, true]) for (const sample of cases) it(`preserves recorded point destinations (${retained ? "retained" : "eager"}): ${sample.name}`, async () => {
  const bytes = encode(sample.html), original = bytes.slice();
  const xml = content(await write(bytes, retained));
  // The HTML reader also assigns an automatic identifier to this heading.
  const bookmarks = sample.name === "heading-id" ? [{name: "destination", paragraph: 1, offset: 0}, ...sample.bookmarks] : sample.bookmarks;
  expect(inspect(xml)).toEqual({paragraphs: sample.paragraphs, bookmarks, links: sample.links});
  expect(bytes).toEqual(original);
});

for (const retained of [false, true]) it(`preserves heading destinations through ODT round trips (${retained ? "retained" : "eager"})`, async () => {
  const markdown = "# Heading {#destination}\n\n[Jump](#destination)\n\n[Span]{#span}\n\n[Span link](#span)\n\n## Unlabelled\n";
  const result = await write(encode(markdown), retained, "markdown-auto_identifiers");
  const expected = {
    paragraphs: ["Heading", "Jump", "Span", "Span link", "Unlabelled"],
    bookmarks: [{name: "destination", paragraph: 0, offset: 0}, {name: "span", paragraph: 2, offset: 0}],
    links: [{href: "#destination", paragraph: 1, text: "Jump"}, {href: "#span", paragraph: 3, text: "Span link"}]
  };
  for (const bytes of [result, await write(result, retained, "odt")]) {
    const xml = content(bytes);
    expect(inspect(xml)).toEqual(expected);
    expect(xml).toContain('<text:h text:outline-level="1"><text:bookmark text:name="destination"/>Heading</text:h>');
    expect(xml).toContain('<text:h text:outline-level="2">Unlabelled</text:h>');
  }
});

for (const retained of [false, true]) it(`escapes heading identifiers without changing their link targets (${retained ? "retained" : "eager"})`, async () => {
  const name = '<&"Ω😀>';
  const bytes = encode(JSON.stringify({"pandoc-api-version": [1,23,1,2], meta: {}, blocks: [
    {t: "Header", c: [3, [name, [], []], [{t: "Str", c: "Heading"}]]},
    {t: "Para", c: [{t: "Link", c: [["", [], []], [{t: "Str", c: "Jump"}], ["#" + name, ""]]}]}
  ]}));
  expect(inspect(content(await write(bytes, retained, "json")))).toEqual({
    paragraphs: ["Heading", "Jump"], bookmarks: [{name, paragraph: 0, offset: 0}],
    links: [{href: "#" + name, paragraph: 1, text: "Jump"}]
  });
});

for (const retained of [false, true]) it(`preserves styled and empty adjacent Span destinations (${retained ? "retained" : "eager"})`, async () => {
  const name = '<&"Ω😀>';
  const html = (id: string) => '<p>Before<span id="' + encodeXML(id) + '" style="color:#123456"><b>Target</b></span>' +
    '<span id="' + (id ? "empty" : "") + '"></span><i>After</i></p><p>Target</p>';
  const result = await write(encode(html(name)), retained), control = await write(encode(html("")), retained);
  expect(inspect(content(result))).toEqual({paragraphs: ["BeforeTargetAfter", "Target"], bookmarks: [
    {name, paragraph: 0, offset: 6}, {name: "empty", paragraph: 0, offset: 12}
  ], links: []});
  expect(content(result).replaceAll(`<text:bookmark text:name="${encodeXML(name)}"/>`, "").replaceAll('<text:bookmark text:name="empty"/>', "")).toBe(content(control));
  const parts = readZipArchiveEntries(control);
  for (const [name, bytes] of readZipArchiveEntries(result)) if (name !== "content.xml") expect(bytes).toEqual(parts.get(name));
});

for (const heading of [false, true]) it(`streams long ${heading ? "heading" : "Span"} bookmark names across Unicode chunks without collecting the retained document`, async () => {
  const name = "x".repeat(8191) + "😀<&" + "y".repeat(8192);
  const bytes = encode(JSON.stringify({"pandoc-api-version": [1,23,1,2], meta: {}, blocks: [
    heading ? {t: "Header", c: [1, [name, [], []], [{t: "Str", c: "Destination"}]]}
      : {t: "Para", c: [{t: "Span", c: [[name, [], []], []]}, {t: "Str", c: "Destination"}]}
  ]}));
  const eager = await write(bytes, false, "json"), retained = await write(bytes, true, "json");
  expect(retained).toEqual(Buffer.from(eager));
  expect(inspect(content(retained)).bookmarks).toEqual([{name, paragraph: 0, offset: 0}]);
});

for (const heading of [false, true]) for (const failure of ["invalid name", "output limit", "retained limit", "cancel"] as const) it(`cleans ${heading ? "heading" : "Span"} bookmark output on ${failure}`, async () => {
  const name = failure === "invalid name" ? "bad\u0001name" : "target";
  const bytes = encode(JSON.stringify({"pandoc-api-version": [1,23,1,2], meta: {}, blocks: [
    heading ? {t: "Header", c: [1, [name, [], []], []]} : {t: "Para", c: [{t: "Span", c: [[name, [], []], []]}]}
  ]}));
  const limits = failure === "output limit" ? {outputBytes: 64} : failure === "retained limit" ? {retainedBytes: 1024} : {};
  const signal = failure === "cancel" ? AbortSignal.abort() : new AbortController().signal;
  const error = {code: failure === "invalid name" ? "E_PARSE" : failure === "cancel" ? "E_CANCELLED" : "E_LIMIT"};
  await expect(convert([{bytes}], {from: "json", to: "odt"}, {limits, signal})).rejects.toMatchObject(error);
  const fs = createMemoryFuseFileSystem(), write = vi.fn(), close = vi.fn();
  try {
    await expect(convertToOutput([{bytes}], {from: "json", to: "odt"}, {limits, signal, workingFiles: {fs, directory: "/", cacheBytes: 16384},
      output: {write, close, async abort() {}}
    })).rejects.toMatchObject(error);
    expect(write).not.toHaveBeenCalled(); expect(close).not.toHaveBeenCalled();
    expect(await readFuseDirectory(fs, "/")).toEqual([]);
  } finally {await fs.destroy();}
});
