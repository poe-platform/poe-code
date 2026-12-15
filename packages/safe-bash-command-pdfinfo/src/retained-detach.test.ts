import { mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import type { FuseFileSystem } from "@poe-code/safe-fs/contracts";
import assert from "node:assert/strict";
import { it } from "node:test";
import { deflateSync } from "node:zlib";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { PdfDocument, PdfMemoryBudget, PdfRetainedDocument, cosArray, cosDict, cosName, cosString, cosStream, dictSet, type PdfCosNode } from "@poe-code/pdf-ast";
import { createCommandArguments, type CommandContext } from "safe-bash-contracts/command";
import { bindFileOutputBudget } from "safe-bash-contracts/filesystem-output-budget";
import { createPdfdetachCommand, executePdfdetach, runPdfdetachCli, runPdfdetachCliSync } from "./index.js";

function pdf(attachments: readonly (readonly [string, string | Uint8Array, string?])[], nested = false) {
  const doc = PdfDocument.create(); const page = doc.addPage([8, 8]);
  const names: PdfCosNode[] = [];
  for (const [name, text, filter] of attachments) {
    const stream = doc.cos.allocateObject(cosStream(cosDict({ Type: cosName("EmbeddedFile"), ...(filter ? { Filter: cosName(filter) } : {}) }), (typeof text === "string" ? new TextEncoder().encode(text) : text)));
    const spec = doc.cos.allocateObject(cosDict({ Type: cosName("Filespec"), F: cosString(name), EF: cosDict({ F: stream }) }));
    names.push(cosString(`key-${names.length / 2}`), spec);
  }
  const tree = nested ? cosDict({ Kids: cosArray(names.filter((_, i) => i % 2 === 0).map((_, i) =>
    doc.cos.allocateObject(cosDict({ Names: cosArray(names.slice(i * 2, i * 2 + 2)) })))) }) : cosDict({ Names: cosArray(names) });
  dictSet(doc.cos.resolveDict(doc.cos.rootRef)!, "Names", cosDict({ EmbeddedFiles: tree }));
  if (names.length) {
    dictSet(doc.cos.resolveDict(doc.cos.rootRef)!, "AF", cosArray([names[1]!]));
    dictSet(page.pageDict, "Annots", cosArray([cosDict({ Subtype: cosName("FileAttachment"), FS: names[1]! })]));
  }
  return doc.save();
}
async function fixture(attachments: readonly (readonly [string, string | Uint8Array, string?])[], args = ["-saveall", "-o", "/work", "in.pdf"], nested = false) {
  const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/work"); await mkdirFusePath(fs, "/tmp");
  const bytes = pdf(attachments, nested); await writeFuseFile(fs, "/work/in.pdf", bytes);
  const published: string[] = []; let reads = 0; let peakRead = 0; let readBytes = 0;
  const injected = new Proxy(fs, { get(target, key) {
    if (key === "publish") return async (...args: Parameters<NonNullable<FuseFileSystem["publish"]>>) => {
      const result = await target.publish!(...args);
      const directory = new TextDecoder().decode((await target.getpath!(args[0])).bytes());
      published.push((directory === "/" ? "" : directory) + "/" + new TextDecoder().decode(args[1])); return result;
    };
    if (key === "read") return async (...args: Parameters<FuseFileSystem["read"]>) => {
      reads++; peakRead = Math.max(peakRead, args[3]); const result = await target.read(...args); readBytes += result.length; return result;
    };
    const value = Reflect.get(target, key, target); return typeof value === "function" ? value.bind(target) : value;
  } });
  const carrier = createCommandArguments(args); const controller = new AbortController();
  let errors = "", stdout = "";
  const context = { command: "pdfdetach", args: carrier.args, argumentValues: carrier, cwd: "/work", env: {}, fs:injected,
    signal: controller.signal, registerCleanup() {}, stdin: { async *[Symbol.asyncIterator]() { for (let at = 0; at < bytes.length; at += 32) yield bytes.subarray(at, at + 32); } },
    stdout: { async write(data: Uint8Array) { stdout += new TextDecoder().decode(data); } }, stderr: { async write(data: Uint8Array) { errors += new TextDecoder().decode(data); } },
  } as unknown as CommandContext;
  return { fs, context, bytes, published, controller, get errors() { return errors; }, get stdout() { return stdout; }, get reads() { return reads; }, get peakRead() { return peakRead; }, get readBytes() { return readBytes; } };
}

for (const mode of ["async", "sync", "retained"] as const) {
  for (const nested of [false, true]) {
    it(`${mode} preserves distinct same-name attachments in ${nested ? "nested" : "flat"} trees`, async t => {
      // Isolate command selection from the parser's filespec identity tests.
      if (mode === "retained") {
        const attachments = PdfRetainedDocument.prototype.attachments;
        t.mock.method(PdfRetainedDocument.prototype, "attachments", async function* (this: PdfRetainedDocument) {
          for await (const attachment of attachments.call(this)) {
            yield { ...attachment, name: "same.txt" };
          }
        });
      }
      for (const [selection, payload] of [
        [["-list"], undefined],
        [["-save", "1", "-o", "/work/saved"], "FIRST\n"],
        [["-save", "2", "-o", "/work/saved"], "SECOND\n"],
        [["-savefile", "same.txt", "-o", "/work/saved"], "FIRST\n"],
        [["-saveall", "-o", "/work"], "SECOND\n"],
        [["-save", "3", "-o", "/work/saved"], "KEEP"],
      ] as const) {
        const args = [...selection, "in.pdf"];
        const f = await fixture([["same.txt", "FIRST\n"], [mode === "retained" ? "second.txt" : "same.txt", "SECOND\n"]], args, nested);
        const original = new TextEncoder().encode("KEEP");
        await writeFuseFile(f.fs, "/work/saved", original);
        const files = new Map([["in.pdf", f.bytes], ["/work/saved", original]]);
        const result = mode === "retained" ? await executePdfdetach(f.context)
          : await (mode === "async" ? runPdfdetachCli : runPdfdetachCliSync)(args, files);
        assert.equal(result.exitCode, selection[1] === "3" ? 99 : 0, f.errors);
        if (selection[0] === "-list") {
          assert.equal("stdout" in result ? result.stdout : f.stdout, "2 embedded files\n1: same.txt\n2: same.txt\n");
        } else {
          const path = selection[0] === "-saveall" ? "/work/same.txt" : "/work/saved";
          assert.deepEqual(mode === "retained" ? await readFuseFile(f.fs, path) : files.get(path), new TextEncoder().encode(payload));
        }
        assert.deepEqual(await readFuseFile(f.fs, "/work/in.pdf"), f.bytes);
        assert.deepEqual(await readFuseDirectory(f.fs, "/tmp"), []);
      }
    });
  }
}

it("extracts colliding attachments through retained reads and atomic streamed publication", async () => {
  const f = await fixture([["a/x.txt", "old"], ["y.txt", "middle"], ["b/x.txt", "new"]]);
  const result = await createPdfdetachCommand().execute(f.context);
  assert.equal(result.exitCode, 0, f.errors);
  assert.deepEqual(f.published, ["/work/x.txt", "/work/y.txt"]);
  assert.equal(new TextDecoder().decode(await readFuseFile(f.fs, "/work/x.txt")), "new");
  assert.equal(new TextDecoder().decode(await readFuseFile(f.fs, "/work/y.txt")), "middle");
  assert.deepEqual(await readFuseDirectory(f.fs, "/tmp"), []);
});

it("admits input size before any payload read and does not charge rereads as new input", async () => {
  const f = await fixture([["x", "hello"]]);
  await assert.rejects(async () => createPdfdetachCommand({ limits: { maxInputBytes: f.bytes.length - 1 } }).execute(f.context), /input byte limit/);
  assert.equal(f.reads, 0);
  const result = await createPdfdetachCommand({ limits: { maxInputBytes: f.bytes.length } }).execute(f.context);
  assert.equal(result.exitCode, 0, f.errors);
});

it("stages stdin and lists through the same SDK handler", async () => {
  const f = await fixture([["x", "hello"], ["y", "world"]], ["-list", "-"]);
  assert.equal((await executePdfdetach(f.context)).exitCode, 0, f.errors);
  assert.equal(f.stdout, "2 embedded files\n1: x\n2: y\n");
  assert.deepEqual(await readFuseDirectory(f.fs, "/tmp"), []);
});

for (const mode of ["async", "sync", "retained"] as const) {
  it(`${mode} validates every save-all payload before publishing any output`, async () => {
    const args = ["-saveall", "-o", "/work/", "in.pdf"];
    const f = await fixture([["x", "okay"], ["y", "broken", "Unsupported"]], args);
    const original = new TextEncoder().encode("KEEP");
    await writeFuseFile(f.fs, "/work/x", original);
    const files = new Map([["in.pdf", f.bytes], ["/work/x", original]]);
    await assert.rejects(async () => mode === "retained" ? executePdfdetach(f.context)
      : (mode === "async" ? runPdfdetachCli : runPdfdetachCliSync)(args, files), /filter/i);
    assert.deepEqual(mode === "retained" ? await readFuseFile(f.fs, "/work/x") : files.get("/work/x"), original);
    assert.deepEqual(f.published, []); assert.deepEqual(await readFuseDirectory(f.fs, "/tmp"), []);
  });
}

it("charges shared output budgets before staging writes and preserves the destination on failure", async () => {
  const f = await fixture([["x", "hello"]]); await writeFuseFile(f.fs, "/work/x", new TextEncoder().encode("original"));
  const failure = new Error("shared output exhausted");
  bindFileOutputBudget(f.context, () => ({ async write() { throw failure; } }));
  await assert.rejects(executePdfdetach(f.context), error => error === failure);
  assert.equal(new TextDecoder().decode(await readFuseFile(f.fs, "/work/x")), "original");
  assert.deepEqual(f.published, []); assert.deepEqual(await readFuseDirectory(f.fs, "/tmp"), []);
  assert.deepEqual((await readFuseDirectory(f.fs, "/work")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["in.pdf", "x"]);
});

it("observes cancellation after an admitted sink write without publishing partial output", async () => {
  const f = await fixture([["x", "payload".repeat(20000)]]); let pending = 0; let peak = 0;
  const failure = new Error("cancel publication");
  bindFileOutputBudget(f.context, sink => ({ async write(bytes) {
    pending += bytes.length; peak = Math.max(peak, pending);
    await Promise.resolve(); await sink.write(bytes); pending -= bytes.length;
    f.controller.abort(failure);
  } }));
  await assert.rejects(executePdfdetach(f.context), error => error === failure);
  assert.ok(peak <= 65536); assert.ok(f.peakRead <= 65536); assert.equal(pending, 0);
  assert.deepEqual(f.published, []); assert.deepEqual(await readFuseDirectory(f.fs, "/tmp"), []);
  assert.deepEqual((await readFuseDirectory(f.fs, "/work")).map(entry => new TextDecoder().decode(entry.name)), ["in.pdf"]);
});

for (const mode of ["async", "sync", "retained"] as const) {
  it(`${mode} numbers attachments in native filename order and preserves name selection`, async () => {
    const attachments = ["zeta.txt", "Résumé.txt", "alpha.txt", "Z.txt", "é.txt"].map(name => [name, name] as const);
    const expected = ["Résumé.txt", "Z.txt", "alpha.txt", "zeta.txt", "é.txt"];
    for (const args of [["-list"], ["-save", "1", "-o", "/work/saved"], ["-save", "3", "-o", "/work/saved"], ["-savefile", "zeta.txt", "-o", "/work/saved"]]) {
      const f = await fixture(attachments, [...args, "in.pdf"]);
      const files = new Map([["in.pdf", f.bytes]]);
      const result = mode === "retained" ? await createPdfdetachCommand().execute(f.context)
        : await (mode === "async" ? runPdfdetachCli : runPdfdetachCliSync)([...args, "in.pdf"], files);
      assert.equal(result.exitCode, 0);
      if (args[0] === "-list") {
        assert.equal("stdout" in result ? result.stdout : f.stdout, `5 embedded files\n${expected.map((name, i) => `${i + 1}: ${name}\n`).join("")}`);
      } else {
        const saved = mode === "retained" ? await readFuseFile(f.fs, "/work/saved") : files.get("/work/saved");
        assert.equal(new TextDecoder().decode(saved), args[0] === "-savefile" ? "zeta.txt" : expected[Number(args[1]) - 1]);
      }
      assert.deepEqual(await readFuseDirectory(f.fs, "/tmp"), []);
    }
  });
}

for (const mode of ["async", "sync", "retained"] as const) {
  for (const [selection, message] of [
    [["-save", "9"], "Command Line Error: Invalid file number\n"],
    [["-savefile", "nope.txt"], "Command Line Error: Invalid file name\n"],
  ] as const) {
    it(`${mode} rejects ${selection.join(" ")} with status 99 and preserves output`, async () => {
      for (const attachments of [[], [["notes.txt", "hello\n"]]] as const) {
        const args = [...selection, "-o", "/work/saved", "in.pdf"];
        const f = await fixture(attachments, args);
        const original = new TextEncoder().encode("original");
        await writeFuseFile(f.fs, "/work/saved", original);
        const files = new Map([["in.pdf", f.bytes], ["/work/saved", original]]);
        const result = mode === "retained" ? await executePdfdetach(f.context)
          : await (mode === "async" ? runPdfdetachCli : runPdfdetachCliSync)(args, files);
        assert.deepEqual({ ...result, stdout: "stdout" in result ? result.stdout : f.stdout,
          stderr: "stderr" in result ? result.stderr : f.errors }, { exitCode: 99, stdout: "", stderr: message });
        assert.deepEqual(mode === "retained" ? await readFuseFile(f.fs, "/work/saved") : files.get("/work/saved"), original);
        assert.deepEqual(f.published, []);
        assert.deepEqual(await readFuseDirectory(f.fs, "/tmp"), []);
      }
    });
  }
}

for (const mode of ["async", "sync", "retained"] as const) {
  it(`${mode} skips damaged unselected bodies and validates all selected bodies`, async () => {
    const damaged = deflateSync("broken"); damaged[2] = 7; // Reserved DEFLATE block type.
    for (const selection of [["-list"], ["-save", "2"], ["-savefile", "small.txt"], ["-save", "1"], ["-saveall"]]) {
      const args = [...selection, "-o", "/work/", "in.pdf"];
      const f = await fixture([["large.bin", damaged, "FlateDecode"], ["small.txt", "SMALL ATTACHMENT\n"]], args);
      const original = new TextEncoder().encode("KEEP");
      await writeFuseFile(f.fs, "/work/small.txt", original);
      const files = new Map([["in.pdf", f.bytes], ["/work/small.txt", original]]);
      const run = async () => mode === "retained" ? executePdfdetach(f.context) : (mode === "async" ? runPdfdetachCli : runPdfdetachCliSync)(args, files);
      const damagedSelected = selection[1] === "1" || selection[0] === "-saveall";
      if (damagedSelected) {
        await assert.rejects(run, /flate|checksum|zlib|inflate|data/i);
        assert.deepEqual(f.published, []);
      } else {
        const result = await run(); assert.equal(result.exitCode, 0);
        if (selection[0] === "-list") assert.equal("stdout" in result ? result.stdout : f.stdout, "2 embedded files\n1: large.bin\n2: small.txt\n");
      }
      assert.deepEqual(mode === "retained" ? await readFuseFile(f.fs, "/work/small.txt") : files.get("/work/small.txt"),
        damagedSelected || selection[0] === "-list" ? original : new TextEncoder().encode("SMALL ATTACHMENT\n"));
      assert.deepEqual(await readFuseDirectory(f.fs, "/tmp"), []);
    }
  });
}

for (const compressed of [false, true]) {
  it(`retained ${compressed ? "Flate" : "raw"} reads stay bounded as an unselected body grows`, async t => {
    const attachments = PdfRetainedDocument.prototype.attachments;
    let decoded: string[] = [];
    t.mock.method(PdfRetainedDocument.prototype, "attachments", async function* (this: PdfRetainedDocument) {
      for await (const attachment of attachments.call(this)) {
        yield { ...attachment, contents(...args: Parameters<typeof attachment.contents>) {
          decoded.push(attachment.name); return attachment.contents(...args);
        } };
      }
    });
    for (const selection of [["-list"], ["-savefile", "small.txt"], ["-save", "2"], ["-saveall"]]) {
      const reads: number[] = [];
      for (const size of [128 * 1024, 1024 * 1024]) {
        const payload = new Uint8Array(size); let state = 1;
        for (let i = 0; i < size; i++) { state ^= state << 13; state ^= state >>> 17; state ^= state << 5; payload[i] = state; }
        const f = await fixture([(compressed ? ["large.bin", deflateSync(payload), "FlateDecode"] : ["large.bin", payload]), ["small.txt", "SMALL ATTACHMENT\n"]], [...selection, "-o", "/work/", "in.pdf"]);
        decoded = [];
        assert.equal((await executePdfdetach(f.context)).exitCode, 0);
        assert.deepEqual(decoded, selection[0] === "-list" ? [] : selection[0] === "-saveall" ? ["large.bin", "small.txt"] : ["small.txt"]);
        reads.push(f.readBytes);
        if (selection[0] !== "-list") assert.equal(new TextDecoder().decode(await readFuseFile(f.fs, "/work/small.txt")), "SMALL ATTACHMENT\n");
        if (selection[0] === "-saveall") assert.deepEqual(await readFuseFile(f.fs, "/work/large.bin"), payload);
        assert.deepEqual(await readFuseDirectory(f.fs, "/tmp"), []);
      }
      if (selection[0] !== "-saveall") assert.ok(reads[1]! <= reads[0]! + 65536, `input reads grew with unselected body: ${reads}`);
    }
  });
}

for (const selection of [["-list"], ["-savefile", "small.txt"], ["-save", "2"], ["-saveall"]]) {
  it(`${selection.join(" ")} still honors caller limits and cancellation`, async () => {
    const f = await fixture([["large.bin", "large"], ["small.txt", "small"]], [...selection, "-o", "/work/", "in.pdf"]);
    await writeFuseFile(f.fs, "/work/small.txt", new TextEncoder().encode("KEEP"));
    for (const maximum of [0, 1, 8191]) {
      const memoryBudget = new PdfMemoryBudget(maximum);
      await assert.rejects(executePdfdetach({ ...f.context, memoryBudget }), /memory.*limit/i);
      assert.equal(memoryBudget.liveBytes, 0);
    }
    await assert.rejects(executePdfdetach(f.context, { limits: { maxInputBytes: f.bytes.length - 1 } }), /input byte limit/);
    const failure = new Error("cancel attachment selection"); f.controller.abort(failure);
    await assert.rejects(executePdfdetach(f.context), error => error === failure);
    assert.equal(new TextDecoder().decode(await readFuseFile(f.fs, "/work/small.txt")), "KEEP");
    assert.deepEqual(f.published, []); assert.deepEqual(await readFuseDirectory(f.fs, "/tmp"), []);
  });
}
