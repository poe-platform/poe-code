import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { expect, it, onTestFinished } from "vitest";
import { applyDocumentTemplate, editDocumentControls, inspectDocumentControls } from "./index.js";
import { inspectDocumentRuns } from "./text-resource-read.js";
import { readPackage, xmlStructure } from "../tests/assertions.js";
import { textFixture, w } from "../tests/fixtures/text.js";

const checkboxNamespace = "http://schemas.microsoft.com/office/word/2010/wordml";
const slots = ["ascii", "hAnsi", "eastAsia", "cs"];
const scenarios = ["default", "prefixed", "rebound", "unbound", "prefixed-rebound"] as const;

async function fixture(scenario: typeof scenarios[number], existing: boolean, strict: boolean) {
  const prefix = scenario.startsWith("prefixed") ? "w:" : "";
  const bindings = (scenario === "rebound" || scenario === "prefixed-rebound") ? `xmlns:w="urn:retained" xmlns:alt="${w}"`
    : scenario === "unbound" ? 'xmlns:w="urn:retained" xmlns:ww="urn:also-retained"' : "";
  const fonts = existing ? `<${scenario === "prefixed-rebound" ? "f:" : prefix}rFonts ${bindings} xmlns:f="${w}" f:hint="eastAsia"${slots.map(slot => ` f:${slot}="Original"`).join("")} f:asciiTheme="minorHAnsi"/>` : "";
  return textFixture(`<w:p><w:r><w:t>Before</w:t></w:r><w:sdt xmlns:c="${checkboxNamespace}"><w:sdtPr><w:id w:val="7"/><w:tag w:val="CHECK"/><c:checkbox><c:checked c:val="0"/><c:checkedState c:val="2612" c:font="Courier New"/><c:uncheckedState c:val="2610" c:font="Arial"/></c:checkbox></w:sdtPr><${prefix}sdtContent xmlns="${w}" ${existing ? "" : bindings}><${prefix}r><${prefix}rPr><${prefix}b/>${fonts}</${prefix}rPr><${prefix}t>☐</${prefix}t></${prefix}r></${prefix}sdtContent></w:sdt><w:r><w:t>After</w:t></w:r></w:p><w:sectPr><w:pgSz w:w="12240" w:h="15840"/></w:sectPr>`, {}, strict);
}

for (const route of ["scalar", "template"] as const) {
  // Both entry points share the scalar writer; exercise binding edge cases once.
  const cases = (route === "scalar" ? scenarios : scenarios.slice(0, 2))
    .flatMap(scenario => (scenario === "prefixed-rebound" ? [true] : [false, true]).flatMap(existing => [false, true].map(strict => ({ scenario, existing, strict }))));
  it.each(cases)(`${route} preserves qualified checkbox fonts through saved refill: $scenario existing=$existing strict=$strict`, async ({ scenario, existing, strict }) => {
    const input = await fixture(scenario, existing, strict), original = input.slice();
    const filesystem = createMemoryFuseFileSystem();
    onTestFinished(() => filesystem.destroy());
    await writeFuseFile(filesystem, "/input.docx", input);
    const context = { signal: new AbortController().signal, filesystem, encoding: { order: "input", compression: "store" } as const };
    const namespace = strict ? "http://purl.oclc.org/ooxml/wordprocessingml/main" : w;
    let source: Uint8Array = input;
    for (const checked of [true, false]) {
      const before = source.slice(), options = { output: "/output.docx", force: true };
      if (route === "scalar") await editDocumentControls(source, { control: 1, checked, ...options }, context);
      else await applyDocumentTemplate(source, { data: { values: [{ binding: "CHECK", value: checked }] }, ...options }, context);
      const output = await readFuseFile(filesystem, "/output.docx"), parts = readPackage(output), baseline = readPackage(source);
      expect([...parts.keys()]).toEqual([...baseline.keys()]);
      for (const [name, bytes] of baseline) if (name !== "word/document.xml") expect(parts.get(name), name).toEqual(bytes);
      const font = checked ? "Courier New" : "Arial", glyph = checked ? "☒" : "☐";
      const expected = xmlStructure(baseline.get("word/document.xml")!), pending = [expected];
      while (pending.length) {
        const node = pending.pop()!;
        if (node.name === `{${checkboxNamespace}}checked`) node.attributes[`{${checkboxNamespace}}val`] = checked ? "1" : "0";
        if (node.name === `{${namespace}}rPr` && !node.children.some(child => typeof child !== "string" && child.name === `{${namespace}}rFonts`)) {
          node.children.push({ name: `{${namespace}}rFonts`, attributes: {}, children: [] });
        }
        if (node.name === `{${namespace}}rFonts`) {
          delete node.attributes[`{${namespace}}asciiTheme`];
          for (const slot of slots) node.attributes[`{${namespace}}${slot}`] = font;
        }
        if (node.name === `{${namespace}}t` && !["Before", "After"].includes(String(node.children[0]))) {
          node.children = [glyph];
          node.attributes["{http://www.w3.org/XML/1998/namespace}space"] = "preserve";
        }
        for (const child of node.children) if (typeof child !== "string") pending.push(child);
      }
      expect(xmlStructure(parts.get("word/document.xml")!)).toEqual(expected);
      expect((await inspectDocumentControls(output, {}, context)).items[0]).toMatchObject({ kind: "checkbox", support: "supported", value: checked, tag: "CHECK" });
      const run = (await inspectDocumentRuns(output, {}, context)).items.find(item => item.text === glyph)!;
      expect(Object.fromEntries(run.properties.map(property => [property.name, property.value])))
        .toMatchObject({ ascii: font, highAnsi: font, eastAsia: font, complexScript: font, bold: true });
      expect(source).toEqual(before);
      source = output;
    }
    expect(await readFuseFile(filesystem, "/input.docx")).toEqual(original);
  });

  it.each(["cancellation", "work", "serializedOutput", "publication"] as const)(`${route} keeps source and destination intact on %s failure`, async failure => {
    const input = await fixture("default", false, false), original = input.slice();
    const backing = createMemoryFuseFileSystem();
    onTestFinished(() => backing.destroy());
    const sentinel = new TextEncoder().encode("Existing output");
    await writeFuseFile(backing, "/input.docx", input);
    await writeFuseFile(backing, "/output.docx", sentinel);
    const context = { signal: failure === "cancellation" ? AbortSignal.abort() : new AbortController().signal,
      encoding: { order: "input", compression: "store" } as const,
      filesystem: failure === "publication" ? { ...backing, publish: async () => { throw new Error("Publication failed"); } } : backing };
    const options = { output: "/output.docx", force: true,
      ...(failure === "work" || failure === "serializedOutput" ? { limit: [{ name: failure, value: 1 }] } : {}) };
    const result = route === "scalar" ? editDocumentControls(input, { control: 1, checked: true, ...options }, context)
      : applyDocumentTemplate(input, { data: { values: [{ binding: "CHECK", value: true }] }, ...options }, context);
    await expect(result).rejects.toMatchObject({ code: failure === "cancellation" ? "cancelled" : failure === "publication" ? "sink-failure" : "limit-exceeded" });
    expect(input).toEqual(original);
    expect(await readFuseFile(backing, "/input.docx")).toEqual(original);
    expect(await readFuseFile(backing, "/output.docx")).toEqual(sentinel);
  });
}
