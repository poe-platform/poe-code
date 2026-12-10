import { mkdirFusePath, readFuseFile, statFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
// Output failure statuses: qpdf 12.4.2, pdftk-java 3.3.3, Poppler 26.09.0.
import { it, assert, expect } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { PdfDocument, cosArray, cosDict, cosName, cosString, cosStream, dictSet } from "@poe-code/pdf-ast";
import { createCommandArguments, type CommandContext } from "safe-bash-contracts/command";
import { createPdftkCommand } from "./index.js";

function fixture(name = "payload.txt") {
  const doc = PdfDocument.create();
  const page = doc.addPage([8, 8]);
  page.drawImage(doc.embedRgbImage(1, 1, new Uint8Array([255, 0, 0])), { x: 0, y: 0, width: 8, height: 8 });
  const stream = doc.cos.allocateObject(cosStream(cosDict({ Type: cosName("EmbeddedFile") }), new TextEncoder().encode("payload")));
  const spec = doc.cos.allocateObject(cosDict({ Type: cosName("Filespec"), F: cosString(name), UF: cosString(name), EF: cosDict({ F: stream }) }));
  dictSet(doc.cos.resolveDict(doc.cos.rootRef)!, "Names", cosDict({ EmbeddedFiles: cosDict({ Names: cosArray([cosString(name), spec]) }) }));
  return doc.save();
}

async function execute(command: ReturnType<typeof createPdftkCommand>, args: string[], attachment = "payload.txt") {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/work");
  await writeFuseFile(fs, "/work/in.pdf", fixture(attachment));
  await writeFuseFile(fs, "/work/-in.pdf", fixture(attachment));
  for (const name of ["out.pdf", "out.html", "out", "out-%d.pdf", "cat", "1", "output"]) await writeFuseFile(fs, `/work/${name}`, new Uint8Array(10000));
  const paths=new Map<unknown,string>();
  const reads: string[] = [], errors: Uint8Array[] = [];
  const carrier = createCommandArguments(args);
  const context = {
    command: command.name, args: carrier.args, argumentValues: carrier, cwd: "/work", env: {},
    signal: new AbortController().signal, registerCleanup() {},
    stdin: { async *[Symbol.asyncIterator]() {} }, stdout: { async write() {} },
    stderr: { async write(bytes: Uint8Array) { errors.push(bytes); } },
    fs:new Proxy(fs,{get(target,key){
      if(key==='lookup')return async(...args:Parameters<typeof target.lookup>)=>{const entry=await target.lookup(...args),parent=new TextDecoder().decode((await target.getpath!(args[0])).bytes());paths.set(entry.ino,(parent==='/'?'':parent)+'/'+new TextDecoder().decode(args[1]));return entry;};
      if(key==='open')return async(...args:Parameters<typeof target.open>)=>{const path=paths.get(args[0]);if(path?.startsWith('/work/'))reads.push(path);return target.open(...args);};
      const value=Reflect.get(target,key);return typeof value==='function'?value.bind(target):value;
    }})
  } as unknown as CommandContext;
  const result = await command.execute(context);
  return { result, reads, fs, stderr: errors.map(bytes => new TextDecoder().decode(bytes)).join("") };
}

it("Pdftk reads only input operands", async () => {
  const { result, reads, stderr } = await execute(createPdftkCommand(), ["in.pdf", "cat", "1", "output", "out.pdf"]);
  assert.equal(result.exitCode, 0, stderr);
  assert.deepEqual([...new Set(reads.filter(path => !path.startsWith("/tmp/")))], ["/work/in.pdf"]);
});

it("Pdftk reports missing output parents without creating directories", async () => {
  const { result, fs, stderr } = await execute(createPdftkCommand(), ["in.pdf", "cat", "1", "output", "/missing/out.pdf"]);
  assert.equal(result.exitCode, 1);
  assert.ok(stderr.length > 0);
  await expect(statFusePath(fs, "/missing")).rejects.toMatchObject({ code: "ENOENT" });
});

for (const name of ["../escaped.txt", "/escaped.txt", "nested/payload.txt", "nested\\payload.txt"]) {
  it(`contains attachment ${name} in the chosen directory`, async () => {
    const { result, fs, stderr } = await execute(createPdftkCommand(), ["in.pdf", "unpack_files", "output", "/work"], name);
    assert.equal(result.exitCode, 0, stderr);
    const basename = name.split("/").at(-1)!.split("\\").at(-1)!;
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, `/work/${basename}`)), "payload");
    await expect(statFusePath(fs, "/escaped.txt")).rejects.toMatchObject({ code: "ENOENT" });
  });
}

for (const args of [["A=in.pdf", "input_pw", "secret", "cat", "A1", "output", "out.pdf"], ["in.pdf", "background", "in.pdf", "output", "out.pdf"], ["in.pdf", "attach_files", "in.pdf", "to_page", "1", "output", "out.pdf"]]) {
  it(`reads pdftk input operands: ${args.join(" ")}`, async () => {
    const { result, reads, stderr } = await execute(createPdftkCommand(), args);
    assert.equal(result.exitCode, 0, stderr);
    assert.deepEqual(reads.filter(path => !path.startsWith("/tmp/")), ["/work/in.pdf"]);
  });
}

it("normalizes dot segments before VFS access", async () => {
  const { result, reads, stderr } = await execute(createPdftkCommand(), ["missing/../in.pdf", "cat", "output", "missing/../out.pdf"]);
  assert.equal(result.exitCode, 0, stderr);
  assert.deepEqual(reads.filter(path => !path.startsWith("/tmp/")), ["/work/in.pdf"]);
});
