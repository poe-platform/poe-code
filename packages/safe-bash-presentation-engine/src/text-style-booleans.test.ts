import { beforeAll, describe, expect, it } from "vitest";
import { createMemoryFuseFileSystem, readFuseDirectory } from "@poe-code/safe-fs";
import { parseXmlPart } from "./xml.js";
import { resolveTextStyles, type TextStyleRecord } from "./text-style-resolution.js";
import { openRetainedTextStyles } from "./retained-text-styles.js";
import { literal } from "./retained-values.js";

const forms = [
  ["true", "true", true], ["false", "false", false], ["1", "1", true], ["0", "0", false],
  [" true ", " true ", true], [" false ", " false ", false], [" 1 ", " 1 ", true], [" 0 ", " 0 ", false],
  ["&#x9;true&#xA;", "\ttrue\n", true], ["&#xD;false&#x9;", "\rfalse\t", false],
  ["TRUE", "TRUE", null], ["&#xA0;true&#xA0;", "\u00a0true\u00a0", null], ["tr ue", "tr ue", null],
  ["", "", null], [" &#x9;&#xA;&#xD;", " \t\n\r", null],
  ["true&#x9;false", "true\tfalse", null], ["&#x2003;true", "\u2003true", null],
  ["true&#x2028;", "true\u2028", null], ["false&#x2029;", "false\u2029", null]
] as const;
const cases = forms.flatMap(([form, token, value]) =>
  (["bold", "italic"] as const).flatMap(property =>
    (["run", "paragraph", "layout"] as const).map(layer => ({
      form, token, value, property, attribute: property === "bold" ? "b" : "i", layer
    }))));

for (const dialect of ["transitional", "strict"]) describe(`${dialect} text style booleans`, () => {
  const p = dialect === "strict" ? "http://purl.oclc.org/ooxml/presentationml/main" : "http://schemas.openxmlformats.org/presentationml/2006/main";
  const a = dialect === "strict" ? "http://purl.oclc.org/ooxml/drawingml/main" : "http://schemas.openxmlformats.org/drawingml/2006/main";
  const shape = (id: number, body: string) => `<p:sp><p:nvSpPr><p:cNvPr id="${id}"/><p:nvPr><p:ph type="body" idx="${id}"/></p:nvPr></p:nvSpPr><p:txBody>${body}</p:txBody></p:sp>`;
  const drawing = (name: string, shapes: string[]) => `<p:${name} xmlns:p="${p}" xmlns:a="${a}"><p:cSld><p:spTree>${shapes.join("")}</p:spTree></p:cSld></p:${name}>`;
  let buffered: readonly TextStyleRecord[], retained: unknown[];
  beforeAll(async () => {
    const slide = [], layout = [];
    for (const [index, entry] of cases.entries()) {
      const attr = `${entry.attribute}="${entry.form}"`;
      slide.push(shape(index + 2, `<a:p>${entry.layer === "paragraph" ? `<a:pPr><a:defRPr ${attr}/></a:pPr>` : ""}<a:r>${entry.layer === "run" ? `<a:rPr ${attr}/>` : ""}<a:t>Formatting</a:t></a:r></a:p>`));
      layout.push(shape(index + 2, `<a:lstStyle><a:lvl1pPr><a:defRPr ${entry.layer === "layout" ? attr : `${entry.attribute}="0"`}/></a:lvl1pPr></a:lstStyle>`));
    }
    const files = { slide: drawing("sld", slide), layout: drawing("sldLayout", layout) };
    const part = (name: keyof typeof files) => ({ part: `/${name}.xml`, root: parseXmlPart(new TextEncoder().encode(files[name])).root });
    buffered = resolveTextStyles({ slide: part("slide"), layout: part("layout") });
    const fs = createMemoryFuseFileSystem();
    try {
      const session = await openRetainedTextStyles({
        slide: { part: "/slide.xml", source: () => literal(files.slide) },
        layout: { part: "/layout.xml", source: () => literal(files.layout) }
      }, { workingStorage: { fs, directory: "/", cacheBytes: 16384 } });
      try {
        retained = [];
        for await (const record of session.records()) retained.push(await materialize(record));
      } finally { await session.close(); }
      expect(await readFuseDirectory(fs, "/")).toEqual([]);
    } finally { await fs.destroy(); }
    expect(buffered).toHaveLength(cases.length);
    expect(retained).toHaveLength(cases.length);
  });
  for (const route of ["buffered", "retained"]) for (const [index, entry] of cases.entries()) {
    it(`${route} ${entry.layer} ${entry.property}=${entry.form}`, () => {
      expect((route === "buffered" ? buffered : retained)[index]).toMatchObject({
        properties: { [entry.property]: {
          value: entry.value, token: entry.token,
          status: entry.value === null ? "unresolved" : "resolved",
          reason: entry.value === null ? "invalid-boolean" : null,
          source: { part: entry.layer === "layout" ? "/layout.xml" : "/slide.xml", layer: entry.layer }
        } }
      });
      if (route === "retained") expect(retained[index]).toEqual(buffered[index]);
    });
  }
});

async function materialize(value: unknown): Promise<unknown> {
  if (typeof value === "function") {
    let text = "";
    const decoder = new TextDecoder();
    for await (const bytes of value()) text += decoder.decode(bytes, { stream: true });
    return text + decoder.decode();
  }
  if (Array.isArray(value)) return Promise.all(value.map(materialize));
  if (value && typeof value === "object") return Object.fromEntries(await Promise.all(Object.entries(value).map(async ([key, item]) => [key, await materialize(item)])));
  return value;
}

it("streams long Boolean whitespace and preserves the complete token", async () => {
  const fs = createMemoryFuseFileSystem(), padding = " ".repeat(32768), token = `${padding}false${padding}`;
  async function* source() {
    yield* literal('<p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><p:cSld><p:spTree><p:sp><p:nvSpPr><p:cNvPr id="2"/></p:nvSpPr><p:txBody><a:p><a:r><a:rPr b="');
    for (let offset = 0; offset < token.length; offset += 7) yield* literal(token.slice(offset, offset + 7));
    yield* literal('"/><a:t>Text</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:sld>');
  }
  try {
    const session = await openRetainedTextStyles({ slide: { part: "/slide.xml", source } }, { workingStorage: { fs, directory: "/", cacheBytes: 16384 } });
    try {
      const record = (await session.records().next()).value;
      expect(await materialize(record)).toMatchObject({ properties: { bold: {
        value: false, token, status: "resolved", reason: null, source: { part: "/slide.xml", layer: "run" }
      } } });
    } finally { await session.close(); }
    expect(await readFuseDirectory(fs, "/")).toEqual([]);
  } finally { await fs.destroy(); }
});
