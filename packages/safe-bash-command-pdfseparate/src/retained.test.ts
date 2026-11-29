import assert from "node:assert/strict";
import { it } from "node:test";
import { createMemoryFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments } from "safe-bash-contracts";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createPdfseparateCommand, runPdfseparateCli } from "./index.js";
function pdf() { const doc = PdfDocument.create(); doc.setTitle("Separate pages"); for (let i = 0; i < 3; i++) doc.addPage([100, 200]).drawText(`Page ${i}`, { x: 10, y: 20 }); return doc.save(); }
async function fixture(input: Uint8Array, args: string[]) {
  const fs = createMemoryFileSystem(); await fs.mkdir("/scratch"); await fs.writeFile("/in.pdf", input);
  let reads = 0, writes = 0, published = 0; const stderr: Uint8Array[] = [];
  const guarded = new Proxy(Object.create(fs) as typeof fs, { get(_target, key) {
    if (key === "capabilities") return { ...fs.capabilities, synchronousStagingResolution: false, guardedStagingPublication: false };
    if (key === "prepareStagingResolution") return async () => { throw Error("synchronous staging resolution unavailable"); };
    if (key === "readFile") return async () => { reads++; throw new Error("whole reads forbidden"); };
    if (key === "writeFile") return async () => { writes++; throw new Error("whole writes forbidden"); };
    if (key === "publishStagedFile") return async (...args: Parameters<NonNullable<typeof fs.publishStagedFile>>) => { published++; return fs.publishStagedFile!(...args); };
    const value = Reflect.get(fs, key); return typeof value === "function" ? value.bind(fs) : value;
  } });
  const carrier = createCommandArguments(args), controller = new AbortController();
  const context = { command: "pdfseparate", args: carrier.args, argumentValues: carrier, cwd: "/", env: { TMPDIR: "/scratch" }, fs: guarded, signal: controller.signal,
    stdin: (async function* (): AsyncGenerator<Uint8Array, void, unknown> {})(), stdout: { async write() {} },
    stderr: { async write(bytes: Uint8Array) { stderr.push(bytes.slice()); } } };
  return { fs, context, controller, stderr, counts: () => ({ reads, writes, published }), async clean() { assert.deepEqual(await fs.readdir("/scratch"), []); } };
}
for (const args of [["in.pdf", "page-%d.pdf"], ["-f", "2", "-l", "3", "in.pdf", "%%page-%03d.pdf"], ["-f", "2", "-l", "2", "in.pdf", "in.pdf"]]) {
  it(`streams extraction with exact bytes and retained publication: ${args.join(" ")}`, async () => {
    const input = pdf(), files = new Map([["in.pdf", input]]), expected = await runPdfseparateCli(args, files), f = await fixture(input, args);
    assert.equal((await createPdfseparateCommand().execute(f.context)).exitCode, expected.exitCode);
    for (const [name, bytes] of files) assert.deepEqual(await f.fs.readFile("/" + name), bytes);
    assert.equal(new TextDecoder().decode(Buffer.concat(f.stderr)), expected.stderr);
    assert.equal(f.counts().reads, 0); assert.equal(f.counts().writes, 0); assert.ok(f.counts().published > 0); await f.clean();
  });
}

for (const args of [["--help"], ["--version"], [], ["-f", "bad", "in.pdf", "out"], ["-f", "5", "-l", "3", "in.pdf", "out-%d.pdf"], ["-f", "20", "-l", "30", "in.pdf", "out-%d.pdf"], ["-f", "4", "in.pdf", "out-%d.pdf"], ["in.pdf", "out.pdf"], ["missing.pdf", "out-%d.pdf"]]) {
  it(`preserves diagnostics and publishes nothing: ${args.join(" ")}`, async () => {
    const input = pdf(), expected = await runPdfseparateCli(args, new Map([["in.pdf", input]])), f = await fixture(input, args);
    assert.equal((await createPdfseparateCommand().execute(f.context)).exitCode, expected.exitCode);
    assert.equal(new TextDecoder().decode(Buffer.concat(f.stderr)), expected.stderr);
    assert.deepEqual(f.counts(), { reads: 0, writes: 0, published: 0 }); await f.clean();
  });
}
for (const limits of [{ maxInputBytes: 1 }, { maxOutputBytes: 1 }, { maxPages: 1 }, { maxObjects: 1 }]) {
  it(`rejects budgets before publication: ${JSON.stringify(limits)}`, async () => {
    const f = await fixture(pdf(), ["in.pdf", "out-%d.pdf"]);
    await assert.rejects(async () => createPdfseparateCommand({ limits }).execute(f.context), /limit/i);
    assert.deepEqual(f.counts(), { reads: 0, writes: 0, published: 0 }); await f.clean();
  });
}
it("accepts an exact input budget without charging scratch reads", async () => {
  const input = pdf(), f = await fixture(input, ["in.pdf", "out-%d.pdf"]);
  assert.equal((await createPdfseparateCommand({ limits: { maxInputBytes: input.length } }).execute(f.context)).exitCode, 0); await f.clean();
});
it("retains password and damaged-input diagnostics", async () => {
  const doc = PdfDocument.create(); doc.addPage();
  for (const input of [new TextEncoder().encode("broken"), doc.save({ encrypt: { userPassword: "reader", ownerPassword: "owner" } })]) {
    const args = ["in.pdf", "out-%d.pdf"], expected = await runPdfseparateCli(args, new Map([["in.pdf", input]])), f = await fixture(input, args);
    assert.equal((await createPdfseparateCommand().execute(f.context)).exitCode, expected.exitCode);
    assert.equal(new TextDecoder().decode(Buffer.concat(f.stderr)), expected.stderr); await f.clean();
  }
});
it("cleans scratch after cancellation during retained extraction", async () => {
  const f = await fixture(pdf(), ["in.pdf", "out-%d.pdf"]), reason = new Error("cancel copy");
  const base = f.context.fs;
  const fs = new Proxy(base, { get(target, key) {
    if (key === "createStagedFile") return async (...args: Parameters<NonNullable<typeof base.createStagedFile>>) => {
      const staged = await base.createStagedFile!(...args);
      if (args[1] === "bytes") f.controller.abort(reason);
      return staged;
    };
    const value = Reflect.get(target, key); return typeof value === "function" ? value.bind(target) : value;
  } });
  const timer = setTimeout(() => f.controller.abort(reason), 0);
  try { await assert.rejects(async () => createPdfseparateCommand().execute({ ...f.context, fs }), error => error === reason); }
  finally { clearTimeout(timer); }
  assert.equal(f.counts().published, 0); await f.clean();
});
it("leaves an existing output intact when its staged writer fails", async () => {
  const f = await fixture(pdf(), ["-f", "1", "-l", "1", "in.pdf", "out.pdf"]); await f.fs.writeFile("/out.pdf", new TextEncoder().encode("original"));
  const base = f.context.fs, failure = new Error("write failure");
  const fs = new Proxy(base, { get(target, key) {
    if (key === "createStagedFile") return async (...args: Parameters<NonNullable<typeof base.createStagedFile>>) => {
      const staged = await base.createStagedFile!(...args); if (args[1] !== "output") return staged;
      return { ...staged, writer: { ...staged.writer!, write: async () => { throw failure; } } };
    };
    const value = Reflect.get(target, key); return typeof value === "function" ? value.bind(target) : value;
  } });
  await assert.rejects(async () => createPdfseparateCommand().execute({ ...f.context, fs }), error => error === failure);
  assert.equal(new TextDecoder().decode(await f.fs.readFile("/out.pdf")), "original"); assert.equal(f.counts().published, 0); await f.clean();
});
it("awaits bounded output chunks with a slow retained writer", async () => {
  const doc = PdfDocument.create(); doc.addPage().drawText("Slow output", { x: 10, y: 10 });
  const f = await fixture(doc.save(), ["in.pdf", "out-%d.pdf"]), base = f.context.fs;
  let outstanding = 0, peak = 0, writes = 0;
  const fs = new Proxy(base, { get(target, key) {
    if (key === "createStagedFile") return async (...args: Parameters<NonNullable<typeof base.createStagedFile>>) => {
      const staged = await base.createStagedFile!(...args); if (args[1] !== "output") return staged;
      const writer = staged.writer!;
      return { ...staged, writer: { ...writer, write: async (bytes: Uint8Array, options: Parameters<typeof writer.write>[1]) => {
        outstanding += bytes.length; peak = Math.max(peak, outstanding); writes++; assert.ok(bytes.length <= 65536);
        await new Promise<void>(resolve => setTimeout(resolve, 0));
        try { return await writer.write(bytes, options); } finally { outstanding -= bytes.length; }
      }, finish: writer.finish.bind(writer) } };
    };
    const value = Reflect.get(target, key); return typeof value === "function" ? value.bind(target) : value;
  } });
  assert.equal((await createPdfseparateCommand().execute({ ...f.context, fs })).exitCode, 0);
  assert.ok(writes > 0); assert.ok(peak <= 65536); assert.equal(outstanding, 0); await f.clean();
});

for (const [flag, stderr] of [
  ["-f", "Internal Error: Illegal pageNo: -1(3)\n"],
  ["-l", "Command Line Error: Wrong page range given: the first page (1) can not be after the last page (-1).\n"],
]) {
  it(`rejects negative ${flag} before retained publication`, async () => {
    const f = await fixture(pdf(), [flag!, "-1", "in.pdf", "page-%d.pdf"]);
    await f.fs.writeFile("/page-1.pdf", new TextEncoder().encode("original"));
    assert.equal((await createPdfseparateCommand().execute(f.context)).exitCode, 99);
    assert.equal(new TextDecoder().decode(Buffer.concat(f.stderr)), stderr);
    assert.deepEqual(f.counts(), { reads: 0, writes: 0, published: 0 });
    assert.equal(new TextDecoder().decode(await f.fs.readFile("/page-1.pdf")), "original");
    await f.clean();
  });
}

for (const first of [1, 2, 3]) {
  it(`publishes remaining pages before an oversized last-page error from ${first}`, async () => {
    const args = [...(first === 1 ? [] : ["-f", String(first)]), "-l", "10", "in.pdf", "page-%d.pdf"];
    const f = await fixture(pdf(), args);
    assert.equal((await createPdfseparateCommand().execute(f.context)).exitCode, 99);
    assert.equal(new TextDecoder().decode(Buffer.concat(f.stderr)), "Internal Error: Illegal pageNo: 4(3)\n");
    assert.deepEqual(f.counts(), { reads: 0, writes: 0, published: 4 - first });
    for (let page = 1; page <= 4; page++) {
      if (page < first || page === 4) { await assert.rejects(f.fs.stat(`/page-${page}.pdf`), { code: "ENOENT" }); continue; }
      const output = PdfDocument.load(await f.fs.readFile(`/page-${page}.pdf`));
      assert.equal(output.pageCount, 1);
      assert.ok(output.extractText().includes(`Page ${page - 1}`));
    }
    await f.clean();
  });
}

for (const revision of [3, 6] as const) {
  for (const retained of [false, true]) {
    it(`preserves revision ${revision} encryption and restrictions through ${retained ? "retained" : "in-memory"} splitting`, async () => {
      const doc = PdfDocument.create(); doc.setTitle("Protected document");
      for (let page = 1; page <= 3; page++) doc.addPage([100 + page, 200]).drawText(`Protected page ${page}`, { x: 10, y: 20 });
      const input = doc.save({ encrypt: { revision, userPassword: "", ownerPassword: "owner", permissions: { copy: false, modify: false, addNotes: false, fillForms: false, assemble: false } } });
      const original = PdfDocument.load(input).cos.encryption!;
      const args = ["-f", "2", "-l", "3", "in.pdf", "page-%d.pdf"], files = new Map([["in.pdf", input]]);
      const f = retained ? await fixture(input, args) : undefined;
      const result = f ? await createPdfseparateCommand().execute(f.context) : await runPdfseparateCli(args, files);
      assert.equal(result.exitCode, 0);
      for (const page of [2, 3]) {
        const bytes = f ? await f.fs.readFile(`/page-${page}.pdf`) : files.get(`page-${page}.pdf`)!;
        const output = PdfDocument.load(bytes), encryption = output.cos.encryption;
        assert.ok(encryption, "split pages must remain encrypted");
        assert.equal(encryption.revision, original.revision);
        assert.deepEqual(encryption.permissions, original.permissions);
        assert.equal(output.pageCount, 1);
        assert.equal(output.getPage(0).getSize().width, 100 + page);
        assert.ok(output.extractText().includes(`Protected page ${page}`));
        assert.equal(output.getMetadata().title, "Protected document");
        assert.deepEqual(PdfDocument.load(bytes, { password: "owner" }).cos.encryption?.fileKey, original.fileKey);
        assert.throws(() => PdfDocument.load(bytes, { password: "wrong" }), /password/i);
        assert.equal(Buffer.from(bytes).includes(Buffer.from(`Protected page ${page}`)), false);
      }
      if (f) {
        assert.deepEqual(f.counts(), { reads: 0, writes: 0, published: 2 });
        assert.deepEqual(await f.fs.readFile("/in.pdf"), input);
        await f.clean();
      } else assert.equal(files.get("in.pdf"), input);
    });
  }
}

it("cleans encrypted staging and preserves existing outputs when ciphertext exceeds the budget", async () => {
  const doc = PdfDocument.create(); doc.addPage().drawText("Protected page", { x: 10, y: 20 });
  const input = doc.save({ encrypt: { revision: 3, ownerPassword: "owner", permissions: { copy: false } } });
  const args = ["in.pdf", "out.pdf"], baseline = await fixture(input, args);
  assert.equal((await createPdfseparateCommand().execute(baseline.context)).exitCode, 0);
  const maxOutputBytes = (await baseline.fs.readFile("/out.pdf")).length - 1;
  await baseline.clean();
  const f = await fixture(input, args), original = new TextEncoder().encode("original");
  await f.fs.writeFile("/out.pdf", original);
  await assert.rejects(async () => createPdfseparateCommand({ limits: { maxOutputBytes } }).execute(f.context), /limit/i);
  assert.equal(f.counts().published, 0);
  assert.deepEqual(await f.fs.readFile("/out.pdf"), original);
  await f.clean();
});
