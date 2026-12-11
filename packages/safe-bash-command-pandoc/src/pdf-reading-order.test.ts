import {readFileSync} from "node:fs";
import {expect, it} from "vitest";
import {PdfDocument, decodePng} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {readZipArchiveEntries} from "@poe-code/office-package/zip-sync";
import {toByteSource} from "safe-bash-contracts/io";
import {SaxesParser} from "saxes";
import {createPandocCommand} from "./command.js";
import {readDocument} from "./engine.js";
import type {Block} from "./ast-types.js";

const input = new Uint8Array(readFileSync(new URL("./fixtures/pdf-reading-order/input.pdf", import.meta.url)));
function blockOrder(blocks: readonly Block[]): string[] {
  return blocks.map(block => block.t === "Para"
    ? block.c.map(inline => inline.t === "Image" ? "image" : inline.t === "Str" ? inline.c : inline.t === "Space" ? " " : "").join("")
    : block.t);
}

it("keeps a PDF picture between its surrounding text and retains its exact pixels and resource ID", async () => {
  const original = input.slice();
  const document = await readDocument({bytes: input}, {from: "pdf"}, {});
  expect(blockOrder(document.blocks)).toEqual(["Before picture", "image", "After picture"]);
  expect(document.resources).toHaveLength(1);
  const inline = document.blocks[1];
  if (inline?.t !== "Para" || inline.c[0]?.t !== "Image") throw Error("Expected image");
  const resourceId = inline.c[0].c[2][0];
  const resource = document.resources.find(resource => resource.id === resourceId);
  expect(resource).toBeDefined();
  const image = decodePng(resource!.bytes!);
  const source = PdfDocument.load(input).getPage(0).getDisplayList().images[0]!;
  expect([image.width, image.height]).toEqual([80, 40]);
  expect(image.data).toEqual(source.decodedRgba);
  expect(input).toEqual(original);
});

it.each(["json", "docx"])("preserves PDF text/image order through the actual %s command", async format => {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.pdf", input);
    const errors: string[] = [];
    const execution = {command: "pandoc", args: ["-f", "pdf", "-t", format, "/input.pdf", "-o", `/output.${format}`],
      cwd: "/", env: {}, fs, signal: new AbortController().signal, stdin: toByteSource(""),
      stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {errors.push(new TextDecoder().decode(bytes));}}};
    expect(await createPandocCommand().execute(execution)).toEqual({exitCode: 0});
    expect(errors).toEqual([]);
    const output = await readFuseFile(fs, `/output.${format}`);
    if (format === "json") {
      expect(blockOrder(JSON.parse(new TextDecoder().decode(output)).blocks)).toEqual(["Before picture", "image", "After picture"]);
    } else {
      const parts = readZipArchiveEntries(output);
      const order: string[] = [];
      const references: string[] = [];
      let text = false;
      const parser = new SaxesParser();
      parser.on("opentag", tag => {
        text = tag.name === "w:t";
        if (tag.name === "a:blip") order.push("[image]");
        if (tag.name === "a:blip") references.push(String(tag.attributes["r:embed"]));
      });
      parser.on("text", value => {if (text) order.push(value);});
      parser.on("closetag", () => {text = false;});
      parser.write(new TextDecoder().decode(parts.get("word/document.xml"))).close();
      // The PDF title, "image", is rendered before the document body.
      expect(order).toEqual(["image", "Before picture", "[image]", "After picture"]);
      const targets = new Map<string, string>();
      const relationships = new SaxesParser();
      relationships.on("opentag", tag => {
        if (tag.name === "Relationship") targets.set(String(tag.attributes.Id), String(tag.attributes.Target));
      });
      relationships.write(new TextDecoder().decode(parts.get("word/_rels/document.xml.rels"))).close();
      expect(references).toHaveLength(1);
      const png = parts.get(`word/${targets.get(references[0]!)}`)!;
      const image = decodePng(png);
      expect([image.width, image.height]).toEqual([80, 40]);
      expect(image.data).toEqual(PdfDocument.load(input).getPage(0).getDisplayList().images[0]!.decodedRgba);
      expect([...parts.keys()].filter(name => name.startsWith("word/media/"))).toHaveLength(1);
    }
    expect(await readFuseFile(fs, "/input.pdf")).toEqual(input);
    expect((await createPandocCommand({limits: {binaryBytes: 0}}).execute(execution)).exitCode).not.toBe(0);
    expect(await readFuseFile(fs, `/output.${format}`)).toEqual(output);
    const controller = new AbortController(); controller.abort();
    await expect(createPandocCommand().execute({...execution, signal: controller.signal})).rejects.toMatchObject({name: "AbortError"});
    expect(await readFuseFile(fs, `/output.${format}`)).toEqual(output);
  } finally {await fs.destroy();}
});

it("resolves image resources before text and across page boundaries", async () => {
  const pdf = PdfDocument.create();
  const first = pdf.addPage([300, 400]);
  const red = {width: 1, height: 1, data: new Uint8Array([255, 0, 0, 255])};
  const blue = {width: 1, height: 1, data: new Uint8Array([0, 0, 255, 255])};
  first.drawText("First page", {x: 30, y: 200, size: 12});
  first.drawImage(blue, {x: 30, y: 100, width: 40, height: 40});
  first.drawImage(red, {x: 30, y: 300, width: 40, height: 40});
  const second = pdf.addPage([300, 400]);
  second.drawImage(blue, {x: 30, y: 100, width: 40, height: 40});
  second.drawText("Second page", {x: 30, y: 300, size: 12});
  const document = await readDocument({bytes: pdf.save()}, {from: "pdf"}, {});
  expect(blockOrder(document.blocks)).toEqual(["image", "First page", "image", "Second page", "image"]);
  const resources = new Map(document.resources.map(resource => [resource.id, resource.bytes!]));
  const images = document.blocks.flatMap(block => block.t === "Para"
    ? block.c.flatMap(inline => inline.t === "Image" ? [inline.c[2][0]] : []) : []);
  expect(images.map(id => decodePng(resources.get(id)!).data)).toEqual([red.data, blue.data, blue.data]);
});
