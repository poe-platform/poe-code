import { mkdirFusePath, resolveFusePath, readFuseDirectory, readFuseFile, statFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import type {FuseFileSystem} from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import { it } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments } from "safe-bash-contracts";
import { PdfDocument, PdfRetainedDocument, cosArray, cosNumber, dictSet, dictGet, type PdfCosNode } from "@poe-code/pdf-ast";
import { createPdfseparateCommand, runPdfseparateCli } from "./index.js";
function pdf() { const doc = PdfDocument.create(); doc.setTitle("Separate pages"); for (let i = 0; i < 3; i++) doc.addPage([100, 200]).drawText(`Page ${i}`, { x: 10, y: 20 }); return doc.save(); }
async function fixture(input: Uint8Array, args: string[]) {
  const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch"); await writeFuseFile(fs, "/in.pdf", input);
  let published = 0; const stderr: Uint8Array[] = [];
  const guarded = new Proxy(fs, { get(_target, key) {
    if (key === "publish") return async (...args: Parameters<NonNullable<FuseFileSystem["publish"]>>) => { const result=await fs.publish!(...args);published++;return result; };
    const value = Reflect.get(fs, key); return typeof value === "function" ? value.bind(fs) : value;
  } });
  const carrier = createCommandArguments(args), controller = new AbortController();
  const context = { command: "pdfseparate", args: carrier.args, argumentValues: carrier, cwd: "/", env: { TMPDIR: "/scratch" }, fs: guarded, signal: controller.signal,
    stdin: (async function* (): AsyncGenerator<Uint8Array, void, unknown> {})(), stdout: { async write() {} },
    stderr: { async write(bytes: Uint8Array) { stderr.push(bytes.slice()); } } };
  return { fs, context, controller, stderr, counts: () => ({ published }), async clean() { assert.deepEqual(await readFuseDirectory(fs, "/scratch"), []); } };
}
for (const args of [["in.pdf", "page-%d.pdf"], ["-f", "2", "-l", "3", "in.pdf", "%%page-%03d.pdf"], ["-f", "2", "-l", "2", "in.pdf", "in.pdf"]]) {
  it(`streams extraction with exact bytes and retained publication: ${args.join(" ")}`, async () => {
    const input = pdf(), files = new Map([["in.pdf", input]]), expected = await runPdfseparateCli(args, files), f = await fixture(input, args);
    assert.equal((await createPdfseparateCommand().execute(f.context)).exitCode, expected.exitCode);
    for (const [name, bytes] of files) assert.deepEqual(await readFuseFile(f.fs, "/" + name), bytes);
    assert.equal(new TextDecoder().decode(Buffer.concat(f.stderr)), expected.stderr);
    assert.ok(f.counts().published > 0); await f.clean();
  });
}

for (const args of [["--help"], ["--version"], [], ["-f", "bad", "in.pdf", "out"], ["-f", "5", "-l", "3", "in.pdf", "out-%d.pdf"], ["-f", "20", "-l", "30", "in.pdf", "out-%d.pdf"], ["-f", "30", "-l", "20", "in.pdf", "out-%d.pdf"], ["-f", "3", "-l", "30", "in.pdf", "out.pdf"], ["-f", "20", "-l", "30", "in.pdf", "out.pdf"], ["-f", "4", "in.pdf", "out-%d.pdf"], ["in.pdf", "out.pdf"], ["missing.pdf", "out-%d.pdf"]]) {
  it(`preserves diagnostics and publishes nothing: ${args.join(" ")}`, async () => {
    const input = pdf(), expected = await runPdfseparateCli(args, new Map([["in.pdf", input]])), f = await fixture(input, args);
    assert.equal((await createPdfseparateCommand().execute(f.context)).exitCode, expected.exitCode);
    assert.equal(new TextDecoder().decode(Buffer.concat(f.stderr)), expected.stderr);
    assert.deepEqual(f.counts(), { published: 0 }); await f.clean();
  });
}
for (const flag of ["-f", "-l"]) {
  for (const token of ["+2", "+02", "+0002", "+0"]) {
    it(`extracts the unsigned equivalent of retained ${flag} ${token}`, async () => {
      const input = pdf(), files = new Map([["in.pdf", input]]);
      assert.deepEqual(await runPdfseparateCli([flag, token.slice(1), "in.pdf", "page-%d.pdf"], files), { exitCode: 0, stdout: "", stderr: "" });
      const f = await fixture(input, [flag, token, "in.pdf", "page-%d.pdf"]);
      assert.equal((await createPdfseparateCommand().execute(f.context)).exitCode, 0);
      assert.equal(new TextDecoder().decode(Buffer.concat(f.stderr)), "");
      for (const [name, bytes] of files) assert.deepEqual(await readFuseFile(f.fs, "/" + name), bytes);
      assert.equal(f.counts().published, token === "+0" ? 3 : 2);
      await f.clean();
    });
  }
  for (const token of ["+", "++2", "+-2", "-+2", "+2x", "+2.0", "+2e0", "+9007199254740992"]) {
    it(`rejects invalid retained ${flag} ${token} without publication`, async () => {
      const input = pdf(), f = await fixture(input, [flag, token, "in.pdf", "page-%d.pdf"]);
      assert.equal((await createPdfseparateCommand().execute(f.context)).exitCode, 99);
      assert.match(new TextDecoder().decode(Buffer.concat(f.stderr)), /Usage: pdfseparate/);
      assert.equal(f.counts().published, 0);
      assert.deepEqual(await readFuseFile(f.fs, "/in.pdf"), input);
      await f.clean();
    });
  }
}
for (const pattern of ["out-%d-%d.pdf", "out-%d-%s.pdf", "out-%.pdf", "out-%3d.pdf"]) {
  it(`rejects invalid retained output template ${pattern} before publication`, async () => {
    const input = pdf(), f = await fixture(input, ["-f", "2", "-l", "2", "in.pdf", pattern]);
    assert.equal((await createPdfseparateCommand().execute(f.context)).exitCode, 99);
    assert.equal(new TextDecoder().decode(Buffer.concat(f.stderr)), `Syntax Error: '${pattern}' can only contain one '%d' pattern\n`);
    assert.deepEqual(f.counts(), { published: 0 });
    assert.deepEqual(await readFuseFile(f.fs, "/in.pdf"), input);
    await f.clean();
  });
}
for (const limits of [{ maxInputBytes: 1 }, { maxOutputBytes: 1 }, { maxPages: 1 }, { maxObjects: 1 }]) {
  it(`rejects budgets before publication: ${JSON.stringify(limits)}`, async () => {
    const f = await fixture(pdf(), ["in.pdf", "out-%d.pdf"]);
    await assert.rejects(async () => createPdfseparateCommand({ limits }).execute(f.context), /limit/i);
    assert.deepEqual(f.counts(), { published: 0 }); await f.clean();
  });
}

for (const [code, message] of [["ENOENT", "No such file or directory"], ["EACCES", "Permission denied"], ["EISDIR", "Is a directory"], ["ENOTDIR", "Not a directory"]]) {
  it(`preserves the input filesystem error ${code}`, async () => {
    const f = await fixture(pdf(), ["in.pdf", "out-%d.pdf"]), base = f.context.fs;
    const { ino } = await resolveFusePath(base, "/in.pdf");
    const fs = new Proxy(base, { get(target, key) {
      if (key === "open") return async (...args: Parameters<typeof base.open>) => {
        if (args[0] === ino) throw Object.assign(new Error("input failure"), { code });
        return base.open(...args);
      };
      const value = Reflect.get(target, key); return typeof value === "function" ? value.bind(target) : value;
    } });
    assert.equal((await createPdfseparateCommand().execute({ ...f.context, fs })).exitCode, 99);
    assert.equal(new TextDecoder().decode(Buffer.concat(f.stderr)), `I/O Error: Couldn't open file 'in.pdf': ${message}.\nSyntax Error: Could not extract page(s) from damaged file ('in.pdf')\n`);
    assert.equal(f.counts().published, 0);
    await f.clean();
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
    if(key==='write')return async(...args:Parameters<NonNullable<typeof base.write>>)=>{const count=await base.write!(...args);f.controller.abort(reason);return count;};
    const value = Reflect.get(target, key); return typeof value === "function" ? value.bind(target) : value;
  } });
  const timer = setTimeout(() => f.controller.abort(reason), 0);
  try { await assert.rejects(async () => createPdfseparateCommand().execute({ ...f.context, fs }), error => error === reason); }
  finally { clearTimeout(timer); }
  assert.equal(f.counts().published, 0); await f.clean();
});
it("leaves an existing output intact when its staged writer fails", async () => {
  const f = await fixture(pdf(), ["-f", "1", "-l", "1", "in.pdf", "out.pdf"]); await writeFuseFile(f.fs, "/out.pdf", new TextEncoder().encode("original"));
  const base = f.context.fs, failure = new Error("write failure");
  const fs = new Proxy(base, { get(target, key) {
    if(key==='publish')return async(...args:Parameters<NonNullable<typeof base.publish>>)=>{
      const source=args[2];return base.publish!(args[0],args[1],(async function*(){for await(const bytes of source){yield bytes;throw failure;}})(),args[3]);
    };
    const value = Reflect.get(target, key); return typeof value === "function" ? value.bind(target) : value;
  } });
  await assert.rejects(async () => createPdfseparateCommand().execute({ ...f.context, fs }), error => error === failure);
  assert.equal(new TextDecoder().decode(await readFuseFile(f.fs, "/out.pdf")), "original"); assert.equal(f.counts().published, 0); await f.clean();
});
it("awaits bounded output chunks with a slow retained writer", async () => {
  const doc = PdfDocument.create(); doc.addPage().drawText("Slow output", { x: 10, y: 10 });
  const f = await fixture(doc.save(), ["in.pdf", "out-%d.pdf"]), base = f.context.fs;
  let outstanding = 0, peak = 0, writes = 0;
  const fs = new Proxy(base, { get(target, key) {
    if(key==='publish')return async(...args:Parameters<NonNullable<typeof base.publish>>)=>{
      const source=args[2];return base.publish!(args[0],args[1],(async function*(){for await(const bytes of source){
        assert.equal(outstanding,0);outstanding+=bytes.length;peak=Math.max(peak,outstanding);writes++;assert.ok(bytes.length<=65536);
        await new Promise<void>(resolve=>setTimeout(resolve,0));try{yield bytes;}finally{outstanding-=bytes.length;}
      }})(),args[3]);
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
    await writeFuseFile(f.fs, "/page-1.pdf", new TextEncoder().encode("original"));
    assert.equal((await createPdfseparateCommand().execute(f.context)).exitCode, 99);
    assert.equal(new TextDecoder().decode(Buffer.concat(f.stderr)), stderr);
    assert.deepEqual(f.counts(), { published: 0 });
    assert.equal(new TextDecoder().decode(await readFuseFile(f.fs, "/page-1.pdf")), "original");
    await f.clean();
  });
}

for (const first of [1, 2, 3]) {
  it(`publishes remaining pages before an oversized last-page error from ${first}`, async () => {
    const args = [...(first === 1 ? [] : ["-f", String(first)]), "-l", "10", "in.pdf", "page-%d.pdf"];
    const f = await fixture(pdf(), args);
    assert.equal((await createPdfseparateCommand().execute(f.context)).exitCode, 99);
    assert.equal(new TextDecoder().decode(Buffer.concat(f.stderr)), "Internal Error: Illegal pageNo: 4(3)\n");
    assert.deepEqual(f.counts(), { published: 4 - first });
    for (let page = 1; page <= 4; page++) {
      if (page < first || page === 4) { await assert.rejects(statFusePath(f.fs, `/page-${page}.pdf`), { code: "ENOENT" }); continue; }
      const output = PdfDocument.load(await readFuseFile(f.fs, `/page-${page}.pdf`));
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
        const bytes = f ? await readFuseFile(f.fs, `/page-${page}.pdf`) : files.get(`page-${page}.pdf`)!;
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
        assert.deepEqual(f.counts(), { published: 2 });
        assert.deepEqual(await readFuseFile(f.fs, "/in.pdf"), input);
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
  const maxOutputBytes = (await readFuseFile(baseline.fs, "/out.pdf")).length - 1;
  await baseline.clean();
  const f = await fixture(input, args), original = new TextEncoder().encode("original");
  await writeFuseFile(f.fs, "/out.pdf", original);
  await assert.rejects(async () => createPdfseparateCommand({ limits: { maxOutputBytes } }).execute(f.context), /limit/i);
  assert.equal(f.counts().published, 0);
  assert.deepEqual(await readFuseFile(f.fs, "/out.pdf"), original);
  await f.clean();
});

for (const retained of [false, true]) {
  for (const limits of [undefined, {}, { maxInputBytes: Infinity, maxOutputBytes: Infinity, maxPages: Infinity, maxObjects: Infinity }]) {
    it(`inherits engine quotas and nesting policy (retained=${retained}, limits=${String(limits)})`, async () => {
      const doc = PdfDocument.create(), page = doc.addPage([123, 456]);
      let nested: PdfCosNode = cosNumber(7);
      for (let depth = 0; depth < 140; depth++) nested = cosArray([nested]);
      dictSet(page.pageDict, "Custom", nested);
      const input = doc.save(), args = ["in.pdf", "out.pdf"], files = new Map([["in.pdf", input]]);
      const options = limits === undefined ? {} : { limits };
      const f = retained ? await fixture(input, args) : undefined;
      const result = f ? await createPdfseparateCommand(options).execute(f.context) : await runPdfseparateCli(args, files, undefined, options);
      assert.equal(result.exitCode, 0);
      const output = PdfDocument.load(f ? await readFuseFile(f.fs, "/out.pdf") : files.get("out.pdf")!);
      assert.equal(output.pageCount, 1);
      assert.deepEqual(output.getPage(0).getSize(), { width: 123, height: 456 });
      let copied = dictGet(output.getPage(0).pageDict, "Custom");
      for (let depth = 0; depth < 140; depth++) {
        assert.equal(copied?.kind, "array");
        if (copied?.kind === "array") copied = copied.items[0];
      }
      assert.equal(copied?.kind, "number");
      if (copied?.kind === "number") assert.equal(copied.value, 7);
      if (f) await f.clean();
    });
  }
}

for (const name of ["maxInputBytes", "maxOutputBytes", "maxPages", "maxObjects"] as const) {
  it(`rejects invalid ${name} quotas`, () => {
    for (const value of [-1, -Infinity, NaN, 1.5, Number.MAX_SAFE_INTEGER + 1]) {
      assert.throws(() => createPdfseparateCommand({ limits: { [name]: value } }), RangeError);
    }
  });
}

it("counts beyond 10,000 pages without retaining the page sequence", async t => {
  const f = await fixture(pdf(), ["in.pdf", "out-%d.pdf"]), end = new Error("counted all pages");
  let counted = 0;
  const pages = PdfRetainedDocument.prototype.pages;
  t.mock.method(PdfRetainedDocument.prototype, "pages", async function* (this: PdfRetainedDocument) {
    for await (const page of pages.call(this)) {
      for (let i = 0; i < 10001; i++) { counted++; yield page; }
      throw end;
    }
  });
  await assert.rejects(async () => createPdfseparateCommand().execute(f.context), error => error === end);
  assert.equal(counted, 10001);
  assert.equal(f.counts().published, 0);
  await f.clean();
});

it("retains the caller input budget with omitted command quotas", async () => {
  const input = pdf(), f = await fixture(input, ["in.pdf", "out-%d.pdf"]);
  const checked: number[] = [];
  const inputBudget = { maxBytes: input.length, check(bytes: number) { checked.push(bytes); } };
  assert.equal((await createPdfseparateCommand().execute({ ...f.context, inputBudget })).exitCode, 0);
  assert.deepEqual(checked, [input.length]);
  await assert.rejects(async () => createPdfseparateCommand().execute({ ...f.context, inputBudget: { maxBytes: 1, check() {} } }), /limit/i);
  await f.clean();
});

it("streams a valid PDF above 64 MiB with bounded range reads", async () => {
  // An unused stream makes a large, byte-valid PDF without a large resident fixture.
  const padding = 64 * 1024 * 1024;
  const prefix = new TextEncoder().encode(`%PDF-1.7\n4 0 obj\n<< /Length ${padding} >>\nstream\n`);
  let tail = "\nendstream\nendobj\n";
  const offsets = [0];
  for (const body of ["<< /Type /Catalog /Pages 2 0 R >>", "<< /Type /Pages /Kids [3 0 R] /Count 1 >>", "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 123 456] >>"]) {
    offsets.push(prefix.length + padding + tail.length);
    tail += `${offsets.length - 1} 0 obj\n${body}\nendobj\n`;
  }
  offsets.push(9);
  const xref = prefix.length + padding + tail.length;
  tail += "xref\n0 5\n0000000000 65535 f \n" + offsets.slice(1).map(offset => `${String(offset).padStart(10, "0")} 00000 n \n`).join("");
  tail += `trailer\n<< /Size 5 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  const suffix = new TextEncoder().encode(tail), size = prefix.length + padding + suffix.length;
  const f = await fixture(new Uint8Array(), ["in.pdf", "out.pdf"]), base = f.context.fs;
  const { ino } = await resolveFusePath(base, "/in.pdf");
  let reads = 0, totalRead = 0;
  const fs = new Proxy(base, { get(target, key) {
    if (key === "getattr") return async (...args: Parameters<typeof base.getattr>) => {
      const stat = await base.getattr(...args);
      return args[0] === ino ? { ...stat, size: BigInt(size) } : stat;
    };
    if (key === "read") return async (...args: Parameters<typeof base.read>) => {
      if (args[0] !== ino) return base.read(...args);
      const offset = Number(args[2]), length = Math.min(args[3], size - offset);
      assert.ok(length <= 65536); reads++; totalRead += length;
      const bytes = new Uint8Array(length).fill(32);
      for (const [start, segment] of [[0, prefix], [prefix.length + padding, suffix]] as const) {
        const from = Math.max(offset, start), to = Math.min(offset + length, start + segment.length);
        if (to > from) bytes.set(segment.subarray(from - start, to - start), from - offset);
      }
      return bytes;
    };
    const value = Reflect.get(target, key); return typeof value === "function" ? value.bind(target) : value;
  } });
  assert.equal((await createPdfseparateCommand().execute({ ...f.context, fs })).exitCode, 0);
  assert.ok(reads > 0); assert.ok(totalRead < 1024 * 1024);
  const output = PdfDocument.load(await readFuseFile(f.fs, "/out.pdf"));
  assert.equal(output.pageCount, 1);
  assert.deepEqual(output.getPage(0).getSize(), { width: 123, height: 456 });
  await f.clean();
});

it("enumerates source pages only twice as split size doubles", async t => {
  const pages = PdfRetainedDocument.prototype.pages;
  let enumerated = 0;
  t.mock.method(PdfRetainedDocument.prototype, "pages", async function* (this: PdfRetainedDocument) {
    for await (const page of pages.call(this)) { enumerated++; yield page; }
  });
  const counts: number[] = [];
  for (const count of [4, 8]) {
    const document = PdfDocument.create();
    for (let index = 0; index < count; index++) document.addPage().drawText(`Page ${index}`, { x: 10, y: 20 });
    const f = await fixture(document.save(), ["in.pdf", "out-%d.pdf"]);
    enumerated = 0;
    assert.equal((await createPdfseparateCommand().execute(f.context)).exitCode, 0);
    counts.push(enumerated);
    assert.equal(f.counts().published, count);
    await f.clean();
  }
  assert.deepEqual(counts, [8, 16]);
});

it("cleans the shared index when writing staged outputs fails", async t => {
  const f = await fixture(pdf(), ["in.pdf", "out-%d.pdf"]), failure = new Error("staging write failed");
  const pages = PdfRetainedDocument.prototype.pages;
  let scans = 0, failed = false;
  t.mock.method(PdfRetainedDocument.prototype, "pages", async function* (this: PdfRetainedDocument) {
    yield* pages.call(this); scans++;
  });
  const base = f.context.fs;
  const fs = new Proxy(base, { get(target, key) {
    if (key === "write") return async (...args: Parameters<NonNullable<typeof base.write>>) => {
      if (scans === 2 && !failed) { failed = true; throw failure; }
      return base.write!(...args);
    };
    const value = Reflect.get(target, key); return typeof value === "function" ? value.bind(target) : value;
  } });
  await assert.rejects(async () => createPdfseparateCommand().execute({ ...f.context, fs }), error => error === failure);
  assert.equal(failed, true);
  assert.equal(f.counts().published, 0);
  await f.clean();
});
