import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { runQpdfCli, runQpdfCliSync } from "./index.js";

const fixture = JSON.parse(readFileSync(new URL("./fixtures/json-encoded-streams.json", import.meta.url), "utf8"));
const input = Buffer.from(fixture.input, "base64");
const original = PdfDocument.load(input);
const pixels = [0, 1].map(page => original.renderPageToPng(page));

for (const encoding of fixture.encodings) {
  for (const update of [false, true]) for (const external of [false, true]) {
    it(`${update ? "updates" : "imports"} ${encoding.name} ${external ? "external" : "inline"} streams`, async () => {
      const json = structuredClone(fixture.document);
      const objects = json.qpdf[1];
      const files = new Map<string, Uint8Array>([["input.pdf", input], ["out.pdf", Buffer.from("KEEP")]]);
      for (const [id, data] of Object.entries(encoding.data)) {
        const stream = objects[`obj:${id} 0 R`].stream;
        delete stream.dict["/Filter"];
        delete stream.dict["/DecodeParms"];
        if (encoding.filter) stream.dict["/Filter"] = encoding.filter;
        if (encoding.decodeParms) stream.dict["/DecodeParms"] = encoding.decodeParms;
        if (external) {
          delete stream.data;
          stream.datafile = `payload-${id}`;
          files.set(stream.datafile, Buffer.from(data as string, "base64"));
        } else stream.data = data;
      }
      // Update only page one: page two and the compressed attachment must survive.
      if (update) json.qpdf[1] = { "obj:6 0 R": objects["obj:6 0 R"] };
      files.set("input.json", Buffer.from(JSON.stringify(json)));
      const originals = new Map(files);
      const args = update ? ["input.pdf", "--update-from-json=input.json", "out.pdf"] : ["--json-input", "input.json", "out.pdf"];
      const result = runQpdfCliSync(args, files);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stderr, "");
      for (const [path, bytes] of originals) if (path !== "out.pdf") assert.deepEqual(Buffer.from(files.get(path)!), Buffer.from(bytes));
      const document = PdfDocument.load(files.get("out.pdf")!);
      assert.equal(document.extractText(), original.extractText());
      assert.ok(document.extractText().includes("PAGE ONE"));
      assert.ok(document.extractText().includes("PAGE TWO"));
      for (const page of [0, 1]) assert.deepEqual(document.renderPageToPng(page), pixels[page]);
      const attachment = runQpdfCliSync(["out.pdf", "--show-attachment=sample.bin"], files);
      assert.equal(attachment.exitCode, 0, attachment.stderr);
      assert.equal(createHash("sha256").update(Buffer.from(attachment.stdout, "binary")).digest("hex"), fixture.attachmentSha256);
    });
  }
}

it("async API preserves encoded inline streams", async () => {
  const files = new Map<string, Uint8Array>([["input.json", Buffer.from(JSON.stringify(fixture.document))]]);
  const result = await runQpdfCli(["--json-input", "input.json", "out.pdf"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(PdfDocument.load(files.get("out.pdf")!).extractText(), original.extractText());
});
