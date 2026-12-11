import { expect, it } from "vitest";
import { Volume } from "memfs";
import { textContext, textFixture, run } from "../tests/fixtures/text.js";
import { CancellationError, readArchive, ResourceLimitError } from "./archive.js";
import { executeDocumentBatch } from "./batch.js";
import { editDocumentControls, inspectDocumentControls } from "./controls.js";

const proof = (type: string) => `<w:proofErr w:type="${type}"/>`;
const marked = (kind: string) => proof(kind + "Start") + '<w:r><w:rPr><w:b/></w:rPr><w:t>Plain_text_no_newlines</w:t></w:r>' + proof(kind + "End");
const properties = '<w:id w:val="123"/><w:placeholder><w:docPart w:val="DefaultPlaceholder"/></w:placeholder><w:text/>';
const control = (content: string, extra = "") => `<w:sdt><w:sdtPr>${properties}${extra}</w:sdtPr><w:sdtContent>${content}</w:sdtContent></w:sdt>`;
const context = { ...textContext, encoding: { order: "input", compression: "store" } } as const;

for (const kind of ["spell", "gram"]) for (const block of [false, true]) {
it.each(["Ada", "", "Zażółć 🦊 <&> \"'\t\n"])(`fills ${block ? "block" : "inline"} plain text with balanced ${kind} hints: %j`, async text => {
  const unrelated = `<w:p>${marked("spell")}${run("Unrelated")}</w:p>` + control(`<w:p>${marked("gram")}</w:p>`);
  const content = block ? `<w:p><w:pPr><w:jc w:val="center"/></w:pPr>${marked(kind)}</w:p>` : marked(kind);
  const selected = control(content);
  const input = await textFixture(unrelated + (block ? selected : `<w:p>${selected}</w:p>`) + unrelated);
  const original = input.slice();
  const fs = Volume.fromJSON({ "/output": "" });
  await editDocumentControls(input, { control: 2, text, output: "-" }, {
    ...context, stdout: { async write(bytes) { fs.appendFileSync("/output", bytes); } }
  });
  const output = new Uint8Array(fs.readFileSync("/output") as Uint8Array);
  expect(input).toEqual(original);
  expect((await inspectDocumentControls(output, {}, textContext)).items.map(item => item.value)).toEqual(["Plain_text_no_newlines", text, "Plain_text_no_newlines"]);
  expect((await inspectDocumentControls(output, { control: 2 }, textContext)).items[0]).toMatchObject({ id: "123", kind: "plain-text" });
  const before = await readArchive(input, textContext), after = await readArchive(output, textContext);
  for (const member of before.members) {
    const result = after.members.find(item => item.name === member.name)!;
    if (member.name !== "word/document.xml") expect(result.bytes).toEqual(member.bytes);
    else {
      const xml = new TextDecoder().decode(result.bytes);
      expect(xml).toContain(`<w:sdtPr>${properties}</w:sdtPr>`);
      expect(xml).toContain('<w:rPr><w:b/></w:rPr>');
      if (block) expect(xml).toContain('<w:pPr><w:jc w:val="center"/></w:pPr>');
      expect(xml.split(unrelated)).toHaveLength(3);
      expect(xml.split(unrelated)[1]).not.toContain("proofErr");
    }
  }
});
}

it("drops crossing spelling and grammar hints across runs and paragraphs, retaining XML trivia", async () => {
  const input = await textFixture(control(`<w:p>${proof("spellStart")}${run("One")}${proof("gramStart")}${run("Two")}${proof("spellEnd")}</w:p><w:p>${run("Three")}<w:proofErr w:type="gramEnd"><!--cached--><?keep hint?></w:proofErr></w:p>`));
  const fs = Volume.fromJSON({ "/output": "" });
  await editDocumentControls(input, { control: 1, text: "Ada", output: "-" }, {
    ...context, stdout: { async write(bytes) { fs.appendFileSync("/output", bytes); } }
  });
  const bytes = new Uint8Array(fs.readFileSync("/output") as Uint8Array);
  expect((await inspectDocumentControls(bytes, {}, textContext)).items[0]!.value).toBe("Ada");
  const xml = new TextDecoder().decode((await readArchive(bytes, textContext)).members.find(item => item.name === "word/document.xml")!.bytes);
  expect(xml).not.toContain("proofErr");
  expect(xml).toContain("<!--cached--><?keep hint?>");
});

it.each([
  ["dangling start", proof("spellStart") + run("Old")],
  ["dangling end", run("Old") + proof("gramEnd")],
  ["mismatched kinds", proof("spellStart") + run("Old") + proof("gramEnd")],
  ["reversed pair", proof("spellEnd") + run("Old") + proof("spellStart")],
  ["repeated start", proof("spellStart") + marked("spell") + proof("spellEnd")],
  ["unknown kind", proof("unknown") + run("Old")],
  ["missing kind", "<w:proofErr/>" + run("Old")],
  ["nonempty marker", '<w:proofErr w:type="spellStart">Unexpected</w:proofErr>' + run("Old") + proof("spellEnd")],
  ["marker inside a run", `<w:r>${proof("spellStart")}<w:t>Old</w:t>${proof("spellEnd")}</w:r>`],
  ["simple field", `<w:fldSimple w:instr="AUTHOR">${marked("spell")}</w:fldSimple>`],
  ["complex field", '<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText>AUTHOR</w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r>' + marked("spell") + '<w:r><w:fldChar w:fldCharType="end"/></w:r>'],
  ["nested control", control(marked("spell"))],
  ["bookmark", '<w:bookmarkStart w:id="9" w:name="range"/>' + marked("spell") + '<w:bookmarkEnd w:id="9"/>'],
  ["permission range", '<w:permStart w:id="9"/>' + marked("spell") + '<w:permEnd w:id="9"/>'],
  ["revision", `<w:ins w:id="9" w:author="Ada">${marked("spell")}</w:ins>`]
])("rejects %s atomically after an earlier selected control is admitted", async (_name, content) => {
  const input = await textFixture(control(`<w:p>${marked("spell")}</w:p>`) + control(`<w:p>${content}</w:p>`));
  const original = input.slice(), fs = Volume.fromJSON({ "/output": "" });
  await expect(editDocumentControls(input, { all: true, text: "Ada", output: "-" }, {
    ...context, stdout: { async write(bytes) { fs.appendFileSync("/output", bytes); } }
  })).rejects.toMatchObject({ code: "unsupported-edit" });
  expect(fs.readFileSync("/output").length).toBe(0);
  expect(input).toEqual(original);
});

it.each([
  '<w:lock w:val="contentLocked"/>',
  '<w:dataBinding w:storeItemID="{11111111-2222-3333-4444-555555555555}" w:xpath="/root/value"/>'
])("preserves control protection %s", async extra => {
  const input = await textFixture(control(`<w:p>${marked("spell")}</w:p>`, extra));
  const fs = Volume.fromJSON({ "/output": "" });
  await expect(editDocumentControls(input, { control: 1, text: "Ada", output: "-" }, {
    ...context, stdout: { async write(bytes) { fs.appendFileSync("/output", bytes); } }
  })).rejects.toMatchObject({ code: "unsupported-edit" });
  expect(fs.readFileSync("/output").length).toBe(0);
});

it.each([true, false])("rejects a proofing range crossing the control boundary (start inside: %s)", async startInside => {
  const selected = control(startInside ? proof("spellStart") + run("Old") : run("Old") + proof("spellEnd"));
  const input = await textFixture(`<w:p>${startInside ? selected + proof("spellEnd") : proof("spellStart") + selected}</w:p>`);
  const original = input.slice(), fs = Volume.fromJSON({ "/output": "" });
  await expect(editDocumentControls(input, { control: 1, text: "Ada", output: "-" }, {
    ...context, stdout: { async write(bytes) { fs.appendFileSync("/output", bytes); } }
  })).rejects.toMatchObject({ code: "unsupported-edit" });
  expect(fs.readFileSync("/output").length).toBe(0);
  expect(input).toEqual(original);
});

it.each([false, true])("keeps ordered batch semantics and atomic publication (failure: %s)", async failure => {
  const input = await textFixture(control(`<w:p>${marked("spell")}</w:p>`) + control(`<w:p>${marked("gram")}</w:p>`, '<w:lock w:val="contentLocked"/>'));
  const original = input.slice(), fs = Volume.fromJSON({ "/output": "" });
  const result = executeDocumentBatch(input, { version: 1, operations: [
    { operation: "controls.set", arguments: { control: 1, text: "" } },
    { operation: "controls.set", arguments: { control: failure ? 2 : 1, text: "Ada <&> 🦊" } },
    { operation: "controls.list", arguments: { control: 1 } }
  ] }, { output: "-" }, { ...context, stdout: { async write(bytes) { fs.appendFileSync("/output", bytes); } } });
  if (failure) {
    await expect(result).rejects.toMatchObject({ code: "unsupported-edit", operationIndex: 1 });
    expect(fs.readFileSync("/output").length).toBe(0);
  } else {
    expect((await result).results[2]!.data).toMatchObject({ items: [{ value: "Ada <&> 🦊" }] });
    expect((await inspectDocumentControls(new Uint8Array(fs.readFileSync("/output") as Uint8Array), { control: 1 }, textContext)).items[0]!.value).toBe("Ada <&> 🦊");
  }
  expect(input).toEqual(original);
});

it.each(["cancellation", "work", "serializedOutput"] as const)("does not publish after %s failure", async mode => {
  const input = await textFixture(control(`<w:p>${marked("spell")}</w:p>`)), original = input.slice();
  const fs = Volume.fromJSON({ "/output": "" });
  await expect(editDocumentControls(input, { control: 1, text: "Ada", output: "-",
    ...(mode === "cancellation" ? {} : { limit: [{ name: mode, value: 1 }] })
  }, { ...context, signal: mode === "cancellation" ? AbortSignal.abort() : context.signal,
    stdout: { async write(bytes) { fs.appendFileSync("/output", bytes); } }
  })).rejects.toBeInstanceOf(mode === "cancellation" ? CancellationError : ResourceLimitError);
  expect(fs.readFileSync("/output").length).toBe(0);
  expect(input).toEqual(original);
});
