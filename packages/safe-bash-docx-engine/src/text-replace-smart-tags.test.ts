import { expect, it } from "vitest";
import { writeFuseFile } from "@poe-code/safe-fs/core";
import { DocumentXmlEditor, extractDocumentText, readDocumentArchive, replaceDocumentText } from "./index.js";
import { saveFixture } from "../tests/fixtures/save-output.js";
import { run, textContext, textFixture, w } from "../tests/fixtures/text.js";

const encoding = { order: "input", compression: "store" } as const;
const annotation = (content: string) => `<q:smartTag xmlns:q="${w}" q:uri="urn:people" q:element="person"><q:smartTagPr><q:attr q:name="source" q:val="Ada &amp; family"/></q:smartTagPr><!--keep annotation-->${content}</q:smartTag>`;
const ordinary = '<w:r w:rsidR="00ABCDEF"><w:rPr><w:b/></w:rPr><w:t xml:space="preserve">Ada Lovelace</w:t></w:r>';

it.each([false, true])("replaces contained smart-tag text and preserves all other package content; nested=%s", async nested => {
  const tagged = annotation(nested ? annotation(ordinary) : ordinary);
  const input = await textFixture(`<w:p>${run("Before ")}${tagged}${run(" after")}</w:p>`);
  const original = input.slice();
  expect((await extractDocumentText(input, textContext)).text).toBe("Before Ada Lovelace after");
  const env = await saveFixture();
  await writeFuseFile(env.backing, "/work/input", input);
  const data = await replaceDocumentText(input, {
    find: "Ada", with: "Lin", all: true, output: "/work/output", force: true,
    input: { path: "/work/input", stat: await env.stat("/work/input") }
  }, { ...textContext, encoding, filesystem: env.fs });
  const output = await env.bytes();
  expect(data.changes).toHaveLength(1);
  expect((await extractDocumentText(output, textContext)).text).toBe("Before Lin Lovelace after");
  const before = await readDocumentArchive(original, textContext);
  const after = await readDocumentArchive(output, textContext);
  expect(after.members.map(member => member.name)).toEqual(before.members.map(member => member.name));
  for (const member of before.members) {
    const actual = after.members.find(candidate => candidate.name === member.name)!.bytes;
    if (member.name !== "word/document.xml") {
      expect(actual, member.name).toEqual(member.bytes);
      continue;
    }
    const source = new DocumentXmlEditor(member.bytes), result = new DocumentXmlEditor(actual);
    const leaves = [source, result].map(editor => {
      const outer = editor.root.children[0]!.children[0]!.children[1]!;
      return (nested ? outer.children[1]! : outer).children[1]!.children[1]!;
    });
    const [oldLeaf, newLeaf] = leaves;
    expect(newLeaf!.name).toBe(oldLeaf!.name);
    expect(newLeaf!.namespace).toBe(oldLeaf!.namespace);
    expect(newLeaf!.namespaces).toEqual(oldLeaf!.namespaces);
    expect(newLeaf!.text).toBe("Lin Lovelace");
    expect(leaves.map(leaf => leaf!.attributes.filter(attr => attr.namespace !== "http://www.w3.org/2000/xmlns/")
      .map(attr => [attr.name, attr.namespace, attr.value]))[1]).toEqual(leaves[0]!.attributes.map(attr => [attr.name, attr.namespace, attr.value]));
    // Replacement leaves carry their namespace context; every byte outside that leaf stays intact.
    expect(new TextDecoder().decode(actual)).toBe(new TextDecoder().decode(member.bytes)
      .replace(source.sourceXml(oldLeaf!), result.sourceXml(newLeaf!)));
  }
  expect(input).toEqual(original);
  expect(await env.bytes("/work/input")).toEqual(original);
  expect(new TextDecoder().decode(await env.bytes("/work/keep"))).toBe("unrelated");
  expect(env.fs.publish).toHaveBeenCalledTimes(1);
});

it("matches ordinary formatting runs within one smart tag", async () => {
  const input = await textFixture(`<w:p>${annotation(run("Ad") + run("a Lovelace"))}</w:p>`);
  const env = await saveFixture();
  await replaceDocumentText(input, { find: "Ada", with: "Lin", all: true, output: "/work/result" }, {
    ...textContext, encoding, filesystem: env.fs
  });
  expect((await extractDocumentText(await env.bytes("/work/result"), textContext)).text).toBe("Lin Lovelace");
});

it.each([
  run("Ad") + annotation(run("a")),
  annotation(run("Ad")) + run("a"),
  annotation(run("Ad")) + annotation(run("a")),
  annotation(run("Ad") + annotation(run("a"))),
  annotation(annotation(run("Ad")) + run("a")),
  annotation(run("Ad") + '<w:hyperlink w:anchor="local">' + run("a") + '</w:hyperlink>'),
  annotation(run("Ad") + '<w:sdt><w:sdtContent>' + run("a") + '</w:sdtContent></w:sdt>'),
  annotation(run("Ad") + '<w:ins w:id="1" w:author="Editor">' + run("a") + '</w:ins>'),
  annotation(run("Ad") + '<w:fldSimple w:instr="PAGE">' + run("a") + '</w:fldSimple>'),
  annotation('<w:r><w:t>Ad</w:t><w:drawing/><w:t>a</w:t></w:r>')
])("refuses matches across smart-tag or contained structural boundaries: %s", async content => {
  const input = await textFixture(`<w:p>${content}</w:p>`);
  const env = await saveFixture();
  await expect(replaceDocumentText(input, { find: "Ada", with: "Lin", all: true, output: "/work/output", force: true }, {
    ...textContext, encoding, filesystem: env.fs
  })).rejects.toMatchObject({ code: "missing-selection" });
  expect(env.fs.publish).not.toHaveBeenCalled();
  expect(new TextDecoder().decode(await env.bytes())).toBe("previous");
});

it.each(["matches", "serializedOutput", "cancelled"] as const)("preserves source and destination on smart-tag replacement failure: %s", async failure => {
  const input = await textFixture(`<w:p>${annotation(annotation(ordinary))}</w:p>`);
  const original = input.slice();
  const env = await saveFixture();
  await writeFuseFile(env.backing, "/work/input", input);
  const controller = new AbortController();
  if (failure === "cancelled") controller.abort();
  await expect(replaceDocumentText(input, {
    find: "Ada", with: "Lin", all: true, output: "/work/output", force: true,
    input: { path: "/work/input", stat: await env.stat("/work/input") },
    ...(failure === "cancelled" ? {} : { limit: [{ name: failure, value: failure === "matches" ? 0 : 1 }] })
  }, { ...textContext, encoding, filesystem: env.fs, signal: controller.signal })).rejects.toMatchObject({
    code: failure === "cancelled" ? "cancelled" : "limit-exceeded"
  });
  expect(env.fs.publish).not.toHaveBeenCalled();
  expect(new TextDecoder().decode(await env.bytes())).toBe("previous");
  expect(await env.bytes("/work/input")).toEqual(original);
  expect(input).toEqual(original);
});
