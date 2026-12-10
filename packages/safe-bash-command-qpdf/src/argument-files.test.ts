import { mkdirFusePath, readFuseDirectory, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import type {FuseFileSystem} from "@poe-code/safe-fs/contracts";
import assert from "node:assert/strict";
import { it } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createCommandArguments } from "safe-bash-contracts";
import { createQpdfCommand } from "./index.js";

for (const mode of ["lines", "input-limit", "expanded-limit", "cancel", "missing", "nested", "read"]) it(`reads argument files through retained ranges (${mode})`, async () => {
  const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch");
  const doc = PdfDocument.create(); doc.addPage(); const pdf = doc.save(); await writeFuseFile(fs, "/é.pdf", pdf);
  const text = mode === "nested" ? "@nested\n" : `${"\n".repeat(16383)}é.pdf\r\n\n--show-npages\r\n`;
  const encoded = new TextEncoder().encode(text); if (mode !== "missing") await writeFuseFile(fs, "/args", encoded);
  let reads = 0, closes = 0, largest = 0; const controller = new AbortController(), reason = new Error("cancel argument read");
  const paths = new Map<unknown,string>(), observed = new Set<unknown>();
  const guarded = new Proxy(fs, { get(owner, key) {
    if (key === "readFile" || key === "writeFile") return () => { throw new Error("whole-file argument I/O forbidden"); };
    if (key === "lookup") return async (...args: Parameters<FuseFileSystem["lookup"]>) => { const entry=await fs.lookup(...args); paths.set(entry.ino,"/"+new TextDecoder().decode(args[1])); return entry; };
if (key === "open") return async (...args: Parameters<FuseFileSystem["open"]>) => { const handle=await fs.open(...args); const path=paths.get(args[0]); if (path === "/args") { observed.add(handle);  } return handle; };
if (key === "read") return async (...args: Parameters<FuseFileSystem["read"]>) => { if(observed.has(args[1])) { const path=paths.get(args[0]); void path; reads++; if(mode === "read") throw new Error("broken range read"); largest=Math.max(largest,args[3]); if(mode === "cancel") controller.abort(reason); } return fs.read(...args); };
if (key === "release") return async (...args: Parameters<FuseFileSystem["release"]>) => { if(observed.delete(args[1])) { closes++; } await fs.release(...args); };
    const value = Reflect.get(owner, key); return typeof value === "function" ? value.bind(owner) : value;
  } });
  const carrier = createCommandArguments(["@args"]), stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
  const run = async () => createQpdfCommand({ limits: mode === "input-limit" ? { maxInputBytes: encoded.length - 1 } : mode === "expanded-limit" ? { maxArgumentBytes: 10 } : {} }).execute({ command: "qpdf", args: carrier.args, argumentValues: carrier, cwd: "/", env: { TMPDIR: "/scratch" }, fs: guarded, signal: controller.signal,
    stdin: (async function* (): AsyncGenerator<Uint8Array> {})(), stdout: { async write(bytes) { stdout.push(bytes.slice()); } }, stderr: { async write(bytes) { stderr.push(bytes.slice()); } } });
  if (mode === "cancel") await assert.rejects(run, error => error === reason);
  else if (mode.endsWith("limit")) await assert.rejects(run, /byte limit exceeded/i);
  else { const result = await run(); assert.equal(result.exitCode, mode === "lines" ? 0 : 2); if (mode === "lines") assert.equal(Buffer.concat(stdout).toString(), "1\n"); else assert.match(Buffer.concat(stderr).toString(), (mode === "missing" || mode === "read") ? /cannot open args/ : /@nested/); }
  if (mode === "input-limit") assert.equal(reads, 0);
  assert.ok(largest <= 16384); assert.equal(closes, mode === "missing" ? 0 : 1); assert.deepEqual(await readFuseDirectory(fs, "/scratch"), []);
});
