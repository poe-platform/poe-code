import { expect, it } from "vitest";
import { replaceDocumentText, extractDocumentText, openDocumentLocations, getDocumentXml } from "./index.js";
import { paragraph, run, textContext, textFixture } from "../tests/fixtures/text.js";

const cases = [
  { selector: "link", content: `<w:hyperlink w:anchor="local">${run("coast")}</w:hyperlink>` },
  { selector: "control", content: `<w:sdt><w:sdtPr/><w:sdtContent>${run("coast")}</w:sdtContent></w:sdt>` },
  { selector: "revision", content: `<w:ins w:id="8" w:author="Editor">${run("coast")}</w:ins>` },
  { selector: "field", content: `<w:fldSimple w:instr="PAGE">${run("coast")}</w:fldSimple>` },
  { selector: "field", content: `<w:r><w:fldChar w:fldCharType="begin"/><w:instrText> REF coast </w:instrText><w:fldChar w:fldCharType="separate"/><w:t>coast</w:t><w:fldChar w:fldCharType="end"/><w:t> coast</w:t></w:r>`, suffix: " coast" },
  { selector: "bookmark", content: `<w:bookmarkStart w:id="7" w:name="Harbor"/>${run("coast")}<w:bookmarkEnd w:id="7"/>` }
] as const;

it.each(cases)("replaces only the selected $selector occurrence", async ({ selector, content, ...rest }) => {
  const body = paragraph("coast") + `<w:p>${run("coast ")}${content}${run(" coast")}</w:p>`;
  const input = await textFixture(body);
  const document = await openDocumentLocations(input, textContext);
  const location = selector === "revision" ? document.at("annotation", 1) : document.at(selector, 1);
  for (const selection of [{ paragraph: 2, [selector]: 1 }, { select: location.token }]) {
    const chunks: Uint8Array[] = [];
    const result = await replaceDocumentText(input, { find: "coast", with: "shore", all: true, output: "-", ...selection }, {
      ...textContext, encoding: { order: "input", compression: "store" }, stdout: { async write(bytes) { chunks.push(bytes.slice()); } }
    });
    const output = Buffer.concat(chunks);
    expect(result.changed).toBe(true);
    expect(result.changes).toHaveLength(1);
    expect((await extractDocumentText(output, textContext)).text).toBe(`coast\ncoast shore${"suffix" in rest ? rest.suffix : ""} coast`);
    const xml = new TextDecoder().decode(await getDocumentXml(output, textContext, { part: "/word/document.xml", raw: true }) as Uint8Array);
    if (content.includes("instrText")) expect(xml).toContain(" REF coast ");
  }
});

it.each(["bookmark", "field"] as const)("restricts a multi-paragraph %s range and preserves surrounding text", async selector => {
  const start = selector === "bookmark" ? '<w:bookmarkStart w:id="3" w:name="Range"/>' : '<w:r><w:fldChar w:fldCharType="begin"/><w:instrText> REF coast </w:instrText><w:fldChar w:fldCharType="separate"/></w:r>';
  const end = selector === "bookmark" ? '<w:bookmarkEnd w:id="3"/>' : '<w:r><w:fldChar w:fldCharType="end"/></w:r>';
  const input = await textFixture(`<w:p>${run("coast ")}${start}${run("coast")}</w:p><w:p>${run("coast")}${end}${run(" coast")}</w:p>`);
  const chunks: Uint8Array[] = [];
  const result = await replaceDocumentText(input, { [selector]: 1, find: "coast", with: "shore", all: true, output: "-" }, {
    ...textContext, encoding: { order: "input", compression: "store" }, stdout: { async write(bytes) { chunks.push(bytes.slice()); } }
  });
  expect(result.changes).toHaveLength(2);
  expect((await extractDocumentText(Buffer.concat(chunks), textContext)).text).toBe("coast shore\nshore coast");
});

it("preserves locked-control rejection without publishing bytes", async () => {
  const input = await textFixture(`<w:p><w:sdt><w:sdtPr><w:lock w:val="contentLocked"/></w:sdtPr><w:sdtContent>${run("coast")}</w:sdtContent></w:sdt></w:p>`);
  const chunks: Uint8Array[] = [];
  await expect(replaceDocumentText(input, { control: 1, find: "coast", with: "shore", all: true, output: "-" }, {
    ...textContext, encoding: { order: "input", compression: "store" }, stdout: { async write(bytes) { chunks.push(bytes); } }
  })).rejects.toMatchObject({ code: "unsupported-edit" });
  expect(chunks).toEqual([]);
});

it.each(["final", "original"] as const)("keeps revision ordinals stable in the %s view", async view => {
  const input = await textFixture(`<w:p><w:ins w:id="8" w:author="Editor">${run("coast")}</w:ins><w:del w:id="9" w:author="Editor"><w:r><w:delText>coast</w:delText></w:r></w:del></w:p>`);
  const chunks: Uint8Array[] = [];
  const result = await replaceDocumentText(input, { revision: 2, view, find: "coast", with: "shore", all: true, allowEmpty: true, output: "-" }, {
    ...textContext, encoding: { order: "input", compression: "store" }, stdout: { async write(bytes) { chunks.push(bytes.slice()); } }
  });
  expect(result.changed).toBe(view === "original");
  expect((await extractDocumentText(Buffer.concat(chunks), textContext, { view: "all" })).text).toBe(view === "original" ? "coastshore" : "coastcoast");
});
