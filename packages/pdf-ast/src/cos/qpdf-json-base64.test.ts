import { expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseDirectory } from "@poe-code/safe-fs/runtime-core";
import { PdfDocument } from "../document.js";
import { QpdfJsonDocument } from "./qpdf-json-document.js";

// QPDF 12.4.2 permits omitted trailing padding, URL-safe symbols and literal spaces.
// Escaped JSON control characters are not base64 input.
const cases: { data: string; hex: string | null }[] = JSON.parse(readFileSync(new URL("../../../safe-bash-command-qpdf/src/fixtures/json-base64-cases.json", import.meta.url), "utf8"));
for (const update of [false, true]) it(`validates retained JSON ${update ? "updates" : "imports"}`, async () => {
  for (const { data, hex } of cases) {
    const fs = createMemoryFuseFileSystem(), owner = new QpdfJsonDocument({ fs, directory: "/" });
    const objects = {
      "1 0 R": { value: { "/Type": "/Catalog", "/Payload": "4 0 R" } },
      "3 0 R": { value: { "/Title": "u:UPDATED Ω" } },
      "4 0 R": { stream: { dict: {}, data } },
      trailer: { value: { "/Root": "1 0 R", "/Info": "3 0 R" } }
    };
    try {
      if (update) await owner.apply([Buffer.from(JSON.stringify({ objects: {
        ...objects, "3 0 R": { value: { "/Title": "u:ORIGINAL" } },
        "4 0 R": { stream: { dict: {}, data: "S0VFUA==" } }
      } }))]);
      const applying = owner.apply([Buffer.from(JSON.stringify({ objects }))]);
      if (hex === null) await expect(applying, JSON.stringify(data)).rejects.toThrow("base64 decode: invalid input");
      else {
        await applying;
        const chunks = [];
        for await (const chunk of owner.chunks()) chunks.push(chunk);
        const document = PdfDocument.load(Buffer.concat(chunks)), stream = document.cos.objects.get(4)!.value;
        expect(document.getMetadata().title).toBe("UPDATED Ω");
        if (stream.kind !== "stream") throw new Error("expected stream");
        expect(Buffer.from(stream.rawBytes).toString("hex")).toBe(hex);
      }
    } finally { await owner.close(); }
    expect(await readFuseDirectory(fs, "/")).toEqual([]);
    await fs.destroy();
  }
});

for (const suffix of ["AA==", "AAE=", "AAEC", "!!!!", "A", "AA=", "AA==AAAA", "AAA=", " AA==", " AA==AAAA"]) {
  it(`validates base64 across scalar and input chunks: ${suffix}`, async () => {
    const fs = createMemoryFuseFileSystem(), owner = new QpdfJsonDocument({ fs, directory: "/" });
    // Cross both the 4096-character scalar window and the 8192-byte decoded buffer.
    const prefix = "AAAA".repeat(4095), valid = ["AA==", "AAE=", "AAEC", "AAA=", "AA=", " AA=="].includes(suffix);
    try {
      const applying = owner.apply((async function* () {
        yield Buffer.from('{"objects":{"1 0 R":{"value":{"/Type":"/Catalog","/Payload":"4 0 R"}},"4 0 R":{"stream":{"dict":{},"data":"');
        yield Buffer.from(prefix);
        for (const char of suffix) yield Buffer.from(char);
        yield Buffer.from('"}}}}');
      })());
      if (!valid) await expect(applying).rejects.toThrow("base64 decode: invalid input");
      else {
        await applying;
        const chunks = [];
        for await (const chunk of owner.chunks()) chunks.push(chunk);
        const stream = PdfDocument.load(Buffer.concat(chunks)).cos.objects.get(4)!.value;
        expect(stream.kind).toBe("stream");
        if (stream.kind !== "stream") throw new Error("expected stream");
        expect(Buffer.from(stream.rawBytes)).toEqual(Buffer.from(prefix + suffix, "base64"));
      }
    } finally { await owner.close(); }
    expect(await readFuseDirectory(fs, "/")).toEqual([]);
    await fs.destroy();
  });
}
