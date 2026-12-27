import { expect, it } from "vitest";
import { DocumentBudget } from "./budget.js";
import { editDocumentLinks, inspectDocumentLinks } from "./links.js";
import { readDocumentArchive } from "./admission.js";
import { run, textContext, textFixture } from "../tests/fixtures/text.js";

it("edits sibling links within a bounded retained-byte budget and preserves selection order", async () => {
  const input = await textFixture(`<w:p>${Array.from({ length: 64 }, (_, i) => `<w:hyperlink w:anchor="old${i}">${run(`Link ${i} &amp; café`)}</w:hyperlink>`).join("")}</w:p>`);
  const chunks: Uint8Array[] = [];
  const result = await editDocumentLinks(input, { operation: "links.set", options: { all: true, target: "https://example.invalid/new?a=1&b=2", output: "-" } }, {
    ...textContext, budget: new DocumentBudget({ retainedBytes: 32 * 1024 * 1024 }),
    encoding: { order: "input", compression: "store" }, stdout: { async write(bytes) { chunks.push(bytes); } }
  });
  const output = Buffer.concat(chunks);
  const listed = await inspectDocumentLinks(output, {}, textContext);
  expect(listed.items.map(item => item.text)).toEqual(Array.from({ length: 64 }, (_, i) => `Link ${i} & café`));
  expect(listed.items.every(item => item.address === "https://example.invalid/new?a=1&b=2")).toBe(true);
  expect(result.changes.map(change => change.before.value.path.at(-1))).toEqual(Array.from({ length: 64 }, (_, i) => i));
  const archive = await readDocumentArchive(output, textContext);
  expect(archive.package.relationships("/word/document.xml").map(edge => [edge.rId, edge.target_ref])).toEqual([["rId1", "https://example.invalid/new?a=1&b=2"]]);
});

it.each([false, true])("unwraps sibling links without changing labels, trivia or inherited namespaces (strict=%s)", async strict => {
  const label = '<!--keep--><w:r><w:rPr><w:b/></w:rPr><w:t> A &amp; café </w:t></w:r><w:r/>';
  const input = await textFixture(`<w:p><w:hyperlink w:anchor="a" xml:space="preserve" xml:lang="pl">${label}</w:hyperlink>${run("between")}<w:hyperlink w:anchor="b">${run("B")}</w:hyperlink></w:p>`, {}, strict);
  const chunks: Uint8Array[] = [];
  const result = await editDocumentLinks(input, { operation: "links.remove", options: { all: true, output: "-" } }, {
    ...textContext, encoding: { order: "input", compression: "store" }, stdout: { async write(bytes) { chunks.push(bytes); } }
  });
  const archive = await readDocumentArchive(Buffer.concat(chunks), textContext);
  const xml = new TextDecoder().decode(archive.members.find(member => member.name === "word/document.xml")!.bytes);
  expect(xml).toContain('<!--keep-->');
  expect(xml).toContain('xml:space="preserve"');
  expect(xml).toContain('xml:lang="pl"');
  expect(xml).toContain(' A &amp; café ');
  expect(xml.indexOf(' A &amp; café ')).toBeLessThan(xml.indexOf('between'));
  expect(xml.indexOf('between')).toBeLessThan(xml.indexOf('>B<'));
  expect(result.changes.map(change => change.before.value.path.at(-1))).toEqual([0, 2]);
  expect(result.changes.every(change => change.after.kind === "paragraph")).toBe(true);
  const original = await readDocumentArchive(input, textContext);
  for (const member of archive.members.filter(member => member.name !== "word/document.xml"))
    expect(member.bytes).toEqual(original.members.find(before => before.name === member.name)!.bytes);
});

it("rejects a later unsupported selection without publishing earlier staged edits", async () => {
  const input = await textFixture(`<w:p><w:fldSimple w:instr="REF old"><w:hyperlink w:anchor="old">${run("field")}</w:hyperlink></w:fldSimple><w:hyperlink w:anchor="old">${run("editable")}</w:hyperlink></w:p>`);
  const chunks: Uint8Array[] = [];
  await expect(editDocumentLinks(input, { operation: "links.set", options: { all: true, bookmark: "new", output: "-" } }, {
    ...textContext, encoding: { order: "input", compression: "store" }, stdout: { async write(bytes) { chunks.push(bytes); } }
  })).rejects.toMatchObject({ code: "unsupported-edit" });
  expect(chunks).toEqual([]);
});

it("retains a text-box link edit when its containing hyperlink is edited afterwards", async () => {
  const inner = `<w:p><w:hyperlink w:anchor="inner">${run("nested")}</w:hyperlink></w:p>`;
  const input = await textFixture(`<w:p><w:hyperlink w:anchor="outer"><w:r><w:pict><v:shape xmlns:v="urn:schemas-microsoft-com:vml" style="width:10pt;height:20pt"><v:textbox><w:txbxContent>${inner}</w:txbxContent></v:textbox></v:shape></w:pict></w:r></w:hyperlink></w:p>`);
  const chunks: Uint8Array[] = [];
  const result = await editDocumentLinks(input, { operation: "links.set", options: { all: true, scope: "all-stories", bookmark: "new", output: "-" } }, {
    ...textContext, encoding: { order: "input", compression: "store" }, stdout: { async write(bytes) { chunks.push(bytes); } }
  });
  const listed = await inspectDocumentLinks(Buffer.concat(chunks), { scope: "all-stories" }, textContext);
  expect(listed.items.map(item => item.fragment)).toEqual(["new", "new"]);
  expect(result.changes).toHaveLength(2);
  expect(result.changes[0]!.before.value.path.length).toBeLessThan(result.changes[1]!.before.value.path.length);
});
