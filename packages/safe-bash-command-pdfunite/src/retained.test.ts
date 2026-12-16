import { mkdirFusePath, resolveFusePath, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import type {FuseFileSystem} from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import { it } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments } from "safe-bash-contracts";
import { PdfDocument, PdfRetainedDocument, cosArray, cosDict, cosName, cosNumber, cosString, dictSet, dictGet, type PdfCosNode } from "@poe-code/pdf-ast";
import { createPdfuniteCommand, runPdfuniteCli } from "./index.js";
function pdf() { const doc = PdfDocument.create(); doc.setTitle("Merged pages"); for (let i = 0; i < 3; i++) doc.addPage([100, 200]).drawText(`Page ${i}`, { x: 10, y: 20 }); return doc.save(); }
async function fixture(input: Uint8Array, args: string[]) {
  const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch"); await writeFuseFile(fs, "/in.pdf", input);
  let published = 0; const stderr: Uint8Array[] = [];
  const guarded = new Proxy(fs, { get(_target, key) {
    if (key === "publish") return async (...args: Parameters<NonNullable<FuseFileSystem["publish"]>>) => { const result=await fs.publish!(...args);published++;return result; };
    const value = Reflect.get(fs, key); return typeof value === "function" ? value.bind(fs) : value;
  } });
  const carrier = createCommandArguments(args), controller = new AbortController();
  const context = { command: "pdfunite", args: carrier.args, argumentValues: carrier, cwd: "/", env: { TMPDIR: "/scratch" }, fs: guarded, signal: controller.signal,
    stdin: (async function* (): AsyncGenerator<Uint8Array, void, unknown> {})(), stdout: { async write() {} },
    stderr: { async write(bytes: Uint8Array) { stderr.push(bytes.slice()); } } };
  return { fs, context, controller, stderr, counts: () => ({ published }), async clean() { assert.deepEqual(await readFuseDirectory(fs, "/scratch"), []); } };
}
for (const args of [["in.pdf", "out.pdf"], ["--", "in.pdf", "out.pdf"], ["in.pdf", "in.pdf", "out.pdf"], ["in.pdf", "in.pdf", "in.pdf"]]) {
  it(`merges sequential retained inputs with exact output: ${args.join(" ")}`, async () => {
    const input = pdf(), files = new Map([["in.pdf", input]]), expected = await runPdfuniteCli(args, files), f = await fixture(input, args);
    assert.equal((await createPdfuniteCommand().execute(f.context)).exitCode, expected.exitCode);
    assert.deepEqual(await readFuseFile(f.fs, "/" + args.at(-1)!), files.get(args.at(-1)!)!);
    assert.equal(new TextDecoder().decode(Buffer.concat(f.stderr)), expected.stderr);
    assert.deepEqual(f.counts(), { published: 1 }); await f.clean();
  });
}
it("copies a single retained source with all pages and no diagnostics", async () => {
  const input = pdf(), f = await fixture(input, ["in.pdf", "out.pdf"]);
  assert.equal((await createPdfuniteCommand().execute(f.context)).exitCode, 0);
  const source = PdfDocument.load(input), output = PdfDocument.load(await readFuseFile(f.fs, "/out.pdf"));
  assert.equal(output.pageCount, 3);
  for (let i = 0; i < 3; i++) {
    assert.deepEqual(output.getPage(i).getSize(), source.getPage(i).getSize());
    assert.equal(output.getPage(i).extractText(), source.getPage(i).extractText());
  }
  assert.deepEqual(await readFuseFile(f.fs, "/in.pdf"), input);
  assert.deepEqual(f.stderr, []);
  assert.deepEqual(f.counts(), { published: 1 });
  await f.clean();
});
for (const args of [["--help"], ["--version"], [], ["in.pdf"], ["-unknown", "--help"], ["missing.pdf", "in.pdf", "out.pdf"]]) {
  it(`preserves diagnostics without publication: ${args.join(" ")}`, async () => {
    const input = pdf(), expected = await runPdfuniteCli(args, new Map([["in.pdf", input]])), f = await fixture(input, args);
    assert.equal((await createPdfuniteCommand().execute(f.context)).exitCode, expected.exitCode);
    assert.equal(new TextDecoder().decode(Buffer.concat(f.stderr)), expected.stderr);
    assert.deepEqual(f.counts(), { published: 0 }); await f.clean();
  });
}
for (const limits of [{ maxInputBytes: 1 }, { maxOutputBytes: 1 }, { maxPages: 1 }, { maxObjects: 1 }]) {
  it(`rejects budgets before publication: ${JSON.stringify(limits)}`, async () => {
    const f = await fixture(pdf(), ["in.pdf", "in.pdf", "out.pdf"]);
    await assert.rejects(async () => createPdfuniteCommand({ limits }).execute(f.context), /limit/i);
    assert.deepEqual(f.counts(), { published: 0 }); await f.clean();
  });
}
it("charges repeated operands once and excludes scratch reads", async () => {
  const input = pdf(), f = await fixture(input, ["in.pdf", "in.pdf", "out.pdf"]);
  assert.equal((await createPdfuniteCommand({ limits: { maxInputBytes: input.length } }).execute(f.context)).exitCode, 0); await f.clean();
});
it("preserves encrypted and damaged input diagnostics", async () => {
  const doc = PdfDocument.create(); doc.addPage();
  for (const input of [new TextEncoder().encode("broken"), ...["", "reader"].map(userPassword => doc.save({ encrypt: { userPassword, ownerPassword: "owner" } }))]) {
    const args = ["in.pdf", "in.pdf", "out.pdf"], expected = await runPdfuniteCli(args, new Map([["in.pdf", input]])), f = await fixture(input, args);
    assert.equal((await createPdfuniteCommand().execute(f.context)).exitCode, expected.exitCode);
    assert.equal(new TextDecoder().decode(Buffer.concat(f.stderr)), expected.stderr); await f.clean();
  }
});

it("cleans scratch after cancellation during retained merging", async () => {
  const f = await fixture(pdf(), ["in.pdf", "in.pdf", "out.pdf"]), reason = new Error("cancel copy");
  const base = f.context.fs;
  const fs = new Proxy(base, { get(target, key) {
    if(key==='write')return async(...args:Parameters<NonNullable<typeof base.write>>)=>{const count=await base.write!(...args);f.controller.abort(reason);return count;};
    const value = Reflect.get(target, key); return typeof value === "function" ? value.bind(target) : value;
  } });
  const timer = setTimeout(() => f.controller.abort(reason), 0);
  try { await assert.rejects(async () => createPdfuniteCommand().execute({ ...f.context, fs }), error => error === reason); }
  finally { clearTimeout(timer); }
  assert.equal(f.counts().published, 0); await f.clean();
});
it("leaves an existing output intact when its staged writer fails", async () => {
  const f = await fixture(pdf(), ["in.pdf", "in.pdf", "out.pdf"]); await writeFuseFile(f.fs, "/out.pdf", new TextEncoder().encode("original"));
  const base = f.context.fs, failure = new Error("write failure");
  const fs = new Proxy(base, { get(target, key) {
    if(key==='publish')return async(...args:Parameters<NonNullable<typeof base.publish>>)=>{
      const source=args[2];return base.publish!(args[0],args[1],(async function*(){for await(const bytes of source){yield bytes;throw failure;}})(),args[3]);
    };
    const value = Reflect.get(target, key); return typeof value === "function" ? value.bind(target) : value;
  } });
  await assert.rejects(async () => createPdfuniteCommand().execute({ ...f.context, fs }), error => error === failure);
  assert.equal(new TextDecoder().decode(await readFuseFile(f.fs, "/out.pdf")), "original"); assert.equal(f.counts().published, 0); await f.clean();
});
it("awaits bounded output chunks with a slow retained writer", async () => {
  const doc = PdfDocument.create(); doc.addPage().drawText("Slow output", { x: 10, y: 10 });
  const f = await fixture(doc.save(), ["in.pdf", "in.pdf", "out.pdf"]), base = f.context.fs;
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
  assert.equal((await createPdfuniteCommand().execute({ ...f.context, fs })).exitCode, 0);
  assert.ok(writes > 0); assert.ok(peak <= 65536); assert.equal(outstanding, 0); await f.clean();
});

it("preserves outlines, labels and duplicate attachments together", async () => {
  const { cosArray, cosDict, cosName, cosNumber, cosString, cosStream, dictSet } = await import("@poe-code/pdf-ast");
  const doc = PdfDocument.create(); doc.setTitle("Merged navigation"); const page = doc.addPage([100, 100]);
  const catalog = doc.cos.resolveDict(doc.cos.rootRef)!;
  const bookmark = doc.cos.allocateObject(cosDict({ Title: cosString("Résumé 日本"), Dest: cosArray([page.ref, cosName("Fit")]) }));
  dictSet(catalog, "Outlines", cosDict({ First: bookmark }));
  dictSet(catalog, "PageLabels", cosDict({ Nums: cosArray([cosNumber(0), cosDict({ P: cosString("日本"), S: cosName("r") })]) }));
  const embedded = doc.cos.allocateObject(cosStream(new TextEncoder().encode("payload".repeat(10000))));
  dictSet(catalog, "Names", cosDict({ EmbeddedFiles: cosDict({ Names: cosArray([cosString("日本.txt"), cosDict({ F: cosString("日本.txt"), EF: cosDict({ F: embedded }) })]) }) }));
  const input = doc.save(), args = ["in.pdf", "in.pdf", "out.pdf"], files = new Map([["in.pdf", input]]), expected = await runPdfuniteCli(args, files), f = await fixture(input, args);
  assert.equal((await createPdfuniteCommand().execute(f.context)).exitCode, expected.exitCode);
  assert.deepEqual(await readFuseFile(f.fs, "/out.pdf"), files.get("out.pdf")); await f.clean();
});
it("checks the caller input budget before reading source bytes", async () => {
  const f = await fixture(pdf(), ["in.pdf", "in.pdf", "out.pdf"]), base = f.context.fs; let reads = 0;
  const fs = new Proxy(base, { get(target, key) {
    if(key==='read')return async(...args:Parameters<typeof base.read>)=>{reads++;return base.read(...args);};
    const value = Reflect.get(target, key); return typeof value === "function" ? value.bind(target) : value;
  } });
  await assert.rejects(async () => createPdfuniteCommand().execute({ ...f.context, fs, inputBudget: { maxBytes: 1, check() {} } }), /limit/i);
  assert.equal(reads, 0); assert.equal(f.counts().published, 0); await f.clean();
});

it("closes each source before opening the next operand", async () => {
  const f = await fixture(pdf(), ["in.pdf", "second.pdf", "out.pdf"]); await writeFuseFile(f.fs, "/second.pdf", pdf()); const base = f.context.fs;
  let active = 0, opened = 0;const inputs=new Set<unknown>(),names=new Map<unknown,string>();
  const fs = new Proxy(base, { get(target, key) {
    if(key==='lookup')return async(...args:Parameters<typeof base.lookup>)=>{const entry=await base.lookup(...args);names.set(entry.ino,new TextDecoder().decode(args[1]));return entry;};
    if(key==='open')return async(...args:Parameters<typeof base.open>)=>{
      const path=names.get(args[0]),fh=await base.open(...args);
      if(path==='in.pdf'||path==='second.pdf'){assert.equal(active,0);active++;opened++;inputs.add(fh);}return fh;
    };
    if(key==='release')return async(...args:Parameters<typeof base.release>)=>{await base.release(...args);if(inputs.delete(args[1]))active--;};
    const value = Reflect.get(target, key); return typeof value === "function" ? value.bind(target) : value;
  } });
  assert.equal((await createPdfuniteCommand().execute({ ...f.context, fs })).exitCode, 0);
  assert.equal(opened, 2); assert.equal(active, 0); await f.clean();
});

for (const retained of [false, true]) {
  it(`omits document information like Poppler (retained=${retained})`, async () => {
    const first = PdfDocument.create();
    first.setMetadata({ title: "Alpha", author: "Ada", subject: "Private", keywords: "internal", creator: "Source application" });
    first.addPage([100, 200]).drawText("First page", { x: 10, y: 20 });
    const second = PdfDocument.create();
    second.setTitle("Beta");
    second.addPage([300, 400]).drawText("Second page", { x: 10, y: 20 });
    const input = first.save(), other = second.save(), args = ["in.pdf", "second.pdf", "out.pdf"];
    let output: Uint8Array;
    if (retained) {
      const f = await fixture(input, args);
      await writeFuseFile(f.fs, "/second.pdf", other);
      assert.equal((await createPdfuniteCommand().execute(f.context)).exitCode, 0);
      output = await readFuseFile(f.fs, "/out.pdf");
      await f.clean();
    } else {
      const files = new Map([["in.pdf", input], ["second.pdf", other]]);
      assert.equal((await runPdfuniteCli(args, files)).exitCode, 0);
      output = files.get("out.pdf")!;
    }
    const merged = PdfDocument.load(output);
    assert.equal(merged.cos.infoRef, undefined);
    assert.ok(Object.values(merged.getMetadata()).every(value => !value));
    assert.equal(merged.pageCount, 2);
    assert.deepEqual(merged.getPage(0).getSize(), { width: 100, height: 200 });
    assert.deepEqual(merged.getPage(1).getSize(), { width: 300, height: 400 });
    assert.ok(merged.extractText().indexOf("First page") < merged.extractText().indexOf("Second page"));
    assert.equal(PdfDocument.load(input).getMetadata().title, "Alpha");
  });
}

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
      const result = f ? await createPdfuniteCommand(options).execute(f.context) : await runPdfuniteCli(args, files, undefined, options);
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
      assert.throws(() => createPdfuniteCommand({ limits: { [name]: value } }), RangeError);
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
  await assert.rejects(async () => createPdfuniteCommand().execute(f.context), error => error === end);
  assert.equal(counted, 10001);
  assert.equal(f.counts().published, 0);
  await f.clean();
});

it("retains the caller input budget with omitted command quotas", async () => {
  const input = pdf(), f = await fixture(input, ["in.pdf", "out-%d.pdf"]);
  const checked: number[] = [];
  const inputBudget = { maxBytes: input.length, check(bytes: number) { checked.push(bytes); } };
  assert.equal((await createPdfuniteCommand().execute({ ...f.context, inputBudget })).exitCode, 0);
  assert.deepEqual(checked, [input.length]);
  await assert.rejects(async () => createPdfuniteCommand().execute({ ...f.context, inputBudget: { maxBytes: 1, check() {} } }), /limit/i);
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
  assert.equal((await createPdfuniteCommand().execute({ ...f.context, fs })).exitCode, 0);
  assert.ok(reads > 0); assert.ok(totalRead < 1024 * 1024);
  const output = PdfDocument.load(await readFuseFile(f.fs, "/out.pdf"));
  assert.equal(output.pageCount, 1);
  assert.deepEqual(output.getPage(0).getSize(), { width: 123, height: 456 });
  await f.clean();
});

// Poppler 24.08.0 open-error wording; retain atomic sandbox publication.
for (const [code, message] of Object.entries({ ENOENT: "No such file or directory", ENOTDIR: "Not a directory", EACCES: "Permission denied", EISDIR: "Is a directory" })) {
  it(`reports the input filesystem cause ${code} without publication`, async () => {
    const input = pdf(), f = await fixture(input, ["in.pdf", "out.pdf"]);
    const base = f.context.fs, { ino } = await resolveFusePath(base, "/in.pdf");
    const fs = new Proxy(base, { get(target, key) {
      if (key === "open") return async (...args: Parameters<typeof base.open>) => {
        if (args[0] === ino) throw Object.assign(new Error("filesystem failure"), { code });
        return base.open(...args);
      };
      const value = Reflect.get(target, key); return typeof value === "function" ? value.bind(target) : value;
    } });
    const stdout: Uint8Array[] = [];
    assert.equal((await createPdfuniteCommand().execute({ ...f.context, fs, stdout: { async write(bytes: Uint8Array) { stdout.push(bytes); } } })).exitCode, 255);
    assert.equal(Buffer.concat(f.stderr).toString(), `I/O Error: Couldn't open file 'in.pdf': ${message}.\nSyntax Error: Could not merge damaged documents ('in.pdf')\n`);
    assert.deepEqual(stdout, []);
    assert.equal(f.counts().published, 0);
    assert.deepEqual(await readFuseFile(f.fs, "/in.pdf"), input);
    await assert.rejects(readFuseFile(f.fs, "/out.pdf"), { code: "ENOENT" });
    await f.clean();
  });
}
it("matches the output-open diagnostic and preserves the destination", async () => {
  const f = await fixture(pdf(), ["in.pdf", "out.pdf"]), base = f.context.fs;
  const original = new TextEncoder().encode("original");
  await writeFuseFile(f.fs, "/out.pdf", original);
  const fs = new Proxy(base, { get(target, key) {
    if (key === "publish") return async () => { throw Object.assign(new Error("denied"), { code: "EACCES" }); };
    const value = Reflect.get(target, key); return typeof value === "function" ? value.bind(target) : value;
  } });
  assert.equal((await createPdfuniteCommand().execute({ ...f.context, fs })).exitCode, 255);
  assert.equal(Buffer.concat(f.stderr).toString(), "I/O Error: Could not open file 'out.pdf'\n");
  assert.deepEqual(await readFuseFile(f.fs, "/out.pdf"), original);
  assert.equal(f.counts().published, 0);
  await f.clean();
});

it("preserves catalog name trees through the pinned PDF runtime", async () => {
  const document = PdfDocument.create(), page = document.addPage([100, 200]);
  const script = cosDict({ S: cosName("JavaScript"), JS: cosString("void 0") });
  dictSet(document.cos.resolveDict(document.cos.rootRef)!, "Names", cosDict({
    JavaScript: cosDict({ Names: cosArray([cosString("script"), document.cos.allocateObject(script)]) }),
    Dests: cosDict({ Names: cosArray([cosString("page"), document.cos.allocateObject(cosArray([page.ref, cosName("Fit")]))]) }),
  }));
  const input = document.save(), args = ["in.pdf", "out.pdf"], files = new Map([["in.pdf", input]]), f = await fixture(input, args);
  assert.deepEqual(await runPdfuniteCli(args, files), { exitCode: 0, stdout: "", stderr: "" });
  assert.equal((await createPdfuniteCommand().execute(f.context)).exitCode, 0);
  for (const bytes of [files.get("out.pdf")!, await readFuseFile(f.fs, "/out.pdf")]) {
    const output = PdfDocument.load(bytes), names = output.cos.resolveDict(dictGet(output.cos.resolveDict(output.cos.rootRef)!, "Names"))!;
    assert.deepEqual(names.entries.map(entry => entry.key.decoded).sort(), ["Dests", "JavaScript"]);
    const tree = output.cos.resolveDict(dictGet(names, "Dests"))!;
    const pairs = output.cos.resolveArray(dictGet(tree, "Names"))!;
    const destination = output.cos.resolveArray(pairs.items[1])!.items[0]!;
    assert.equal(destination.kind, "ref");
    if (destination.kind === "ref") assert.equal(destination.objectNumber, output.getPage(0).ref.objectNumber);
  }
  assert.deepEqual(await readFuseFile(f.fs, "/in.pdf"), input);
  assert.deepEqual(f.stderr, []); assert.deepEqual(f.counts(), { published: 1 }); await f.clean();
});
