import { mkdirFusePath, readFuseDirectory, readFuseFile, statFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import type {FuseFileSystem} from "@poe-code/safe-fs/contracts";
import { expect, it } from "vitest";
import { createMemoryFuseFileSystem, createQuotaFuseFileSystem } from "@poe-code/safe-fs";
import { PdfDocument, serializeRetainedCosDocumentChunks, cosRef, cosNumber, cosArray, cosDict, cosName, cosStream, cosString, dictSet } from "@poe-code/pdf-ast";
import { createCommandArguments } from "safe-bash-contracts";
import { createPdftkCommand, runPdftkCli } from "./index.js";

for (const mode of ["basic", "associated", "annotation", "fallback", "nested", "cycle", "duplicate", "basename", "input", "input-order", "dash", "empty", "stdin", "encrypted", "large"]) it(`extracts ${mode} attachments with exact compatibility bytes`, async () => {
  const doc = PdfDocument.create(), page = doc.addPage(), root = doc.cos.resolveDict(doc.cos.rootRef)!;
  const payload = new TextEncoder().encode(mode === "large" ? "更新😀".repeat(18000) : "payload");
  function spec(name: string, bytes: Uint8Array) { const stream = doc.cos.allocateObject(cosStream(cosDict({ Type: cosName("EmbeddedFile") }), bytes)); return doc.cos.allocateObject(cosDict({ ...(mode === "fallback" ? {} : { F: cosString(name) }), EF: cosDict({ [mode === "fallback" ? "Unix" : "F"]: stream }) })); }
  const name = mode === "basename" ? "../nested\\payload.txt" : mode === "input" ? "in.pdf" : mode === "dash" ? "-" : "payload.txt", first = spec(name, payload);
  const tree = doc.cos.allocateObject(cosDict({ Names: cosArray([cosString("fallback.bin"), first]) }));
  if (mode === "cycle") dictSet(doc.cos.resolveDict(tree)!, "Kids", cosArray([tree]));
  if (mode === "nested") dictSet(root, "Names", cosDict({ EmbeddedFiles: cosDict({ Kids: cosArray([tree]) }) }));
  else if (mode === "associated") { dictSet(root, "AF", cosArray([first])); dictSet(page.dict, "AF", cosArray([spec("second.bin", new Uint8Array([1, 2, 3]))])); }
  else if (mode === "annotation") dictSet(page.dict, "Annots", cosArray([cosDict({ Subtype: cosName("FileAttachment"), FS: first })]));
  else if (mode !== "empty") dictSet(root, "Names", cosDict({ EmbeddedFiles: tree }));
  if (mode === "input-order") dictSet(root, "AF", cosArray([spec("in.pdf", new Uint8Array([42]))]));
  if (mode === "duplicate") dictSet(page.dict, "AF", cosArray([spec(name, new TextEncoder().encode("last"))]));
  const input = doc.save(mode === "encrypted" ? { encrypt: { userPassword: "secret", ownerPassword: "owner" } } : {});
  const args = [mode === "stdin" ? "-" : "in.pdf", ...(mode === "encrypted" ? ["input_pw", "secret"] : []), "unpack_files"], files = new Map([[mode === "stdin" ? "-" : "in.pdf", input]]);
  const expected = await runPdftkCli(args, files), fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/work"); await mkdirFusePath(fs, "/scratch"); await writeFuseFile(fs, "/work/in.pdf", input);
  const publications: string[] = [];
  const guarded = new Proxy(fs, { get(owner, key) { if (key === "publish") return async (...args: Parameters<NonNullable<FuseFileSystem["publish"]>>) => { publications.push(new TextDecoder().decode((await owner.getpath!(args[0])).bytes())+"/"+new TextDecoder().decode(args[1])); return fs.publish!(...args); }; if (key === "readFile" || key === "writeFile") return () => { throw new Error("Whole-file attachment I/O forbidden"); }; const value = Reflect.get(owner, key); return typeof value === "function" ? value.bind(owner) : value; } });
  const carrier = createCommandArguments(args); let stdout = "", stderr = "";
  const result = await createPdftkCommand().execute({ command: "pdftk", args: carrier.args, argumentValues: carrier, cwd: "/work", env: { TMPDIR: "/scratch" }, fs: guarded, signal: new AbortController().signal,
    stdin: (async function* () { if (mode === "stdin") yield input; })(), stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } }, stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } } });
  expect(result.exitCode).toBe(expected.exitCode); expect(stdout).toBe(expected.stdout); expect(stderr).toBe(expected.stderr);
  for (const [name, bytes] of files) if (name !== "-") expect(await readFuseFile(fs, `/work/${name}`)).toEqual(bytes);
  expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
  if (mode === "input-order") expect(publications).toEqual(["/work/in.pdf", "/work/payload.txt"]);
});

for (const mode of ["slow", "short-io", "cancel", "read-cancel", "staged-revision", "overwrite", "write", "staging-quota", "output-quota", "invalid-later", "missing-parent", "input-limit"]) it(`preserves attachment publication and cleanup after ${mode}`, async () => {
  const doc = PdfDocument.create(); doc.addPage();
  const stream = doc.cos.allocateObject(cosStream(cosDict({}), new Uint8Array(150000).fill(7)));
  const spec = doc.cos.allocateObject(cosDict({ F: cosString("payload.bin"), EF: cosDict({ F: stream }) }));
  const bad = doc.cos.allocateObject(cosDict({ F: cosString("../.."), EF: cosDict({ F: stream }) }));
  dictSet(doc.cos.resolveDict(doc.cos.rootRef)!, "AF", cosArray(mode === "invalid-later" ? [spec, bad] : [spec]));
  const input = doc.save(), fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/work"); await mkdirFusePath(fs, "/scratch");
  await writeFuseFile(fs, "/work/in.pdf", input); await writeFuseFile(fs, "/work/payload.bin", new Uint8Array([99]));
  const limited = mode.endsWith("quota") ? createQuotaFuseFileSystem(fs, { maxBytes: input.length + (mode === "staging-quota" ? 100000 : 200000) }) : fs;
  const controller = new AbortController(), reason = new Error("injected attachment failure");
  let pending = 0, peak = 0, opened = 0, closed = 0, injected = false;
  let staged: Parameters<FuseFileSystem["read"]>[0] | undefined;
  const guarded = new Proxy(limited, { get(owner, key) {
    if (key === "readFile" || key === "writeFile") return () => { throw new Error("Whole-file attachment I/O forbidden"); };
    if (key === "open") return async (...args: Parameters<FuseFileSystem["open"]>) => { const handle = await owner.open(...args); opened++; return handle; };
    if (key === "createAnonymous") return async (...args: Parameters<NonNullable<FuseFileSystem["createAnonymous"]>>) => { const entry = await owner.createAnonymous!(...args); opened++; return entry; };
    if (key === "release") return async (...args: Parameters<FuseFileSystem["release"]>) => { closed++; await owner.release(...args); };
    if (key === "read") return async (...args: Parameters<FuseFileSystem["read"]>) => {
      if (mode === "short-io") args[3] = Math.min(args[3], 7919);
      if (args[0] === staged && !injected) {
        if (mode === "read-cancel") { injected = true; controller.abort(reason); }
        if (mode === "staged-revision") { injected = true; await owner.write!(args[0], args[1], 0n, Uint8Array.of(8)); }
      }
      return owner.read(...args);
    };
    if (key === "publish" && mode === "overwrite") return async (...args: Parameters<NonNullable<FuseFileSystem["publish"]>>) => {
      injected = true; await writeFuseFile(fs, "/work/payload.bin", Uint8Array.of(55));
      return owner.publish!(...args);
    };
    if(key === "write")return async(...nativeArgs:Parameters<NonNullable<FuseFileSystem["write"]>>)=>{const bytes=nativeArgs[3];
        pending += bytes.length; peak = Math.max(peak, pending); expect(bytes.buffer.byteLength).toBeLessThanOrEqual(4 * 1024 * 1024);
        try {
          if (!injected && bytes.length >= 4096 && bytes[0] === 7) {
            staged = nativeArgs[0];
            if (mode === "cancel") { injected = true; controller.abort(reason); }
            if (mode === "write") { injected = true; throw reason; }
          }
          if (mode === "short-io") nativeArgs[3] = bytes.subarray(0, 8191);
          await Promise.resolve(); return await owner.write!(...nativeArgs);
        } finally { pending -= bytes.length; }
      };
    const value = Reflect.get(owner, key); return typeof value === "function" ? value.bind(owner) : value;
  } });
  const carrier = createCommandArguments(["in.pdf", "unpack_files", ...(mode === "missing-parent" ? ["output", "/missing"] : [])]); let errors = "";
  const execute = () => createPdftkCommand(mode === "input-limit" ? { limits: { maxInputBytes: input.length - 1 } } : {}).execute({ command: "pdftk", args: carrier.args, argumentValues: carrier, cwd: "/work", env: { TMPDIR: "/scratch" }, fs: guarded, signal: controller.signal,
    stdin: (async function* () {})(), stdout: { async write() {} }, stderr: { async write(bytes) { errors += new TextDecoder().decode(bytes); } } });
  if (mode === "slow" || mode === "short-io") expect((await execute()).exitCode).toBe(0);
  else if (mode === "staging-quota") await expect(execute()).rejects.toMatchObject({ code: "ENOSPC" });
  else if (mode === "output-quota") { expect((await execute()).exitCode).toBe(1); expect(errors).toContain("ENOSPC"); }
  else if (mode === "staged-revision") { expect((await execute()).exitCode).toBe(1); expect(injected).toBe(true); expect(errors).toContain("E_CAPABILITY"); }
  else if (mode === "overwrite") { expect((await execute()).exitCode).toBe(1); expect(injected).toBe(true); expect(errors).toContain("EAGAIN"); }
  else if (mode === "missing-parent") { expect((await execute()).exitCode).toBe(1); expect(errors).toContain("/missing/payload.bin"); await expect(statFusePath(fs, "/missing")).rejects.toMatchObject({ code: "ENOENT" }); }
  else if (mode === "input-limit") await expect(execute()).rejects.toThrow(/limit/);
  else if (mode === "invalid-later") await expect(execute()).rejects.toThrow("Invalid embedded attachment filename");
  else { await expect(execute()).rejects.toBe(reason); expect(injected).toBe(true); }
  expect(await readFuseFile(fs, "/work/payload.bin")).toEqual(mode === "slow" || mode === "short-io" ? new Uint8Array(150000).fill(7) : new Uint8Array([mode === "overwrite" ? 55 : 99]));
  expect(await readFuseDirectory(fs, "/scratch")).toEqual([]); expect(opened).toBe(closed); expect(pending).toBe(0); expect(peak).toBeLessThanOrEqual(4 * 1024 * 1024);
  if (limited !== fs) {
    // Retired staging must release its quota charge too.
    await writeFuseFile(limited, "/work/probe.bin", new Uint8Array(90000));
    await limited.destroy();
  }
});


it("extracts reused generated payload chunks without full-file I/O", async () => {
  const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch"); await mkdirFusePath(fs, "/work");
  const chunk = new Uint8Array(8192).fill(7); let produced = 0, writes = 0, pending = 0, peak = 0;
  async function* objects() {
    yield { objectNumber: 1, generationNumber: 0, value: cosDict({ Type: cosName("Catalog"), Pages: cosRef(2), AF: cosArray(Array.from({ length: 8 }, (_, i) => cosRef(i + 4))) }) };
    yield { objectNumber: 2, generationNumber: 0, value: cosDict({ Type: cosName("Pages"), Kids: cosArray([]), Count: cosNumber(0) }) };
    yield { objectNumber: 3, generationNumber: 0, value: cosDict({ Length: cosNumber(chunk.length * 8) }), stream: { length: chunk.length * 8, chunks: (async function* () { for (let i = 0; i < 8; i++) { produced++; yield chunk; } })() } };
    for (let i = 0; i < 8; i++) yield { objectNumber: i + 4, generationNumber: 0, value: cosDict({ F: cosString(`payload-${i}.bin`), EF: cosDict({ F: cosRef(3) }) }) };
  }
  const guarded = new Proxy(fs, { get(owner, key) {
    if (key === "readFile" || key === "writeFile") return () => { throw new Error("Whole-file attachment I/O forbidden"); };
    if (key === "write") return async (...nativeArgs: Parameters<NonNullable<FuseFileSystem["write"]>>) => { const size = nativeArgs[3].byteLength; writes += size; pending += size; peak = Math.max(peak, pending); try { await Promise.resolve(); return await owner.write!(...nativeArgs); } finally { pending -= size; } };
    const value = Reflect.get(owner, key); return typeof value === "function" ? value.bind(owner) : value;
  } });
  const args = createCommandArguments(["-", "unpack_files"]);
  const result = await createPdftkCommand().execute({ command: "pdftk", args: args.args, argumentValues: args, cwd: "/work", env: { TMPDIR: "/scratch" }, fs: guarded, signal: new AbortController().signal,
    stdin: serializeRetainedCosDocumentChunks({ rootRef: cosRef(1), objects: objects() }, { fs: guarded, directory: "/scratch" }), stdout: { async write() {} }, stderr: { async write(bytes) { throw new Error(new TextDecoder().decode(bytes)); } } });
  expect(result.exitCode).toBe(0); expect(produced).toBe(8); expect(writes).toBeGreaterThan(65536); expect(peak).toBeLessThanOrEqual(4 * 1024 * 1024); expect(pending).toBe(0);
  for (let i = 0; i < 8; i++) expect(await readFuseFile(fs, `/work/payload-${i}.bin`)).toEqual(new Uint8Array(65536).fill(7));
  expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
});
