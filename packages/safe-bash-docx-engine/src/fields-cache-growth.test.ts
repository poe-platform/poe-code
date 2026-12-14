import { expect, it } from "vitest";
import { Volume } from "memfs";
import { editDocumentFields, inspectDocumentFields } from "./fields.js";
import { readDocumentArchive } from "./admission.js";
import { parseDocumentXml, type XmlElement } from "./package-xml.js";
import { run, textContext, textFixture, w } from "../tests/fixtures/text.js";

const properties = '<w:rPr><w:b/></w:rPr>';
const emptyRun = '<w:r w:rsidR="12345678"><w:rPr><w:i/></w:rPr></w:r>';
const authoredEmpty = '<w:t xmlns:keep="urn:keep" keep:id="authored"></w:t>';
const plainEmpty = '<w:t></w:t>';
const instruction = '<w:r><w:instrText xml:space="preserve"> PAGE </w:instrText></w:r>';
const marker = (kind: string) => `<w:r><w:fldChar w:fldCharType="${kind}"/></w:r>`;
function field(form: string, cache: string) {
  return form === "simple" ? `<w:fldSimple w:instr=" PAGE " w:dirty="1" w:fldLock="0">${cache}</w:fldSimple>`
    : marker("begin") + instruction + marker("separate") + cache + marker("end");
}
function count(node: XmlElement, name: string): number {
  return Number(node.namespace === w && node.localName === name) + node.children.reduce((total, child) => total + count(child, name), 0);
}
async function replace(input: Uint8Array, result: string) {
  const volume = Volume.fromJSON({ "/output": "" });
  await editDocumentFields(input, { operation: "fields.set", options: { field: 1, result, output: "-" } }, {
    ...textContext, encoding: { order: "input", compression: "store" },
    stdout: { async write(bytes) { volume.appendFileSync("/output", bytes); } }
  });
  const output = new Uint8Array(volume.readFileSync("/output") as Buffer);
  const archive = await readDocumentArchive(output, textContext);
  const bytes = archive.members.find(member => member.name === "word/document.xml")!.bytes;
  return { output, archive, xml: new TextDecoder().decode(bytes), root: parseDocumentXml(bytes).root };
}

it.each(["simple", "complex"])("bounds %s field-cache text nodes across saved generations", async form => {
  for (const initial of ["<w:t>Old</w:t>", ""]) {
    for (const separator of ["\n", "\t"]) {
      const emptyText = initial ? `<w:r>${plainEmpty}${authoredEmpty}</w:r>` : "";
      const cache = `<w:r>${properties}${initial}</w:r>${emptyText}${emptyRun}`;
      const untouched = field("simple", run("Unselected"));
      let input = await textFixture(`<w:p>${run("BEFORE")}${field(form, cache)}${run("AFTER")}${untouched}</w:p>`);
      const original = await readDocumentArchive(input, textContext);
      let bound = 0, runs = 0;
      const values = [`A${separator}B`, "SINGLE", `C${separator}D`, `${separator}E${separator}${separator}F${separator}`, "", separator, `G${separator}H`];
      for (const [generation, result] of values.entries()) {
        const next = await replace(input, result);
        expect((await inspectDocumentFields(next.output, {}, textContext)).items[0]).toMatchObject({ instruction: " PAGE ", result });
        if (generation === 0) { bound = count(next.root, "t"); runs = count(next.root, "r"); }
        expect(count(next.root, "t"), `generation ${generation}, initial ${initial}, separator ${JSON.stringify(separator)}`).toBeLessThanOrEqual(bound);
        expect(count(next.root, "r")).toBe(runs);
        for (const preserved of [properties, emptyText, emptyRun, run("BEFORE"), run("AFTER"), untouched]) expect(next.xml).toContain(preserved);
        if (form === "complex") expect(next.xml).toContain(instruction);
        else expect(next.xml).toContain('w:instr=" PAGE " w:dirty="1" w:fldLock="0"');
        expect(next.archive.members.filter(member => member.name !== "word/document.xml")).toEqual(original.members.filter(member => member.name !== "word/document.xml"));
        input = next.output;
      }
    }
  }
});

it.each([
  '<w:t><!--keep-->Old</w:t>',
  '<w:t xmlns:keep="urn:keep" keep:id="original">Old</w:t>'
])("preserves rich cache text and refuses structural conversion atomically: %s", async text => {
  const input = await textFixture(`<w:p>${field("simple", `<w:r>${properties}${text}</w:r>`)}</w:p>`);
  const plain = await replace(input, "Plain");
  expect(plain.xml).toContain(text.replace("Old", "Plain"));
  const volume = Volume.fromJSON({ "/source": Buffer.from(plain.output), "/destination": "sentinel" });
  await expect(editDocumentFields(plain.output, { operation: "fields.set", options: { field: 1, result: "A\nB", output: "-" } }, {
    ...textContext, encoding: { order: "input", compression: "store" },
    stdout: { async write(bytes) { volume.appendFileSync("/destination", bytes); } }
  })).rejects.toMatchObject({ code: "unsupported-edit" });
  expect(volume.readFileSync("/source")).toEqual(Buffer.from(plain.output));
  expect(volume.readFileSync("/destination", "utf8")).toBe("sentinel");
});

it.each([
  '<w:t><!--keep-->Old</w:t>',
  '<w:t xmlns:keep="urn:keep" keep:id="original">Old</w:t>'
])("retains metadata on nonempty cache segments after a control: %s", async text => {
  const input = await textFixture(`<w:p>${field("simple", `<w:r>${properties}<w:t>First</w:t><w:br/>${text}</w:r>`)}</w:p>`);
  const next = await replace(input, "Plain");
  expect(next.xml).toContain(text.replace("Old", ""));
  expect((await inspectDocumentFields(next.output, {}, textContext)).items[0]!.result).toBe("Plain");
});
