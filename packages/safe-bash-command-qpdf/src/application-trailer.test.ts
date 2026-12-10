import { mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import { it } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments } from "safe-bash-contracts";
import { PdfDocument, cosDict, cosName, cosStream, dictGet, decodeStreamObject } from "@poe-code/pdf-ast";
import { createQpdfCommand, runQpdfCli, runQpdfCliSync } from "./index.js";

const payload = new TextEncoder().encode("hybrid spreadsheet payload");
const original = PdfDocument.create(); original.addPage();
const reference = original.cos.allocateObject(cosStream(payload, { dict: cosDict({ Type: cosName("EmbeddedFile") }), compress: false }));
const input = new Uint8Array(Buffer.from(Buffer.from(original.save()).toString("latin1").replace("trailer\n<<", `trailer\n<< /AdditionalStreams [/application#2Fvnd.oasis.opendocument.spreadsheet ${reference.objectNumber} 0 R]`), "latin1"));
function verify(bytes: Uint8Array, password = "") {
  const doc = PdfDocument.load(bytes, { password });
  const streams = dictGet(doc.cos.revisions[0]!.trailer, "AdditionalStreams");
  assert.equal(streams?.kind, "array");
  if (streams?.kind !== "array") throw new Error("Missing AdditionalStreams");
  const stream = doc.cos.resolve(streams.items[1]);
  assert.equal(stream?.kind, "stream");
  if (stream?.kind !== "stream") throw new Error("Missing payload");
  assert.deepEqual(decodeStreamObject(stream), payload);
}
for (const flags of [[], ["--linearize"], ["--object-streams=generate"], ["--linearize", "--object-streams=generate"], ["--qdf"], ["--flatten-annotations=all"], ["--rotate=+90"], ["--encrypt", "reader", "owner", "256", "--"], ["--linearize", "--encrypt", "reader", "owner", "256", "--"]]) {
  it(`preserves trailer-only hybrid payloads: ${flags.join(" ")}`, async () => {
    const args = ["in.pdf", ...flags, "out.pdf"], password = flags.includes("--encrypt") ? "reader" : "";
    for (const run of [runQpdfCli, runQpdfCliSync]) {
      const files = new Map([["in.pdf", input]]), result = await run(args, files);
      assert.equal(result.exitCode, 0, result.stderr); verify(files.get("out.pdf")!, password);
    }
    const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch"); await writeFuseFile(fs, "/in.pdf", input);
    const carrier = createCommandArguments(args), errors: Uint8Array[] = [];
    const result = await createQpdfCommand().execute({ command: "qpdf", args: carrier.args, argumentValues: carrier, cwd: "/", env: { TMPDIR: "/scratch" }, fs: fs,
      signal: new AbortController().signal, stdin: (async function* () {})(),
      stdout: { async write() {} }, stderr: { async write(bytes: Uint8Array) { errors.push(bytes.slice()); } } });
    assert.equal(result.exitCode, 0, Buffer.concat(errors).toString());
    const output = await readFuseFile(fs, "/out.pdf"); verify(output, password);
    verify(PdfDocument.load(output, { password }).save());
    assert.deepEqual(await readFuseDirectory(fs, "/scratch"), []);
  });
}
