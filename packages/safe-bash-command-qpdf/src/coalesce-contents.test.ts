import assert from "node:assert/strict";
import { it } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { PdfDocument, cosArray, cosDict, cosName, cosStream, dictGet, dictSet } from "@poe-code/pdf-ast";
import { createCommandArguments } from "safe-bash-contracts";
import { createQpdfCommand, runQpdfCli, runQpdfCliSync } from "./index.js";

function fixture(compress = false, encrypted = false) {
  const document = PdfDocument.create();
  const parts = ["q\r\n1 0 0 rg% boundary", "", "10 10 30 40 re f\rQ"];
  const streams = parts.map(part => document.cos.allocateObject(cosStream(new TextEncoder().encode(part), { compress })));
  const single = document.cos.allocateObject(cosStream(new TextEncoder().encode("q Q"), { compress }));
  for (const contents of [cosArray(streams), cosArray([streams[0]!, streams[2]!]), single, cosArray([]), undefined]) {
    const page = document.addPage();
    if (contents) dictSet(page.dict, "Contents", contents);
    dictSet(page.dict, "Resources", cosDict({ ProcSet: cosArray([cosName("PDF")]) }));
  }
  return { input: document.save(encrypted ? { encrypt: { userPassword: "reader", ownerPassword: "owner" } } : {}), expected: [parts.join("\n") + "\n", [parts[0], parts[2]].join("\n") + "\n", "q Q", "", ""] };
}

for (const route of ["buffered", "sync", "retained"] as const) {
  for (const mode of ["ordinary", "compressed", "preserve", "selection", "split", "encrypted", "decrypt", "qdf", "objects"] as const) {
    it(`${route}: coalesces ${mode} page contents without changing operators or resources`, async () => {
      const encrypted = mode === "encrypted" || mode === "decrypt";
      const { input, expected } = fixture(mode === "compressed" || mode === "preserve", encrypted);
      const flags = mode === "selection" ? ["--pages", ".", "2,1,1,5", "--"] : mode === "split" ? ["--split-pages"] : mode === "qdf" ? ["--qdf", "--normalize-content=n"] : mode === "objects" ? ["--object-streams=generate"] : [];
      const args = ["in.pdf", "--coalesce-contents", ...flags, ...(encrypted ? ["--password=reader"] : []), ...(mode === "decrypt" ? ["--decrypt"] : []), `--stream-data=${mode === "compressed" ? "compress" : mode === "preserve" ? "preserve" : "uncompress"}`, "out.pdf"];
      const files = new Map([["in.pdf", input]]);
      if (route === "retained") {
        const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch"); await writeFuseFile(fs, "/in.pdf", input);
        const carrier = createCommandArguments(args), errors: Uint8Array[] = [];
        const result = await createQpdfCommand().execute({ command: "qpdf", args: carrier.args, argumentValues: carrier, cwd: "/", env: { TMPDIR: "/scratch" }, fs, signal: new AbortController().signal,
          stdin: (async function* () {})(), stdout: { async write() { assert.fail("Unexpected stdout"); } }, stderr: { async write(bytes) { errors.push(bytes.slice()); } } });
        assert.equal(result.exitCode, 0, Buffer.concat(errors).toString());
        for (const name of mode === "split" ? expected.map((_, i) => `out-${i + 1}.pdf`) : ["out.pdf"]) files.set(name, await readFuseFile(fs, `/${name}`));
        assert.deepEqual(await readFuseFile(fs, "/in.pdf"), input);
        assert.deepEqual(await readFuseDirectory(fs, "/scratch"), []);
      } else {
        const result = await (route === "sync" ? runQpdfCliSync(args, files) : runQpdfCli(args, files));
        assert.equal(result.exitCode, 0, result.stderr);
      }
      const actual: string[] = [];
      for (const [name, bytes] of files) {
        if (name === "in.pdf") continue;
        const output = PdfDocument.load(bytes, mode === "encrypted" ? { password: "reader" } : {});
        assert.equal(Boolean(output.cos.encryption), mode === "encrypted");
        for (const page of output.getPages()) {
          const contents = output.cos.resolve(dictGet(page.dict, "Contents"));
          assert.notEqual(contents?.kind, "array");
          const resources = dictGet(output.cos.resolveDict(dictGet(page.dict, "Resources"))!, "ProcSet");
          assert.equal(resources?.kind, "array");
          if (resources?.kind === "array") assert.equal(resources.items[0]?.kind === "name" && resources.items[0].decoded, "PDF");
          if (contents?.kind === "stream") {
            if (mode !== "compressed" && mode !== "preserve") assert.equal(dictGet(contents.dict, "Filter"), undefined);
            actual.push(new TextDecoder().decode(output.cos.decodeStream(contents)));
          } else actual.push("");
        }
      }
      assert.deepEqual(actual, mode === "selection" ? [expected[1], expected[0], expected[0], expected[4]] : expected);
      assert.deepEqual(files.get("in.pdf"), input);
    });
  }
}

for (const mode of ["memory", "output", "cancel"] as const) it(`retained: ${mode} failure preserves input, destination, and scratch`, async () => {
  const { input } = fixture(true), seed = new TextEncoder().encode("KEEP"), controller = new AbortController();
  const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch"); await writeFuseFile(fs, "/in.pdf", input); await writeFuseFile(fs, "/out.pdf", seed);
  let writes = 0;
  const guarded = new Proxy(fs, { get(owner, key) {
    if (key === "write") return async (...args: Parameters<NonNullable<typeof fs.write>>) => {
      if (mode === "cancel" && ++writes === 1) controller.abort(new Error("coalescing cancelled"));
      return fs.write!(...args);
    };
    const value = Reflect.get(owner, key); return typeof value === "function" ? value.bind(owner) : value;
  } });
  const carrier = createCommandArguments(["in.pdf", "--coalesce-contents", "out.pdf"]), errors: Uint8Array[] = [];
  let failed = false;
  try {
    const result = await createQpdfCommand({ limits: mode === "memory" ? { maxMemoryBytes: 1024 } : mode === "output" ? { maxOutputBytes: 100 } : {} }).execute({
      command: "qpdf", args: carrier.args, argumentValues: carrier, cwd: "/", env: { TMPDIR: "/scratch" }, fs: guarded, signal: controller.signal,
      stdin: (async function* () {})(), stdout: { async write() { assert.fail("Unexpected stdout"); } }, stderr: { async write(bytes) { errors.push(bytes.slice()); } }
    });
    failed = result.exitCode !== 0;
  } catch (error) { assert.match(String(error), /memory|limit|cancel/i); failed = true; }
  assert.ok(failed, Buffer.concat(errors).toString());
  if (mode === "cancel") assert.ok(controller.signal.aborted);
  assert.deepEqual(await readFuseFile(fs, "/in.pdf"), input); assert.deepEqual(await readFuseFile(fs, "/out.pdf"), seed);
  assert.deepEqual(await readFuseDirectory(fs, "/scratch"), []);
});

for (const route of ["buffered", "sync"] as const) it(`${route}: coalescing obeys caller memory admission`, async () => {
  const { input } = fixture(true), seed = new TextEncoder().encode("KEEP"), files = new Map([["in.pdf", input], ["out.pdf", seed]]);
  const args = ["in.pdf", "--coalesce-contents", "out.pdf"], options = { limits: { maxMemoryBytes: 1024 } };
  if (route === "sync") assert.throws(() => runQpdfCliSync(args, files, options), /memory|limit/i);
  else await assert.rejects(runQpdfCli(args, files, undefined, undefined, options), /memory|limit/i);
  assert.deepEqual(files, new Map([["in.pdf", input], ["out.pdf", seed]]));
});

it("retained: spills coalesced contents larger than the working-memory allowance", async () => {
  const document = PdfDocument.create(), page = document.addPage();
  const text = "%" + "x".repeat(65534) + "\n", stream = document.cos.allocateObject(cosStream(new TextEncoder().encode(text), { compress: true }));
  dictSet(page.dict, "Contents", cosArray(Array.from({ length: 128 }, () => stream)));
  const input = document.save(), fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/scratch"); await writeFuseFile(fs, "/in.pdf", input);
  const carrier = createCommandArguments(["in.pdf", "--coalesce-contents", "--stream-data=uncompress", "out.pdf"]);
  const errors: Uint8Array[] = [];
  const result = await createQpdfCommand({ limits: { maxMemoryBytes: 4 * 1024 * 1024 } }).execute({ command: "qpdf", args: carrier.args, argumentValues: carrier, cwd: "/", env: { TMPDIR: "/scratch" }, fs, signal: new AbortController().signal,
    stdin: (async function* () {})(), stdout: { async write() { assert.fail("Unexpected stdout"); } }, stderr: { async write(bytes) { errors.push(bytes.slice()); } } });
  assert.equal(result.exitCode, 0, Buffer.concat(errors).toString());
  const output = PdfDocument.load(await readFuseFile(fs, "/out.pdf")), contents = output.cos.resolve(dictGet(output.getPages()[0]!.dict, "Contents"));
  assert.equal(contents?.kind, "stream");
  if (contents?.kind === "stream") assert.equal(new TextDecoder().decode(output.cos.decodeStream(contents)), (text + "\n").repeat(128));
  assert.deepEqual(await readFuseFile(fs, "/in.pdf"), input);
  assert.deepEqual(await readFuseDirectory(fs, "/scratch"), []);
});
