import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { expect, it, onTestFinished } from "vitest";
import { editDocumentControls, executeDocumentBatch, inspectDocumentControls, applyDocumentTemplate } from "./index.js";
import { readPackage, xmlStructure } from "../tests/assertions.js";
import { textFixture, w } from "../tests/fixtures/text.js";

const encode = (value: string) => new TextEncoder().encode(value);
const scenarios = [
  { name: "default missing", prefix: "", existing: false },
  { name: "prefixed missing", prefix: "w:", existing: false },
  { name: "self-closing default", prefix: "", existing: false, empty: true },
  { name: "default existing", prefix: "", existing: true },
  { name: "prefixed existing", prefix: "w:", existing: true },
  { name: "default without a bound Word prefix", prefix: "", existing: false, bindings: 'xmlns:w="urn:retained"' },
  { name: "default with conflicting prefixes", prefix: "", existing: false, bindings: 'xmlns:w="urn:retained" xmlns:ww="urn:also-retained" xmlns:xv="urn:retained-xv"' }
];

async function fixture(scenario = scenarios[0]!, strict = false, format = "yyyy-MM-dd") {
  const metadata = scenario.empty ? "/>" : `><dateFormat xmlns:a="${w}" a:val="${format}"/><lid xmlns:a="${w}" a:val="en-US"/><calendar xmlns:a="${w}" a:val="gregorian"/><!--keep date metadata--></${scenario.prefix}date>`;
  const date = `<${scenario.prefix}date xmlns="${w}" ${scenario.bindings ?? ""} xml:lang='en-US'${scenario.existing ? ' w:fullDate="2000-01-01T00:00:00Z"' : ""}${metadata}`;
  return textFixture(`<w:p><w:r><w:t>Before</w:t></w:r><w:sdt><w:sdtPr><w:id w:val="7"/><w:tag w:val="DATE"/><w:alias w:val="Date"/>${date}</w:sdtPr><w:sdtContent><w:r><w:rPr><w:b/></w:rPr><w:t>Old</w:t></w:r></w:sdtContent></w:sdt><w:r><w:t>After</w:t></w:r></w:p>`, {}, strict);
}

for (const route of ["scalar", "batch", "template"] as const) {
  const cases = route === "scalar" ? scenarios.flatMap(scenario => [false, true].map(strict => ({ ...scenario, strict }))) : [{ ...scenarios[0]!, strict: false }];
  it.each(cases)(`${route} qualifies fullDate and refills saved output: $name; strict=$strict`, async scenario => {
    const input = await fixture(scenario, scenario.strict), original = input.slice();
    const filesystem = createMemoryFuseFileSystem();
    onTestFinished(() => filesystem.destroy());
    await writeFuseFile(filesystem, "/input.docx", input);
    const context = { signal: new AbortController().signal, filesystem, encoding: { order: "input", compression: "store" } as const };
    const namespace = scenario.strict ? "http://purl.oclc.org/ooxml/wordprocessingml/main" : w;
    let source: Uint8Array = input;
    for (const date of ["2024-02-29", "2025-03-01"]) {
      const sourceBefore = source.slice(), options = { output: "/output.docx", force: true };
      if (route === "scalar") await editDocumentControls(source, { control: 1, date, ...options }, context);
      else if (route === "batch") await executeDocumentBatch(source, { version: 1, operations: [{ operation: "controls.set", arguments: { control: 1, date } }] }, options, context);
      else await applyDocumentTemplate(source, { data: { values: [{ binding: "DATE", value: date }] }, ...options }, context);
      const output = await readFuseFile(filesystem, "/output.docx"), parts = readPackage(output), baseline = readPackage(source);
      expect([...parts.keys()]).toEqual([...baseline.keys()]);
      for (const [name, bytes] of baseline) if (name !== "word/document.xml") expect(parts.get(name), name).toEqual(bytes);
      const expected = xmlStructure(baseline.get("word/document.xml")!);
      const pending = [expected];
      while (pending.length) {
        const node = pending.pop()!;
        if (node.name === `{${namespace}}date`) node.attributes[`{${namespace}}fullDate`] = date + "T00:00:00Z";
        if (node.name === `{${namespace}}t` && !["Before", "After"].includes(String(node.children[0]))) {
          node.children = [date];
          node.attributes["{http://www.w3.org/XML/1998/namespace}space"] = "preserve";
        }
        for (const child of node.children) if (typeof child !== "string") pending.push(child);
      }
      expect(xmlStructure(parts.get("word/document.xml")!)).toEqual(expected);
      const xml = new TextDecoder().decode(parts.get("word/document.xml"));
      expect(xml).toContain("xml:lang='en-US'");
      for (const binding of (scenario.bindings ?? "").split(" ").filter(Boolean)) expect(xml).toContain(binding);
      expect((await inspectDocumentControls(output, {}, context)).items[0]).toMatchObject({ kind: "date", support: "supported", value: date + "T00:00:00Z", tag: "DATE", alias: "Date" });
      expect(source).toEqual(sourceBefore);
      source = output;
    }
    expect(await readFuseFile(filesystem, "/input.docx")).toEqual(original);
  });

  it.each(["invalid date", "unsupported format", "publication failure"])(`${route} preserves source and existing output on %s`, async failure => {
    const input = await fixture(scenarios[0], false, failure === "unsupported format" ? "MMMM d, yyyy" : "yyyy-MM-dd"), original = input.slice();
    const backing = createMemoryFuseFileSystem();
    onTestFinished(() => backing.destroy());
    await writeFuseFile(backing, "/input.docx", input);
    await writeFuseFile(backing, "/output.docx", encode("Existing output"));
    const context = { signal: new AbortController().signal, encoding: { order: "input", compression: "store" } as const,
      filesystem: failure === "publication failure" ? { ...backing, publish: async () => { throw new Error("Publication failed"); } } : backing };
    const date = failure === "invalid date" ? "2025-02-29" : "2024-02-29", options = { output: "/output.docx", force: true };
    const result = route === "scalar" ? editDocumentControls(input, { control: 1, date, ...options }, context)
      : route === "batch" ? executeDocumentBatch(input, { version: 1, operations: [{ operation: "controls.set", arguments: { control: 1, date } }] }, options, context)
      : applyDocumentTemplate(input, { data: { values: [{ binding: "DATE", value: date }] }, ...options }, context);
    await expect(result).rejects.toMatchObject({ code: failure === "invalid date" ? "usage" : failure === "unsupported format" ? "unsupported-edit" : "sink-failure" });
    expect(input).toEqual(original);
    expect(await readFuseFile(backing, "/input.docx")).toEqual(original);
    expect(await readFuseFile(backing, "/output.docx")).toEqual(encode("Existing output"));
  });
}
