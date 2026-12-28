import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseFile, writeFuseFile, readFuseDirectory, statFusePath, setattrFusePath } from "@poe-code/safe-fs/runtime-core";
import { toByteSource } from "safe-bash-contracts";
import { createWgetCommand } from "./index.js";

// Recorded GNU Wget 1.21.4 expectations, replayed entirely in memory.
const serverTime = 1577836800000000000n;
const initialTime = 946684800000000000n;
const cases: {
  id: string; args: string[]; initial?: Record<string, string>;
  files: Record<string, string>; times: Record<string, bigint | null>; stdout?: string;
}[] = [
  { id: "plain", args: ["/modified"], files: { modified: "A" }, times: { modified: serverTime } },
  { id: "timestamping", args: ["-N", "/modified"], files: { modified: "A" }, times: { modified: serverTime } },
  { id: "recursive", args: ["-r", "-l", "1", "-nH", "/modified"], files: { modified: "A" }, times: { modified: serverTime } },
  { id: "requisites", args: ["-p", "-nH", "/modified"], files: { modified: "A" }, times: { modified: serverTime } },
  { id: "convert", args: ["-k", "/modified"], files: { modified: "A" }, times: { modified: serverTime } },
  { id: "mirror", args: ["-m", "-nH", "/modified"], files: { modified: "A" }, times: { modified: serverTime } },
  { id: "explicit-output", args: ["-O", "chosen", "/modified"], files: { chosen: "A" }, times: { chosen: serverTime } },
  { id: "numbered", args: ["/modified"], initial: { modified: "OLD" }, files: { modified: "OLD", "modified.1": "A" }, times: { modified: initialTime, "modified.1": serverTime } },
  { id: "resume", args: ["-c", "/resume"], initial: { resume: "abc" }, files: { resume: "abcdef" }, times: { resume: serverTime } },
  { id: "no-clobber", args: ["-nc", "/modified"], initial: { modified: "OLD" }, files: { modified: "OLD" }, times: { modified: initialTime } },
  { id: "missing", args: ["/missing"], files: { missing: "A" }, times: { missing: null } },
  { id: "invalid", args: ["/invalid"], files: { invalid: "A" }, times: { invalid: null } },
  { id: "stdout", args: ["-O", "-", "/modified"], files: {}, times: {}, stdout: "A" },
  { id: "spider", args: ["--spider", "/modified"], files: {}, times: {} },
  { id: "suggest", args: ["--content-disposition", "/suggest"], files: { "notes; final.txt": "A" }, times: { "notes; final.txt": serverTime } },
  { id: "suggest-utf8", args: ["--content-disposition", "/suggest-utf8"], files: { "café.txt": "A" }, times: { "café.txt": serverTime } },
];

for (const c of cases) for (const width of [1, 7, 65536]) test(`wget timestamps: ${c.id}, response width ${width}`, async () => {
  const fs = createMemoryFuseFileSystem();
  let live = 0, opened = 0, closed = 0;
  const out: Uint8Array[] = [];
  const before = BigInt(Date.now()) * 1_000_000n;
  try {
    for (const [name, value] of Object.entries(c.initial ?? {})) {
      await writeFuseFile(fs, "/" + name, Buffer.from(value));
      await setattrFusePath(fs, "/" + name, { mtimeNs: initialTime });
    }
    const command = createWgetCommand({ authorize: () => true, transport: async request => {
      opened++;
      const path = new URL(request.url).pathname;
      let bytes = Buffer.from(path === "/resume" ? "abcdef" : "A");
      let status = 200;
      const headers: [string, string][] = [];
      if (path !== "/missing" && path !== "/invalid") headers.push(["Last-Modified", "Wed, 01 Jan 2020 00:00:00 GMT"]);
      if (path === "/invalid") headers.push(["Last-Modified", "not-a-date"]);
      if (path === "/suggest") headers.push(["Content-Disposition", 'attachment; filename="notes; final.txt"']);
      if (path === "/suggest-utf8") headers.push(["Content-Disposition", "attachment; filename=plain.txt; filename*=UTF-8''caf%C3%A9.txt"]);
      const range = request.headers.find(([name]) => name.toLowerCase() === "range")?.[1];
      if (range && path === "/resume") {
        const start = Number(range.slice(6).split("-")[0]);
        bytes = bytes.subarray(start);
        status = 206;
        headers.push(["Content-Range", `bytes ${start}-5/6`]);
      }
      headers.push(["Content-Length", String(bytes.length)]);
      let disposed = false;
      return { status, statusText: "OK", headers,
        body: (async function* () {
          if (request.method !== "HEAD") for (let i = 0; i < bytes.length; i += width) yield bytes.subarray(i, i + width);
        })(),
        async dispose() { assert.equal(disposed, false); disposed = true; closed++; },
      };
    } });
    const result = await command.execute({ command: "wget", args: ["-q", "--no-config", "-t", "1", ...c.args.map(a => a.startsWith("/") ? "http://audit.test" + a : a)],
      fs, cwd: "/", env: {}, signal: new AbortController().signal, stdin: toByteSource(""),
      stdout: { async write(bytes) { out.push(bytes.slice()); } }, stderr: { async write() {} },
      memoryBudget: { reserve(n) {
        live += n;
        let freed = false;
        return () => { assert.equal(freed, false); freed = true; live -= n; };
      } },
    });
    assert.equal(result.exitCode, 0);
    assert.equal(Buffer.concat(out).toString(), c.stdout ?? "");
    const files: Record<string, string> = {};
    for (const entry of await readFuseDirectory(fs, "/")) {
      const name = new TextDecoder().decode(entry.name);
      files[name] = Buffer.from(await readFuseFile(fs, "/" + name)).toString();
    }
    assert.deepEqual(files, c.files);
    assert.equal(live, 0);
    assert.equal(opened, closed);
    for (const [name, expected] of Object.entries(c.times)) {
      const actual = (await statFusePath(fs, "/" + name)).mtimeNs;
      if (expected !== null) assert.equal(actual, expected, `${name}: retain server/unchanged timestamp`);
      else assert(actual !== undefined && actual >= before && actual <= BigInt(Date.now()) * 1_000_000n, `${name}: local timestamp without a usable header`);
    }
  } finally { await fs.destroy(); }
});
