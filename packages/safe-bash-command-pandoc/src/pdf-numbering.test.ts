import {readFileSync} from "node:fs";
import {expect, it} from "vitest";
import {Volume} from "memfs";
import {PdfDocument} from "@poe-code/pdf-ast";
import {readZipArchiveEntries} from "@poe-code/office-package/zip-sync";
import {SaxesParser} from "saxes";
import {convert, createStandalonePandocCommand, readDocument} from "./index.js";

const fixture = new Uint8Array(readFileSync(new URL("./fixtures/numbered-start-seven.pdf", import.meta.url)));

it("retains the native Word PDF's visible numbers in semantic data and CLI JSON and Word lists", async () => {
  const pdf = PdfDocument.load(fixture);
  for (const text of ["7.", "First", "8.", "Second", "9.", "Third"]) expect(pdf.extractText()).toContain(text);
  expect(pdf.toSemanticAst()).toEqual([{kind: "list", ordered: true, start: 7, items: ["First", "Second", "Third"]}]);
  const volume = Volume.fromJSON({"/input.pdf": Buffer.from(fixture)});
  const errors: string[] = [];
  const execute = (args: string[]) => createStandalonePandocCommand().execute({
    args, cwd: "/", stdin: [], signal: new AbortController().signal,
    readFile: async path => new Uint8Array(volume.readFileSync(path) as Buffer),
    writeFile: async (path, bytes) => {volume.writeFileSync(path, bytes);},
    stdout: {write: async () => {}}, stderr: {write: async bytes => {errors.push(new TextDecoder().decode(bytes));}}
  });
  expect((await execute(["-f", "pdf", "-t", "json", "/input.pdf", "-o", "/output.json"])).exitCode).toBe(0);
  const json = JSON.parse(volume.readFileSync("/output.json", "utf8") as string);
  expect(json.blocks).toEqual([{t: "OrderedList", c: [[7, {t: "Decimal"}, {t: "Period"}], ["First", "Second", "Third"].map(c => [{t: "Plain", c: [{t: "Str", c}]}])]}]);
  for (const from of ["pdf", "json"]) {
    expect((await execute(["-f", from, "-t", "docx", from === "pdf" ? "/input.pdf" : "/output.json", "-o", "/output.docx"])).exitCode).toBe(0);
    const parts = readZipArchiveEntries(new Uint8Array(volume.readFileSync("/output.docx") as Buffer));
    const numbering = new TextDecoder().decode(parts.get("word/numbering.xml"));
    expect(numbering).toContain('<w:start w:val="7"');
    const main = new TextDecoder().decode(parts.get("word/document.xml"));
    expect(main.split("<w:numPr>")).toHaveLength(4);
    for (const text of ["First", "Second", "Third"]) expect(main).toContain(text);
  }
  expect(errors).toEqual([]);
  expect(new Uint8Array(volume.readFileSync("/input.pdf") as Buffer)).toEqual(fixture);
});

it.each([{numbers: [1, 2, 3]}, {numbers: [7, 8, 10]}, {numbers: [7, 8, 1]}, {numbers: [0, 1, 1]}])("preserves consecutive runs and restarts in $numbers", async ({numbers}) => {
  const pdf = PdfDocument.create();
  const page = pdf.addPage([612, 792]);
  numbers.forEach((number, i) => page.drawText(`${number}. Item${i}`, {x: 72, y: 700 - i * 20, size: 11}));
  const document = await readDocument({bytes: pdf.save()}, {from: "pdf"}, {});
  const visible: number[] = [];
  for (const block of document.blocks) {
    expect(block.t).toBe("OrderedList");
    if (block.t === "OrderedList") block.c[1].forEach((_, i) => visible.push(block.c[0][0] + i));
  }
  expect(visible).toEqual(numbers);
  const result = await convert([{bytes: pdf.save()}], {from: "pdf", to: "docx"}, {});
  if (result.kind !== "binary") throw new Error("Expected DOCX");
  const parts = readZipArchiveEntries(result.bytes);
  const starts: number[] = [];
  let level = "";
  const parser = new SaxesParser();
  parser.on("opentag", tag => {
    if (tag.name === "w:lvl") level = String(tag.attributes["w:ilvl"]);
    if (tag.name === "w:start" && level === "0") starts.push(Number(tag.attributes["w:val"]));
  });
  parser.write(new TextDecoder().decode(parts.get("word/numbering.xml"))).close();
  expect(starts).toEqual(numbers.filter((number, i) => i === 0 || number !== numbers[i - 1]! + 1));
});

it("enforces limits and cancellation without modifying the PDF", async () => {
  const original = fixture.slice();
  await expect(convert([{bytes: fixture}], {from: "pdf", to: "docx"}, {limits: {binaryBytes: fixture.length - 1}})).rejects.toMatchObject({code: "E_LIMIT"});
  const controller = new AbortController();
  await expect(convert([{bytes: fixture}], {from: "pdf", to: "docx"}, {signal: controller.signal, yield: async () => {controller.abort();}})).rejects.toMatchObject({code: "E_CANCELLED"});
  expect(fixture).toEqual(original);
});
