import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseDirectory, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { PdfDocument } from "../document.js";
import { PdfRetainedDocument } from "../retained-document.js";
import { PdfFileSource } from "../source.js";
import { decodeStreamObject } from "./filters.js";
import { QpdfJsonDocument } from "./qpdf-json-document.js";

const fixture = JSON.parse(readFileSync(new URL("../../../safe-bash-command-qpdf/src/fixtures/json-encoded-streams.json", import.meta.url), "utf8"));
const input = Buffer.from(fixture.input, "base64");
const original = PdfDocument.load(input);
const pixels = [0, 1].map(page => original.renderPageToPng(page));

for (const encoding of fixture.encodings) for (const update of [false, true]) for (const external of [false, true]) {
  it(`${update ? "updates" : "imports"} retained ${encoding.name} ${external ? "external" : "inline"} streams`, async () => {
    const fs = createMemoryFuseFileSystem(), storage = { fs, directory: "/" };
    const json = structuredClone(fixture.document), objects = json.qpdf[1];
    const files = new Map<string, PdfFileSource>();
    let retained: PdfRetainedDocument | undefined, owner: QpdfJsonDocument | undefined;
    try {
      for (const [id, data] of Object.entries(encoding.data)) {
        const stream = objects[`obj:${id} 0 R`].stream;
        delete stream.dict["/Filter"];
        delete stream.dict["/DecodeParms"];
        if (encoding.filter) stream.dict["/Filter"] = encoding.filter;
        if (encoding.decodeParms) stream.dict["/DecodeParms"] = encoding.decodeParms;
        if (external) {
          delete stream.data;
          stream.datafile = `payload-${id}`;
          await writeFuseFile(fs, `/${stream.datafile}`, Buffer.from(data as string, "base64"));
          files.set(stream.datafile, await PdfFileSource.open(fs, `/${stream.datafile}`));
        } else stream.data = data;
      }
      if (update) {
        json.qpdf[1] = { "obj:6 0 R": objects["obj:6 0 R"] };
        await writeFuseFile(fs, "/input.pdf", input);
        const source = await PdfFileSource.open(fs, "/input.pdf");
        files.set("input.pdf", source);
        retained = await PdfRetainedDocument.open(source, storage);
        owner = await QpdfJsonDocument.fromDocument(retained, source, storage);
      } else owner = new QpdfJsonDocument(storage);
      await owner.apply([Buffer.from(JSON.stringify(json))], { dataFile: async path => files.get(path) });
      const chunks = [];
      for await (const chunk of owner.chunks()) chunks.push(chunk);
      const document = PdfDocument.load(Buffer.concat(chunks));
      expect(document.extractText()).toBe(original.extractText());
      expect(document.extractText()).toContain("PAGE ONE");
      expect(document.extractText()).toContain("PAGE TWO");
      for (const page of [0, 1]) expect(document.renderPageToPng(page)).toEqual(pixels[page]);
      const attachment = document.cos.objects.get(11)!.value;
      if (attachment.kind !== "stream") throw new Error("attachment must remain a stream");
      expect(createHash("sha256").update(decodeStreamObject(attachment)).digest("hex")).toBe(fixture.attachmentSha256);
      for (const [path, source] of files) {
        const expected = path === "input.pdf" ? input : Buffer.from(encoding.data[path.slice("payload-".length)], "base64");
        expect(Buffer.from(await source.read(0, expected.length))).toEqual(expected);
      }
    } finally {
      await owner?.close();
      await retained?.close();
      for (const source of files.values()) await source.close();
      expect((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort()).toEqual([...files.keys()].sort());
      await fs.destroy();
    }
  });
}
