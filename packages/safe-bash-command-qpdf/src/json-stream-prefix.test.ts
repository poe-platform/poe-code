import assert from "node:assert/strict";
import { it } from "node:test";
import { PdfDocument, cosArray, cosStream, dictGet, dictSet } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import type { FuseFileSystem } from "@poe-code/safe-fs/contracts";
import { mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createQpdfCommand, runQpdfCli, runQpdfCliSync } from "./index.js";

const document = PdfDocument.create(), page = document.addPage();
document.setTitle("Sidecar roundtrip");
const payloads = [new Uint8Array(), new TextEncoder().encode("q\nQ\n")];
const emptyStream = dictGet(page.dict, "Contents");
assert.ok(emptyStream?.kind === "ref");
const streams = [emptyStream, document.cos.allocateObject(cosStream(payloads[1]!, { compress: false }))];
dictSet(page.dict, "Contents", cosArray(streams));
const input = document.save();

// Native qpdf appends -<object number>, even when the supplied prefix ends in '-'.
// An empty prefix falls back to the output filename; stdout is not a filename.
const cases = [
  { prefix: undefined, output: "snapshot.json", stem: "snapshot.json-" },
  { prefix: "chunk", output: "snapshot.json", stem: "chunk-" },
  { prefix: "chunk-", output: "snapshot.json", stem: "chunk--" },
  { prefix: "część", output: "snapshot.json", stem: "część-" },
  { prefix: "", output: "empty.json", stem: "empty.json-" },
  { prefix: "chunk", output: "-", stem: "chunk-" },
  { prefix: undefined, output: undefined, stem: undefined },
  { prefix: "", output: undefined, stem: undefined },
  { prefix: undefined, output: "-", stem: undefined },
  { prefix: "", output: "-", stem: undefined }
];

for (const route of ["retained", "async", "sync"]) for (const { prefix, output, stem } of cases) {
  it(`${route} JSON sidecars: prefix=${JSON.stringify(prefix)}, output=${JSON.stringify(output)}`, async () => {
    const args = ["--json=2", "--json-stream-data=file", ...(prefix === undefined ? [] : [`--json-stream-prefix=${prefix}`]), "in.pdf", ...(output === undefined ? [] : [output])];
    const files = new Map<string, Uint8Array>([["in.pdf", input]]);
    let result;
    if (route === "retained") {
      const fs = createMemoryFuseFileSystem();
      await mkdirFusePath(fs, "/scratch"); await writeFuseFile(fs, "/in.pdf", input);
      let handles = 0, directories = 0;
      const guarded = new Proxy(fs, { get(target, key) {
        if (key === "open") return async (...args: Parameters<FuseFileSystem["open"]>) => { const handle = await fs.open(...args); handles++; return handle; };
        if (key === "create") return async (...args: Parameters<NonNullable<FuseFileSystem["create"]>>) => { const entry = await fs.create!(...args); handles++; return entry; };
        if (key === "createAnonymous") return async (...args: Parameters<NonNullable<FuseFileSystem["createAnonymous"]>>) => { const entry = await fs.createAnonymous!(...args); handles++; return entry; };
        if (key === "release") return async (...args: Parameters<FuseFileSystem["release"]>) => { await fs.release(...args); handles--; };
        if (key === "opendir") return async (...args: Parameters<FuseFileSystem["opendir"]>) => { const handle = await fs.opendir(...args); directories++; return handle; };
        if (key === "releasedir") return async (...args: Parameters<FuseFileSystem["releasedir"]>) => { await fs.releasedir(...args); directories--; };
        const value = Reflect.get(target, key); return typeof value === "function" ? value.bind(target) : value;
      } });
      const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
      try {
        const status = await createQpdfCommand().execute({ command: "qpdf", args, cwd: "/", env: { TMPDIR: "/scratch" }, fs: guarded,
          signal: new AbortController().signal, stdin: (async function* () {})(),
          stdout: { async write(bytes) { stdout.push(bytes.slice()); } }, stderr: { async write(bytes) { stderr.push(bytes.slice()); } } });
        result = { ...status, stdout: Buffer.concat(stdout).toString(), stderr: Buffer.concat(stderr).toString() };
        assert.equal(handles, 0); assert.equal(directories, 0);
        assert.deepEqual(await readFuseDirectory(fs, "/scratch"), []);
        for (const entry of await readFuseDirectory(fs, "/")) {
          const name = new TextDecoder().decode(entry.name);
          if (name !== "scratch") files.set(name, await readFuseFile(fs, `/${name}`));
        }
      } finally { await fs.destroy(); }
    } else result = route === "async" ? await runQpdfCli(args, files) : runQpdfCliSync(args, files);

    assert.deepEqual(files.get("in.pdf"), input);
    if (stem === undefined) {
      assert.equal(result.exitCode, 2);
      assert.equal(result.stderr, "qpdf: --json-stream-data=file requires --json-stream-prefix or an output file\n");
      assert.equal(result.stdout, ""); assert.deepEqual([...files.keys()], ["in.pdf"]);
      return;
    }
    assert.equal(result.exitCode, 0, result.stderr); assert.equal(result.stderr, "");
    const jsonText = output === "-" ? result.stdout : new TextDecoder().decode(files.get(output!)!);
    if (output !== "-") assert.equal(result.stdout, "");
    const json = JSON.parse(jsonText);
    const names = streams.map(stream => `${stem}${stream.objectNumber}`);
    assert.deepEqual([...files.keys()].sort(), ["in.pdf", ...(output === "-" ? [] : [output!]), ...names].sort());
    for (const [index, stream] of streams.entries()) {
      assert.equal(json.qpdf[1][`obj:${stream.objectNumber} 0 R`].stream.datafile, names[index]);
      assert.deepEqual(files.get(names[index]!), payloads[index]);
    }
    files.set("rebuild.json", new TextEncoder().encode(jsonText));
    const rebuilt = runQpdfCliSync(["--json-input", "rebuild.json", "rebuilt.pdf"], files);
    assert.equal(rebuilt.exitCode, 0, rebuilt.stderr);
    const roundtrip = PdfDocument.load(files.get("rebuilt.pdf")!);
    assert.equal(roundtrip.pageCount, 1); assert.equal(roundtrip.getMetadata().title, "Sidecar roundtrip");
    const contents = [...roundtrip.cos.objects.values()].flatMap(object => object.value.kind === "stream" ? [roundtrip.cos.decodeStream(object.value)] : []);
    assert.deepEqual(contents.sort((a, b) => a.length - b.length), payloads);
  });
}
