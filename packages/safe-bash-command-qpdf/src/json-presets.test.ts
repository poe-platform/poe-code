import assert from "node:assert/strict";
import { it } from "node:test";
import { PdfDocument, cosDict, cosName, cosStream, dictSet, encodeJpeg } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, writeFuseFile, readFuseFile, readFuseDirectory } from "@poe-code/safe-fs/runtime-core";
import { createQpdfCommand, runQpdfCliSync, runQpdfCli } from "./index.js";

const plain = Uint8Array.of(113, 10, 81, 10);
const jpeg = encodeJpeg({ width: 2, height: 1, data: new Uint8Array(8).fill(255) }, 100, "gray");
const cases = [
  ["FlateDecode", cosStream(plain, { compress: true }).rawBytes, plain, 1],
  ["RunLengthDecode", Uint8Array.of(3, ...plain, 128), plain, 2],
  ["DCTDecode", jpeg, Uint8Array.of(255, 255), 3],
] as const;
const doc = PdfDocument.create();
for (const [filter, bytes] of cases) dictSet(doc.addPage().pageDict, "Contents", doc.cos.allocateObject(cosStream(bytes, { dict: cosDict({ Filter: cosName(filter), Case: cosName(filter) }) })));
const input = doc.save();

async function run(route: string, args: string[], files = new Map<string, Uint8Array>([["in.pdf", input]])) {
  if (route !== "retained") return (route === "sync" ? runQpdfCliSync : runQpdfCli)(args, files);
  const fs = createMemoryFuseFileSystem();
  try {
    await mkdirFusePath(fs, "/scratch");
    for (const [name, bytes] of files) await writeFuseFile(fs, "/" + name, bytes);
    const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
    const result = await createQpdfCommand().execute({ command: "qpdf", args, cwd: "/", env: { TMPDIR: "/scratch" }, fs,
      signal: new AbortController().signal, stdin: (async function* () {})(), stdout: { async write(bytes) { stdout.push(bytes.slice()); } }, stderr: { async write(bytes) { stderr.push(bytes.slice()); } } });
    assert.deepEqual(await readFuseDirectory(fs, "/scratch"), []);
    for (const entry of await readFuseDirectory(fs, "/")) {
      const name = new TextDecoder().decode(entry.name);
      if (name !== "scratch") files.set(name, await readFuseFile(fs, "/" + name));
    }
    return { ...result, stdout: Buffer.concat(stdout).toString(), stderr: Buffer.concat(stderr).toString() };
  } finally { await fs.destroy(); }
}

for (const route of ["sync", "buffered", "retained"]) {
  for (const mode of ["inline", "file"]) for (const [rank, level] of ["none", "generalized", "specialized", "all"].entries()) it(`${route}: JSON ${mode} honors ${level} for Flate, RunLength and JPEG`, async () => {
    const files = new Map([["in.pdf", input]]);
    const result = await run(route, ["--json", "--json-key=qpdf", `--decode-level=${level}`, `--json-stream-data=${mode}`, "--json-stream-prefix=stream", "in.pdf"], files);
    assert.equal(result.exitCode, 0, result.stderr); assert.equal(result.stderr, "");
    const streams = Object.values(JSON.parse(result.stdout).qpdf[1]).flatMap((object: any) => object.stream?.dict["/Case"] ? [object.stream] : []);
    assert.equal(streams.length, cases.length);
    for (const [index, [filter, encoded, decoded, minimum]] of cases.entries()) {
      const stream = streams[index];
      assert.equal(stream.dict["/Filter"], rank >= minimum ? undefined : "/" + filter);
      assert.deepEqual(mode === "inline" ? Buffer.from(stream.data, "base64") : Buffer.from(files.get(stream.datafile)!), Buffer.from(rank >= minimum ? decoded : encoded));
      assert.equal(stream.dict["/Length"], undefined);
    }
    assert.deepEqual(files.get("in.pdf"), input);
  });
  it(`${route}: JSON output preset preserves streams and roundtrips`, async () => {
    const files = new Map([["in.pdf", input]]);
    const result = await run(route, ["--json-output", "in.pdf"], files);
    assert.equal(result.exitCode, 0, result.stderr); assert.equal(result.stderr, "");
    const json = JSON.parse(result.stdout);
    assert.deepEqual(Object.keys(json), ["qpdf"]);
    const streams = Object.values(json.qpdf[1]).flatMap((object: any) => object.stream?.dict["/Case"] ? [object.stream] : []);
    for (const [index, [filter, bytes]] of cases.entries()) {
      assert.equal(streams[index].dict["/Filter"], "/" + filter);
      assert.deepEqual(Buffer.from(streams[index].data, "base64"), Buffer.from(bytes));
    }
    files.set("in.json", Buffer.from(result.stdout));
    const restored = await run(route, ["--json-input", "in.json", "out.pdf"], files);
    assert.equal(restored.exitCode, 0, restored.stderr);
    assert.equal(PdfDocument.load(files.get("out.pdf")!).getPages().length, 3);
  });
  for (const version of ["1", "2", "latest"]) it(`${route}: JSON help ${version} needs no input`, async () => {
    const result = await run(route, [`--json-help=${version}`], new Map());
    assert.equal(result.exitCode, 0, result.stderr); assert.equal(result.stderr, "");
    const schema = JSON.parse(result.stdout);
    assert.equal(typeof schema.version, "string");
    assert.ok(schema.pages); assert.ok(version === "1" ? schema.objects : schema.qpdf);
  });
  it(`${route}: JSON output defaults yield to explicit options in either order`, async () => {
    for (const flags of [["--json-output", "--decode-level=all", "--json-stream-data=none"], ["--decode-level=all", "--json-stream-data=none", "--json-output=latest"]]) {
      const result = await run(route, [...flags, "--json-key=pages", "in.pdf"]);
      assert.equal(result.exitCode, 0, result.stderr);
      const json = JSON.parse(result.stdout);
      assert.deepEqual(Object.keys(json).sort(), ["pages", "qpdf"]);
      assert.equal(json.pages.length, 3);
      for (const object of Object.values(json.qpdf[1]) as any[]) if (object.stream) assert.equal(object.stream.data, undefined);
    }
  });
  for (const flag of ["--json-help=3", "--json-output=1"]) it(`${route}: rejects ${flag}`, async () => {
    const result = await run(route, [flag], new Map());
    assert.equal(result.exitCode, 2); assert.equal(result.stdout, "");
  });
}
