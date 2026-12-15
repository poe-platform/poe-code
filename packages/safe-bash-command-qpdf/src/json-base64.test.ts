import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { runQpdfCliSync } from "./index.js";

const cases: { data: string; hex: string | null }[] = JSON.parse(readFileSync(new URL("./fixtures/json-base64-cases.json", import.meta.url), "utf8"));
cases.push({ data: "AAAA".repeat(4095) + " AA==AAAA", hex: null });
const input = Buffer.from(JSON.stringify({ objects: {
  "obj:1 0 R": { value: { "/Type": "/Catalog", "/Pages": "2 0 R", "/Payload": "4 0 R" } },
  "obj:2 0 R": { value: { "/Type": "/Pages", "/Count": 0, "/Kids": [] } },
  "obj:3 0 R": { value: { "/Title": "u:ORIGINAL" } },
  "obj:4 0 R": { stream: { dict: {}, data: "S0VFUA==" } },
  trailer: { value: { "/Root": "1 0 R", "/Info": "3 0 R" } }
} }));
const initial = new Map([["input.json", input]]);
assert.equal(runQpdfCliSync(["--json-input", "input.json", "input.pdf"], initial).exitCode, 0);

for (const update of [false, true]) {
  it(`validates base64 atomically in buffered JSON ${update ? "updates" : "imports"}`, () => {
    for (const { data, hex } of cases) {
      const json = JSON.parse(input.toString());
      json.objects["obj:3 0 R"].value["/Title"] = "u:UPDATED Ω";
      json.objects["obj:4 0 R"].stream.data = data;
      const files = new Map<string, Uint8Array>([
        ["input.pdf", initial.get("input.pdf")!],
        ["input.json", Buffer.from(JSON.stringify(json))],
        ["out.pdf", Buffer.from("KEEP")]
      ]);
      const originals = new Map(files);
      const args = update ? ["input.pdf", "--update-from-json=input.json", "out.pdf"] : ["--json-input", "input.json", "out.pdf"];
      args.push("--stream-data=preserve");
      const result = runQpdfCliSync(args, files);
      assert.equal(result.exitCode, hex === null ? 2 : 0, `${JSON.stringify(data)}: ${result.stderr}`);
      assert.equal(result.stdout, "");
      assert.deepEqual([...files.keys()], [...originals.keys()]);
      for (const [path, bytes] of originals) {
        if (hex === null || path !== "out.pdf") assert.deepEqual(Buffer.from(files.get(path)!), Buffer.from(bytes), path);
      }
      if (hex === null) assert.ok(result.stderr.includes("base64 decode: invalid input"), result.stderr);
      else {
        assert.equal(result.stderr, "");
        const document = PdfDocument.load(files.get("out.pdf")!);
        assert.equal(document.getMetadata().title, "UPDATED Ω");
        const stream = document.cos.objects.get(4)!.value;
        assert.equal(stream.kind, "stream");
        if (stream.kind !== "stream") throw new Error("expected stream");
        assert.equal(Buffer.from(stream.rawBytes).toString("hex"), hex);
      }
    }
  });
}
