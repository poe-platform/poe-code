import { mkdirFusePath, readFuseFile, removeFusePath, statFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
// Output failure statuses: qpdf 12.4.2, pdftk-java 3.3.3, Poppler 26.09.0.
import assert from "node:assert/strict";
import { it } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { PdfDocument, cosArray, cosDict, cosName, cosString, cosStream, dictSet } from "@poe-code/pdf-ast";
import { createCommandArguments, type CommandContext } from "safe-bash-contracts/command";
import { createPdftohtmlCommand, createPdftotextCommand } from "./index.js";

function fixture(name = "payload.txt") {
  const doc = PdfDocument.create();
  const page = doc.addPage([8, 8]);
  page.drawText("café", { x: 0, y: 4, size: 2 });
  page.drawImage(doc.embedRgbImage(1, 1, new Uint8Array([255, 0, 0])), { x: 0, y: 0, width: 8, height: 8 });
  const stream = doc.cos.allocateObject(cosStream(cosDict({ Type: cosName("EmbeddedFile") }), new TextEncoder().encode("payload")));
  const spec = doc.cos.allocateObject(cosDict({ Type: cosName("Filespec"), F: cosString(name), UF: cosString(name), EF: cosDict({ F: stream }) }));
  dictSet(doc.cos.resolveDict(doc.cos.rootRef)!, "Names", cosDict({ EmbeddedFiles: cosDict({ Names: cosArray([cosString(name), spec]) }) }));
  return doc.save();
}

async function execute(command: ReturnType<typeof createPdftohtmlCommand>, args: string[], missing = false, attachment = "payload.txt") {
  const volume = createMemoryFuseFileSystem();
  await mkdirFusePath(volume, "/work");
  await writeFuseFile(volume, "/work/in.pdf", fixture(attachment));
  await writeFuseFile(volume, "/work/-in.pdf", fixture(attachment));
  for (const name of ["out.pdf", "out.html", "out", "out-%d.pdf", "cat", "1", "output"]) await writeFuseFile(volume, `/work/${name}`, new Uint8Array(10000));
  const paths=new Map<unknown,string>();
  const reads: string[] = [], errors: Uint8Array[] = [], output: Uint8Array[] = [];
  const carrier = createCommandArguments(args);
  const context = {
    command: command.name, args: carrier.args, argumentValues: carrier, cwd: "/work", env: {},
    signal: new AbortController().signal, registerCleanup() {},
    stdin: { async *[Symbol.asyncIterator]() {} }, stdout: { async write(bytes: Uint8Array) { output.push(bytes.slice()); } },
    stderr: { async write(bytes: Uint8Array) { errors.push(bytes.slice()); } },
    fs:new Proxy(volume,{get(target,key){
      if(key==='lookup')return async(...args:Parameters<typeof target.lookup>)=>{const entry=await target.lookup(...args),parent=new TextDecoder().decode((await target.getpath!(args[0])).bytes());paths.set(entry.ino,(parent==='/'?'':parent)+'/'+new TextDecoder().decode(args[1]));return entry;};
      if(key==='open')return async(...args:Parameters<typeof target.open>)=>{const path=paths.get(args[0]);if(path?.startsWith('/work/'))reads.push(path);return target.open(...args);};
      const value=Reflect.get(target,key);return typeof value==='function'?value.bind(target):value;
    }})
  } as unknown as CommandContext;
  if (!missing && command.name === "pdfdetach") { await removeFusePath(volume, "/work/out"); await mkdirFusePath(volume, "/work/out"); }
  const result = await command.execute(context);
  return { result, reads, volume, stdout: Buffer.concat(output), stderr: Buffer.concat(errors).toString() };
}

it("Pdftohtml reads only input operands", async () => {
  const { result, reads, stderr } = await execute(createPdftohtmlCommand(), ["in.pdf", "out.html"]);
  assert.equal(result.exitCode, 0, stderr);
  assert.deepEqual([...new Set(reads)], ["/work/in.pdf"]);
});

it("Pdftohtml reports missing output parents without creating directories", async () => {
  const { result, volume, stderr } = await execute(createPdftohtmlCommand(), ["in.pdf", "/missing/out.html"], true);
  assert.equal(result.exitCode, 0);
  assert.ok(stderr.length > 0);
  await assert.rejects(()=>statFusePath(volume, "/missing"),{code:"ENOENT"});
});

it("normalizes dot segments before VFS access", async () => {
  const { result, reads, stderr } = await execute(createPdftohtmlCommand(), ["missing/../in.pdf", "missing/../out.html"]);
  assert.equal(result.exitCode, 0, stderr);
  assert.deepEqual(reads, ["/work/in.pdf"]);
});

it("stages dash-prefixed operands after --", async () => {
  const { result, reads, stderr } = await execute(createPdftohtmlCommand(), ["--", "-in.pdf", "out.html"]);
  assert.equal(result.exitCode, 0, stderr);
  assert.deepEqual(reads, ["/work/-in.pdf"]);
});

for (const encoding of ["Latin1", "UTF-16"]) {
  it(`writes ${encoding} bytes without UTF-8 re-encoding`, async () => {
    const { result, volume, stderr } = await execute(createPdftotextCommand(), ["-enc", encoding, "in.pdf", "out.txt"]);
    assert.equal(result.exitCode, 0, stderr);
    const bytes = await readFuseFile(volume, "/work/out.txt");
    if (encoding === "Latin1") {
      assert.ok(bytes.includes(0xe9));
      assert.equal(bytes.includes(0xc3), false);
    } else {
      assert.deepEqual([...bytes.slice(0, 2)], [0, 0x63]);
      assert.equal(bytes.length % 2, 0);
      assert.ok(Buffer.from(bytes).includes(Buffer.from([0, 0xe9])));
    }
  });
}
it("pdftotext normalizes both input and output paths", async () => {
 const { result, reads, volume, stderr } = await execute(createPdftotextCommand(), ["missing/../in.pdf", "missing/../out.txt"]);
 assert.equal(result.exitCode, 0, stderr);
 assert.deepEqual(reads, ["/work/in.pdf"]);
 assert.equal((await statFusePath(volume, "/work/out.txt")).type,"file");
});

for (const encoding of ["UTF-8", "ASCII7", "Latin1", "UTF-16"]) {
  it(`uses identical ${encoding} bytes for files and stdout`, async () => {
    const file = await execute(createPdftotextCommand(), ["-enc", encoding, "in.pdf", "out.txt"]);
    const pipe = await execute(createPdftotextCommand(), ["-enc", encoding, "in.pdf", "-"]);
    assert.equal(file.result.exitCode, 0, file.stderr);
    assert.equal(pipe.result.exitCode, 0, pipe.stderr);
    assert.deepEqual(pipe.stdout, Buffer.from(await readFuseFile(file.volume, "/work/out.txt")));
  });
}
it("pdftotext does not create missing output parents", async () => {
  const { result, volume } = await execute(createPdftotextCommand(), ["in.pdf", "/missing/out.txt"]);
  assert.equal(result.exitCode, 2);
  await assert.rejects(()=>statFusePath(volume, "/missing"),{code:"ENOENT"});
});

it("lists UTF-16 without advertising UCS-2", async () => {
  const { result, stdout } = await execute(createPdftotextCommand(), ["-listenc"]);
  assert.equal(result.exitCode, 0);
  const encodings = stdout.toString().split("\n");
  assert.ok(encodings.includes("UTF-16"));
  assert.equal(encodings.includes("UCS-2"), false);
});
it("rejects the unsupported UCS-2 encoding", async () => {
  const { result, stderr } = await execute(createPdftotextCommand(), ["-enc", "UCS-2", "in.pdf", "-"]);
  assert.equal(result.exitCode, 99);
  assert.ok(stderr.includes("Unknown encoding 'UCS-2'"));
});
