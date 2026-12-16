import {expect, it} from "vitest";
import {Document} from "safe-bash-docx-engine/pandoc-adapter";
import {readZipArchiveEntries} from "@poe-code/office-package/zip-sync";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createPandocCommand} from "./command.js";
import {toByteSource} from "safe-bash-contracts/io";
import {convert} from "./engine.js";

it("uses reference DOCX styles without copying the reference body", async () => {
  const template = await Document();
  template.add_paragraph("Template body must not be copied");
  template.store.change(template.part.partname.toString(), xml => {
    const size = xml.root.children.find(node => node.localName === "body")!.children.find(node => node.localName === "sectPr")!.children.find(node => node.localName === "pgSz")!;
    xml.setAttribute(size, {namespace: xml.root.namespace, localName: "w"}, "20000");
  });
  template.store.change(template.styles.part.partname.toString(), xml => {
    xml.insertChildren(xml.root, `<w:style xmlns:w="${xml.root.namespace}" w:type="paragraph" w:styleId="Brand"><w:name w:val="Brand"/><w:rPr><w:color w:val="123456"/></w:rPr></w:style>`);
  });
  const chunks: Uint8Array[] = [];
  await template.save({async write(bytes) {chunks.push(bytes.slice());}});
  const reference = Buffer.concat(chunks), fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/reference.docx", reference);
  let stderr = "";
  const result = await createPandocCommand().execute({command: "pandoc", args: ["--reference-doc", "/reference.docx", "-o", "/output.docx"], fs, cwd: "/", env: {},
    stdin: toByteSource("# New document\n\nNew body\n"), signal: new AbortController().signal,
    stdout: {async write() {}}, stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}
  });
  expect(stderr).toBe(""); expect(result.exitCode).toBe(0);
  const parts = readZipArchiveEntries(await readFuseFile(fs, "/output.docx"));
  const styles = new TextDecoder().decode(parts.get("word/styles.xml"));
  expect(styles).toContain('w:styleId="Brand"'); expect(styles).toContain('w:val="123456"');
  const body = new TextDecoder().decode(parts.get("word/document.xml"));
  expect(body).toContain("New body"); expect(body).not.toContain("Template body");
  expect(body).toContain('w:w="20000"');
  expect(await readFuseFile(fs, "/reference.docx")).toEqual(new Uint8Array(reference));
});

it("uses ODT reference styles with newly generated content", async () => {
  const reference = await convert([{bytes: new TextEncoder().encode("Old body")}], {from: "markdown", to: "odt"}, {});
  if (reference.kind !== "binary") throw new Error("Expected ODT");
  const output = await convert([{bytes: new TextEncoder().encode("New body")}], {from: "markdown", to: "odt", referenceDoc: {bytes: reference.bytes}}, {});
  if (output.kind !== "binary") throw new Error("Expected ODT");
  const parts = readZipArchiveEntries(output.bytes);
  expect(parts.get("styles.xml")).toEqual(readZipArchiveEntries(reference.bytes).get("styles.xml"));
  expect(new TextDecoder().decode(parts.get("content.xml"))).toContain("New<text:s/>body");
  expect(new TextDecoder().decode(parts.get("content.xml"))).not.toContain("Old");
});

it("keeps an existing destination and reference intact when the reference is invalid", async () => {
  const fs = createMemoryFuseFileSystem(), original = new TextEncoder().encode("original");
  await writeFuseFile(fs, "/reference.docx", original); await writeFuseFile(fs, "/output.docx", original);
  let stdout = "";
  const result = await createPandocCommand().execute({command: "pandoc", args: ["--reference-doc=/reference.docx", "-o", "/output.docx"], fs, cwd: "/", env: {},
    stdin: toByteSource("body"), signal: new AbortController().signal,
    stdout: {async write(bytes) {stdout += new TextDecoder().decode(bytes);}}, stderr: {async write() {}}
  });
  expect(result.exitCode).not.toBe(0); expect(stdout).toBe("");
  for (const path of ["/reference.docx", "/output.docx"]) expect(await readFuseFile(fs, path)).toEqual(original);
});
