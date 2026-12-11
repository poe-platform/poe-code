import {expect, it} from "vitest";
import {SaxesParser} from "saxes";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {readZipArchiveEntries} from "@poe-code/office-package/zip-sync";
import {createPandocCommand} from "./command.js";
import {convert, readDocument, writeDocument} from "./engine.js";

const png = new Uint8Array(Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAFAAAAAoCAIAAADmAupWAAAARUlEQVR4nO3PsQ0AAAzCMP5/mp7BUEvZI6fJpNG2qy0wMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAw8FvwAYjsdDWqHWo9AAAAAElFTkSuQmCC", "base64"));
const markdown = new TextEncoder().encode("Before ![Embedded picture](picture.png) after.");
const context = {yield: async () => {}};

function verifyEpub(bytes: Uint8Array) {
  const parts = readZipArchiveEntries(bytes);
  const images: string[] = [];
  const opf = new SaxesParser({xmlns: true});
  opf.on("opentag", tag => {
    if (tag.local !== "item" || tag.attributes["media-type"]?.value !== "image/png") return;
    const path = "EPUB/" + decodeURIComponent(tag.attributes.href!.value);
    expect(path.split("/").every(part => part && part !== "." && part !== "..")).toBe(true);
    expect(path).not.toContain(":");
    expect(path).not.toContain("\\");
    expect(parts.get(path)).toEqual(png);
    images.push(path);
  });
  opf.write(new TextDecoder().decode(parts.get("EPUB/package.opf"))).close();
  expect(images).toHaveLength(1);
  let imageCount = 0, text = "";
  for (const [path, bytes] of parts) {
    if (!path.endsWith(".xhtml")) continue;
    const xhtml = new SaxesParser({xmlns: true});
    xhtml.on("opentag", tag => {
      if (tag.local !== "img") return;
      expect(tag.attributes.alt?.value).toBe("Embedded picture");
      const target = path.slice(0, path.lastIndexOf("/") + 1) + decodeURIComponent(tag.attributes.src!.value);
      expect(images).toContain(target);
      imageCount++;
    });
    xhtml.on("text", value => {text += value;});
    xhtml.write(new TextDecoder().decode(bytes)).close();
  }
  expect(imageCount).toBe(1);
  expect(text).toContain("Before");
  expect(text).toContain("after.");
}

it.each(["docx", "epub", "markdown"])("preserves PNG bytes, alt text and package references through the %s CLI", async from => {
  const fs = createMemoryFuseFileSystem();
  try {
    const generated = from === "markdown" ? undefined : await convert([{bytes: markdown}], {from: "markdown", to: from}, {
      ...context, resources: {resolve: async () => png}
    });
    if (generated && generated.kind !== "binary") throw new Error("Expected binary input");
    const source = generated?.bytes ?? markdown;
    await writeFuseFile(fs, `/input.${from}`, source);
    await writeFuseFile(fs, "/picture.png", png);
    await writeFuseFile(fs, "/output.epub", new TextEncoder().encode("KEEP"));
    let stderr = "";
    const result = await createPandocCommand().execute({
      command: "pandoc", args: ["-f", from, "-t", "epub", `/input.${from}`, "-o", "/output.epub"],
      fs, cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: (async function* () {})(), stdout: {async write() {throw new Error("Unexpected stdout");}},
      stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}
    });
    expect(result, stderr).toEqual({exitCode: 0});
    verifyEpub(await readFuseFile(fs, "/output.epub"));
    expect(await readFuseFile(fs, `/input.${from}`)).toEqual(source);
    expect(await readFuseFile(fs, "/picture.png")).toEqual(png);
    expect((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort()).toEqual([`input.${from}`, "output.epub", "picture.png"]);

    if (from !== "markdown") {
      const document = await readDocument({bytes: source}, {from}, context);
      expect(document.resources.map(resource => resource.bytes)).toEqual([png]);
      for (const output of [
        await convert([{bytes: source}], {from, to: "epub"}, context),
        await writeDocument(document, {to: "epub"}, context)
      ]) {
        if (output.kind !== "binary") throw new Error("Expected EPUB");
        verifyEpub(output.bytes);
      }
    }
  } finally {await fs.destroy();}
});

it.each([{resourceBytes: png.length - 1}, {outputBytes: 1}])("preserves source and existing output when EPUB conversion exceeds %j", async limits => {
  const input = await convert([{bytes: markdown}], {from: "markdown", to: "docx"}, {...context, resources: {resolve: async () => png}});
  if (input.kind !== "binary") throw new Error("Expected DOCX");
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.docx", input.bytes);
    const sentinel = new TextEncoder().encode("KEEP");
    await writeFuseFile(fs, "/output.epub", sentinel);
    let stderr = "";
    const result = await createPandocCommand({limits}).execute({
      command: "pandoc", args: ["-f", "docx", "-t", "epub", "/input.docx", "-o", "/output.epub"],
      fs, cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: (async function* () {})(), stdout: {async write() {throw new Error("Unexpected stdout");}},
      stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}
    });
    expect(result.exitCode).toBe(7);
    expect(stderr).toContain("E_LIMIT");
    expect(await readFuseFile(fs, "/input.docx")).toEqual(input.bytes);
    expect(await readFuseFile(fs, "/output.epub")).toEqual(sentinel);
    expect((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort()).toEqual(["input.docx", "output.epub"]);
  } finally {await fs.destroy();}
});
