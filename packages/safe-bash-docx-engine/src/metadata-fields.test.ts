import { expect, it, vi } from "vitest";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { editDocumentFields, inspectDocumentFields } from "./fields.js";
import { executeDocumentBatch } from "./batch.js";
import { readPackage } from "../tests/assertions.js";
import { run, textContext, textFixture, w } from "../tests/fixtures/text.js";

const encode = (value: string) => new TextEncoder().encode(value);
const decode = (value: Uint8Array) => new TextDecoder().decode(value);
const encoding = { order: "input", compression: "store" } as const;
const marker = (type: string) => `<w:r><w:fldChar w:fldCharType="${type}"${type === "begin" ? ' w:dirty="0" w:fldLock="1"' : ""}/></w:r>`;
const field = (kind: string, result = '<w:r><w:rPr><w:b/></w:rPr><w:t>OLD</w:t></w:r>') =>
  marker("begin") + `<w:r><w:rPr><w:i/></w:rPr><w:instrText xml:space="preserve"> ${kind}${kind === "MERGEFIELD" ? " reviewer" : ""} </w:instrText></w:r>` + marker("separate") + result + marker("end");

for (const kind of ["AUTHOR", "CREATEDATE", "MERGEFIELD"]) {
  it.each(["cache", "dirty", "reset"])(`${kind} %s edits preserve every other XML byte and package member`, async operation => {
    const body = `<w:p>${run("Before")}${field(kind)}${run("After")}</w:p>`;
    const input = await textFixture(operation === "reset" ? body.replace('w:dirty="0"', 'w:dirty="true"') : body);
    const original = input.slice();
    const parts = readPackage(input);
    const write = vi.fn();
    const select = (await inspectDocumentFields(input, {}, textContext)).items[0]!.location.token;
    const options = operation === "cache" ? { result: "NEW" } : { update: operation === "dirty" };
    await editDocumentFields(input, { operation: "fields.set", options: { select, ...options, output: "-" } }, { ...textContext, encoding, stdout: { write } });
    expect(write).toHaveBeenCalledTimes(1);
    const output = readPackage(write.mock.calls[0]![0]);
    for (const [name, bytes] of parts) {
      const expected = operation === "cache" ? decode(bytes).replace(">OLD<", ">NEW<")
        : operation === "dirty" ? decode(bytes).replace('w:dirty="0"', 'w:dirty="true"')
        : decode(bytes).replace('w:dirty="true"', 'w:dirty="false"');
      expect(output.get(name), name).toEqual(name === "word/document.xml" ? encode(expected) : bytes);
    }
    expect(input).toEqual(original);
  });
}

it("edits all metadata fields in the selected story and applies batch flag changes in order", async () => {
  const input = await textFixture(`<w:p>${field("AUTHOR")}${field("CREATEDATE")}${field("MERGEFIELD")}</w:p><w:sectPr><w:headerReference w:type="default" r:id="header"/></w:sectPr>`, {
    header: { kind: "header", xml: `<w:hdr xmlns:w="${w}"><w:p>${field("AUTHOR")}</w:p></w:hdr>` }
  });
  const write = vi.fn();
  const result = await executeDocumentBatch(input, { version: 1, operations: [
    { operation: "fields.set", arguments: { scope: "body", all: true, result: "NEW" } },
    { operation: "fields.set", arguments: { scope: "body", all: true, update: true } },
    { operation: "fields.set", arguments: { scope: "body", field: 2, update: false } },
    { operation: "fields.list", arguments: { scope: "body" } }
  ] }, { output: "-" }, { ...textContext, encoding, stdout: { write } });
  expect(result.results.map(item => item.affected)).toEqual([3, 3, 1, 0]);
  expect(result.results[3]!.data).toMatchObject({ items: [
    { kind: "AUTHOR", result: "NEW", update: true },
    { kind: "CREATEDATE", result: "NEW", update: false },
    { kind: "MERGEFIELD", result: "NEW", update: true }
  ] });
  expect(write).toHaveBeenCalledTimes(1);
  const after = readPackage(write.mock.calls[0]![0]);
  for (const [name, bytes] of readPackage(input)) {
    const expected = decode(bytes).replace(field("AUTHOR"), field("AUTHOR").replace(">OLD<", ">NEW<").replace('w:dirty="0"', 'w:dirty="true"'))
      .replace(field("CREATEDATE"), field("CREATEDATE").replace(">OLD<", ">NEW<").replace('w:dirty="0"', 'w:dirty="false"'))
      .replace(field("MERGEFIELD"), field("MERGEFIELD").replace(">OLD<", ">NEW<").replace('w:dirty="0"', 'w:dirty="true"'));
    expect(after.get(name), name).toEqual(name === "word/document.xml" ? encode(expected) : bytes);
  }
});

for (const kind of ["AUTHOR", "CREATEDATE"]) {
  it.each(["unknown", "nested", "unsafe", "protected", "shared", "cancelled", "publication"])(`${kind} preserves input and existing destination on %s failure`, async failure => {
    const content = field(failure === "unknown" ? "UNRECOGNIZED" : kind,
      failure === "nested" ? field("PAGE") : failure === "unsafe" ? '<w:r><w:sym w:font="Symbol" w:char="F041"/></w:r>' : undefined);
    const section = '<w:sectPr><w:headerReference w:type="default" r:id="header"/></w:sectPr>';
    const input = await textFixture(failure === "shared" ? `<w:p><w:pPr>${section}</w:pPr></w:p>${section}` : `<w:p>${content}</w:p>`,
      failure === "protected" ? { settings: { kind: "settings", xml: `<w:settings xmlns:w="${w}"><w:documentProtection w:enforcement="1"/></w:settings>` } }
        : failure === "shared" ? { header: { kind: "header", xml: `<w:hdr xmlns:w="${w}"><w:p>${content}</w:p></w:hdr>` } } : {});
    const filesystem = createMemoryFuseFileSystem();
    const controller = new AbortController();
    try {
      await writeFuseFile(filesystem, "/input.docx", input);
      await writeFuseFile(filesystem, "/output.docx", encode("Existing destination"));
      const publish = vi.spyOn(filesystem, "publish");
      if (failure === "publication") publish.mockRejectedValue(new Error("Publication failed"));
      if (failure === "cancelled") controller.abort();
      const options = { field: 1, result: "NEW", output: "/output.docx", force: true,
        ...(failure === "shared" ? { scope: "headers" as const, section: 1 } : {}) };
      await expect(editDocumentFields(input, { operation: "fields.set", options }, {
        ...textContext, signal: controller.signal, filesystem, encoding
      })).rejects.toMatchObject({ code: failure === "shared" ? "ambiguous-selection" : failure === "cancelled" ? "cancelled" : failure === "publication" ? "sink-failure" : "unsupported-edit" });
      expect(publish).toHaveBeenCalledTimes(failure === "publication" ? 1 : 0);
      expect(await readFuseFile(filesystem, "/input.docx")).toEqual(input);
      expect(decode(await readFuseFile(filesystem, "/output.docx"))).toBe("Existing destination");
      expect((await readFuseDirectory(filesystem, "/")).map(entry => decode(entry.name)).sort()).toEqual(["input.docx", "output.docx"]);
    } finally { await filesystem.destroy(); }
  });
}
