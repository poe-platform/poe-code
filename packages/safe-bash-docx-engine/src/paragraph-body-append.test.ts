import { readFileSync } from "node:fs";
import { writeFuseFile } from "@poe-code/safe-fs/core";
import { expect, it } from "vitest";
import { readArchive } from "./archive.js";
import { DocumentBudget } from "./budget.js";
import { editDocumentParagraphs } from "./paragraph-edit.js";
import { editDocumentShapes } from "./shape-edit.js";
import { validateDocumentArchive } from "./validation.js";
import { DocumentXmlEditor } from "./xml-write.js";
import { readPackage } from "../tests/assertions.js";
import { saveFixture } from "../tests/fixtures/save-output.js";
import { groupedNativeBox } from "../tests/fixtures/shapes.js";
import { textContext, textFixture, w } from "../tests/fixtures/text.js";

const input = new Uint8Array(readFileSync(new URL("../tests/fixtures/libreoffice-textbox-table/input.docx", import.meta.url)));
const context = { ...textContext, limits: { ...textContext.limits, maxExtraBytes: 1024 }, encoding: { order: "input", compression: "store" } } as const;

it.each([undefined, 3])("appends one body paragraph with anchor %s while preserving every original XML byte and other part", async paragraph => {
  const original = input.slice(), output = await saveFixture();
  const before = await readArchive(input, context);
  expect(validateDocumentArchive(before).valid).toBe(true);
  const source = before.members.find(member => member.name === "word/document.xml")!.bytes;
  const editor = new DocumentXmlEditor(source);
  const body = editor.root.children.find(node => node.namespace === w && node.localName === "body")!;
  await writeFuseFile(output.backing, "/work/input", input);
  const result = await editDocumentParagraphs(input, {
    operation: "paragraphs.add", input: { path: "/work/input", stat: await output.stat("/work/input") },
    options: { text: "Review complete", output: "/work/output", force: true, ...(paragraph === undefined ? {} : { paragraph }) }
  }, { ...context, filesystem: output.fs });
  expect(result.changes).toHaveLength(1);
  expect(result.changes[0]!.after.kind).toBe("paragraph");
  const after = readPackage(await output.bytes());
  expect([...after.keys()]).toEqual(before.members.map(member => member.name));
  for (const member of before.members) if (member.name !== "word/document.xml") expect(after.get(member.name)).toEqual(member.bytes);
  const changed = new DocumentXmlEditor(after.get("word/document.xml")!);
  const changedBody = changed.root.children.find(node => node.namespace === w && node.localName === "body")!;
  expect(changedBody.children).toHaveLength(body.children.length + 1);
  expect(changedBody.children.at(-1)!.localName).toBe("sectPr");
  const added = changedBody.children.at(-2)!;
  expect(added.localName).toBe("p");
  expect(added.children.map(node => node.localName)).toEqual(["r"]);
  expect(added.children[0]!.children.map(node => node.localName)).toEqual(["t"]);
  expect(added.children[0]!.children[0]!.content).toMatchObject([{ kind: "text", text: "Review complete" }]);
  expect(new TextDecoder().decode(after.get("word/document.xml")).replace(changed.sourceXml(added), "")).toBe(new TextDecoder().decode(source));
  expect(input).toEqual(original);
  expect(await output.bytes("/work/input")).toEqual(original);
  expect(output.fs.publish).toHaveBeenCalledTimes(1);
});

it("continues to refuse mutation inside the unsupported text box before publication", async () => {
  const original = input.slice(), output = await saveFixture();
  await expect(editDocumentShapes(input, {
    operation: "shapes.set", options: { shape: 1, text: "Changed", output: "-" }
  }, { ...context, stdout: output.sink })).rejects.toMatchObject({ code: "unsupported-edit" });
  expect(output.sink.stage).not.toHaveBeenCalled();
  expect(new TextDecoder().decode(await output.bytes())).toBe("previous");
  expect(input).toEqual(original);
});

it.each(["body", "text-boxes"] as const)("limits grouped-shape append permission to the body boundary: %s", async scope => {
  const source = await textFixture(groupedNativeBox());
  const original = source.slice(), output = await saveFixture();
  const edit = editDocumentParagraphs(source, {
    operation: "paragraphs.add", options: { scope, text: "Review complete", output: "-", ...(scope === "text-boxes" ? { paragraph: 1 } : {}) }
  }, { ...context, stdout: output.sink });
  if (scope === "text-boxes") {
    await expect(edit).rejects.toMatchObject({ code: "unsupported-edit" });
    expect(output.sink.stage).not.toHaveBeenCalled();
    expect(new TextDecoder().decode(await output.bytes())).toBe("previous");
  } else {
    await expect(edit).resolves.toMatchObject({ changed: true });
    const before = new TextDecoder().decode(readPackage(source).get("word/document.xml"));
    const changed = new DocumentXmlEditor(readPackage(await output.bytes()).get("word/document.xml")!);
    const added = changed.root.children[0]!.children.at(-1)!;
    expect(added.localName).toBe("p");
    expect(new TextDecoder().decode(changed.serialize()).replace(changed.sourceXml(added), "")).toBe(before);
  }
  expect(source).toEqual(original);
});

it.each(["budget", "cancel"])("preserves source and destination when %s stops body append", async failure => {
  const original = input.slice(), output = await saveFixture();
  await expect(editDocumentParagraphs(input, {
    operation: "paragraphs.add", options: { text: "Review complete", output: "-" }
  }, {
    ...context, stdout: output.sink,
    ...(failure === "budget" ? { budget: new DocumentBudget({ insertedNodes: 1 }) } : { signal: AbortSignal.abort() })
  })).rejects.toMatchObject({ code: failure === "budget" ? "limit-exceeded" : "cancelled" });
  expect(output.sink.stage).not.toHaveBeenCalled();
  expect(new TextDecoder().decode(await output.bytes())).toBe("previous");
  expect(input).toEqual(original);
});

it("aborts staged body append when cancellation arrives during output", async () => {
  const original = input.slice(), output = await saveFixture(), controller = new AbortController();
  const write = output.staged.write.getMockImplementation()!;
  output.staged.write.mockImplementationOnce(async bytes => { await write(bytes); controller.abort(); });
  await expect(editDocumentParagraphs(input, {
    operation: "paragraphs.add", options: { text: "Review complete", output: "-" }
  }, { ...context, signal: controller.signal, stdout: output.sink })).rejects.toMatchObject({ code: "cancelled" });
  expect(output.staged.write).toHaveBeenCalled();
  expect(output.staged.commit).not.toHaveBeenCalled();
  expect(output.staged.abort).toHaveBeenCalledOnce();
  expect(new TextDecoder().decode(await output.bytes())).toBe("previous");
  expect(input).toEqual(original);
});
