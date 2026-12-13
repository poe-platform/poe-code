import { mkdirFusePath, type FuseFileSystem, type FuseInode, writeFuseFile } from "@poe-code/safe-fs/runtime-core";


import assert from "node:assert/strict";
import { test } from "node:test";
import {
  Shell, createMemoryFuseFileSystem, createReadOnlyFuseFileSystem, createS3FuseFileSystem, MockS3Client,
  createWebDavFuseFileSystem, FsError, CommandRegistry, writeText, ShellLimitError, standardCommands,
} from "../../../../src/index.js";

import type { ShellOptions, ShellExecOptions } from "../../../../src/index.js";

async function fixture() {
  const memory = createMemoryFuseFileSystem();
  for (const directory of ["/work/target", "/one/target", "/two/target", "/work/rel/target"]) await mkdirFusePath(memory, directory, { recursive: true });
  const fs = memory;
  const paths = new Map<FuseInode, string>([[fs.root, "/"]]);
  const calls: string[] = [];
  const hooks: { lookup?: (path: string) => void; access?: (path: string) => void } = {};
  const lookup = fs.lookup, access = fs.access;
  fs.lookup = async (parent, name, options) => {
    const path = `${paths.get(parent) === "/" ? "" : paths.get(parent)}/${new TextDecoder().decode(name)}`;
    calls.push(`lookup:${path}`);
    if (path !== "/work") hooks.lookup?.(path);
    const entry = await lookup(parent, name, options);
    paths.set(entry.ino, path);
    return entry;
  };
  fs.access = async (ino, mode, options) => {
    const path = paths.get(ino)!;
    calls.push(`access:${mode}:${path}`);
    hooks.access?.(path);
    return access(ino, mode, options);
  };
  return { fs, memory, calls, hooks };
}

async function execute(fs: FuseFileSystem, script: string, options: Partial<ShellOptions> = {}, exec: ShellExecOptions = {}) {
  const shell = new Shell({ fs, cwd: "/work", env: { HOME: "/", PATH: "", OLDPWD: "/" }, limits: { maxCdPathBytes: 65536, maxCdPathComponents: 4096, maxCdProbes: 4097, maxCdWork: 8388608, maxDirectoryDiagnosticBytes: 65792 }, ...options }).use(standardCommands());
  try { return await shell.exec(script, exec); } finally { await shell.dispose(); }
}

for (const [cdpath, expected, printed] of [
  ["/one:/two", "/one/target", true], ["/two:/one", "/two/target", true],
  [":/one", "/work/target", false], ["/absent::/one", "/work/target", false],
  ["/absent:", "/work/target", false], ["", "/work/target", false],
  ["/absent", "/work/target", false], ["rel", "/work/rel/target", true],
] as const) test(`ordered search ${JSON.stringify(cdpath)}`, async () => {
  const { fs } = await fixture();
  const result = await execute(fs, `CDPATH='${cdpath}'; cd target; pwd`);
  assert.equal(result.exitCode, 0);
  assert.equal(result.stdout, `${printed ? expected + "\n" : ""}${expected}\n`);
  assert.equal(result.stderr, "");
});

for (const operand of ["/one/target", "./target", "../one/target", ".", "..", ""]) test(`oversized CDPATH bypass ${JSON.stringify(operand)}`, async () => {
  const { fs } = await fixture();
  const result = await execute(fs, `cd '${operand}'`, { env: { CDPATH: "x".repeat(129) }, limits: { maxCdPathBytes: 128 } });
  assert.equal(result.exitCode, operand === "" ? 1 : 0);
  assert.equal(result.stdout, "");
  assert.equal(result.stderr, operand === "" ? "shell: line 1: cd: null directory\n" : "");
});

test("relative HOME and relative OLDPWD each print exactly once", async () => {
  for (const script of ["HOME=target; cd", "OLDPWD=target; cd -"]) {
    const { fs } = await fixture();
    const result = await execute(fs, `CDPATH=/one; ${script}`);
    assert.equal(result.stdout, "/one/target\n");
    assert.equal(result.exitCode, 0);
  }
});

for (const code of ["ENOENT", "ENOTDIR", "EACCES", "EPERM", "ELOOP", "ENOTSUP", "EIO", "ECANCELED"] as const) {
  test(`typed search failure ${code}`, async () => {
    const { fs, calls, hooks } = await fixture();
    hooks.lookup = path => { if (path === "/one/target") throw new FsError(code, { path }); };
    const result = await execute(fs, "CDPATH=/one:/two; cd target");
    const miss = ["ENOENT", "ENOTDIR", "EACCES"].includes(code);
    assert.equal(result.exitCode, miss ? 0 : 1);
    assert.deepEqual(calls, [
      "lookup:/work", "lookup:/one", "lookup:/one/target",
      ...(miss ? [
        "lookup:/two", "lookup:/two/target",
        "lookup:/two", "lookup:/two/target", "access:1:/two/target",
        "lookup:/two", "lookup:/two/target",
      ] : []),
    ]);
  });
}

test("duck-typed errno is fatal, not a lookup miss", async () => {
  const { fs, calls, hooks } = await fixture();
  hooks.lookup = () => { throw Object.assign(new Error("not typed"), { code: "ENOENT" }); };
  const result = await execute(fs, "CDPATH=/one:/two; cd target");
  assert.equal(result.exitCode, 1);
  assert.equal(calls.filter(call => call.startsWith("lookup:") && call !== "lookup:/work").length, 1);
});

test("non-directory skips access and fallback error determines diagnostic", async () => {
  const { fs, memory, calls } = await fixture();
  await writeFuseFile(memory, "/one/problem", new TextEncoder().encode("file"));
  calls.length = 0;
  const result = await execute(fs, "CDPATH=/one; cd problem");
  assert.equal(result.exitCode, 1);
  assert.deepEqual(calls.filter(call => call.endsWith("/problem")), ["lookup:/one/problem", "lookup:/work/problem"]);
  assert.match(result.stderr, /cd: problem: No such file or directory/);
});

test("empty duplicate components and equivalent final fallback are fresh", async () => {
  const { fs, calls, hooks } = await fixture();
  let seen = 0;
  hooks.lookup = path => {
    if (path === "/work/target" && ++seen <= 2) throw new FsError("ENOENT", { path });
  };
  const result = await execute(fs, "CDPATH=:; cd target");
  assert.equal(result.exitCode, 0);
  assert.equal(result.stdout, "");
  assert.equal(seen, 5);
  assert.deepEqual(calls, [
    "lookup:/work",
    "lookup:/work", "lookup:/work/target",
    "lookup:/work", "lookup:/work/target",
    "lookup:/work", "lookup:/work/target",
    "lookup:/work", "lookup:/work/target", "access:1:/work/target",
    "lookup:/work", "lookup:/work/target",
  ]);
});

test("delegated X_OK denial precedes checked state writes", async () => {
  const { fs, hooks } = await fixture();
  hooks.access = path => { if (path === "/one/target") throw new FsError("EACCES", { path }); };
  const result = await execute(fs, 'cd /one/target; pwd; printf "%s|%s" "$PWD" "$OLDPWD"');
  assert.equal(result.stdout, "/work\n/work|/");
  assert.match(result.stderr, /Permission denied/);
});

for (const variable of ["OLDPWD", "PWD"] as const) test(`readonly ${variable} preserves directory change and CDPATH output`, async () => {
  const { fs } = await fixture();
  const result = await execute(fs, `readonly ${variable}; CDPATH=/one; cd target; pwd; printf '%s|%s' "$PWD" "$OLDPWD"`);
  assert.equal(result.stdout, variable === "OLDPWD" ? "/one/target\n/one/target\n/one/target|/" : "/one/target\n/one/target\n/work|/work");
  assert.match(result.stderr, /readonly variable/);
});

for (const pipe of [false, true]) test(`subshell/pipeline cwd isolation ${pipe}`, async () => {
  const { fs } = await fixture();
  const result = await execute(fs, pipe ? "CDPATH=/one; cd target | true; pwd" : "CDPATH=/one; (cd target; pwd); pwd");
  assert.equal(result.stdout, pipe ? "/work\n" : "/one/target\n/one/target\n/work\n");
});

test("successful cd publishes directory bindings while restoring CDPATH", async () => {
  const { fs } = await fixture();
  const result = await execute(fs, 'PWD=temporary OLDPWD=temporary CDPATH=/one cd target; pwd; printf "%s|%s|%s" "$PWD" "$OLDPWD" "${CDPATH-unset}"');
  assert.equal(result.stdout, "/one/target\n/one/target\n/one/target|temporary|unset");
});

test("host invoke cd leaves parent and getopts cursor unchanged", async () => {
  const { fs } = await fixture();
  const commands = new CommandRegistry([{ name: "host", async execute(context) {
    assert.ok(context.invoke);
    await context.invoke("cd", ["target"], { env: { CDPATH: "/two" } });
    await writeText(context.stdout, `${context.cwd}\n`);
    return { exitCode: 0 };
  } }]);
  const result = await execute(fs, 'getopts ab opt -ab; host; getopts ab opt -ab; printf "%s:%s:" "$opt" "$OPTIND"; pwd', { commands });
  assert.equal(result.stdout, "/two/target\n/work\nb:2:/work\n");
});

for (const broken of [false, true]) test(`awaited output failure does not roll back, EPIPE=${broken}`, async () => {
  const { fs } = await fixture();
  let first = true;
  const result = await execute(fs, 'CDPATH=/one; cd target; printf "%s:" "$?"; pwd', {}, { stdout: { async write() {
    if (first) { first = false; throw Object.assign(new Error("sink"), broken ? { code: "EPIPE" } : {}); }
  } } });
  assert.equal(result.stdout, `/one/target\n${broken ? 141 : 1}:/one/target\n`);
});

for (const reason of [false, 0, "", new FsError("ENOENT")]) test(`caller abort wins over lookup miss ${String(reason)}`, async () => {
  const { fs, hooks } = await fixture();
  const controller = new AbortController();
  hooks.access = () => { controller.abort(reason); throw new FsError("EACCES"); };
  await assert.rejects(execute(fs, "CDPATH=/one:/two; cd target", {}, { signal: controller.signal }), error => Object.is(error, reason));
});

test("scan yields to caller cancellation before any provider call", async () => {
  const { fs, calls } = await fixture();
  const controller = new AbortController();
  const pending = execute(fs, "cd target", { env: { CDPATH: "x".repeat(60_000) } }, { signal: controller.signal });
  setImmediate(() => controller.abort(false));
  await assert.rejects(pending, error => error === false);
  assert.deepEqual(calls, ["lookup:/work"]);
});

for (const [value, text] of [["x".repeat(129), "128 UTF-8 bytes"], [":".repeat(8), "8 components"], ["é".repeat(65), "128 UTF-8 bytes"]]) {
  test(`CDPATH preflight ${value!.length}/${text}`, async () => {
    const { fs, calls } = await fixture();
    const result = await execute(fs, "cd target", { env: { CDPATH: value! }, limits: { maxCdPathBytes: 128, maxCdPathComponents: 8 } });
    assert.equal(result.exitCode, 1);
    assert.match(result.stderr, /cd: CDPATH (byte|component) limit exceeded/);
    assert.deepEqual(calls, ["lookup:/work"]);
  });
}

test("configured slots still allow one fresh fallback probe", async () => {
  const { fs, calls, hooks } = await fixture();
  hooks.lookup = path => { if (path !== "/work") throw new FsError("ENOENT", { path }); };
  const result = await execute(fs, "cd target", { env: { CDPATH: ":::" }, limits: { maxCdPathComponents: 4, maxCdProbes: 5 } });
  assert.equal(result.exitCode, 1);
  assert.equal(calls.filter(call => call === "lookup:/work/target").length, 5);
});

test("raw path cap rejects before normalization can shorten it", async () => {
  const { fs, calls } = await fixture();
  const result = await execute(fs, "cd target", { env: { CDPATH: "/".repeat(128) }, limits: { maxCdPathBytes: 128 } });
  assert.equal(result.exitCode, 1);
  assert.match(result.stderr, /cd: path byte limit exceeded/);
  assert.deepEqual(calls, ["lookup:/work"]);
});

test("absolute target at the configured byte limit is admitted, next byte refused", async () => {
  for (const length of [1024, 1025]) {
    const { fs, memory, calls } = await fixture();
    const names = length - 8;
    const target = "/" + Array.from({ length: 8 }, (_, index) => "x".repeat(Math.floor(names / 8) + (index < names % 8 ? 1 : 0))).join("/");
    await mkdirFusePath(memory, target, { recursive: true });
    calls.length = 0;
    const result = await execute(fs, 'cd "$DEST"', { env: { DEST: target }, limits: { maxCdPathBytes: 1024 } });
    assert.equal(result.exitCode, length === 1024 ? 0 : 1);
    assert.equal(calls.filter(call => call === `lookup:${target}`).length, length === 1024 ? 3 : 0);
  }
});

test("local helper-work failure has ordinary status and leaves subsequent command usable", async () => {
  const { fs, calls, hooks } = await fixture();
  hooks.lookup = path => { if (path !== "/work") throw new FsError("ENOENT", { path }); };
  hooks.access = path => { assert.notEqual(path, `/work/${target}`, "missing candidate must not request access"); };
  const target = "x".repeat(32);
  const result = await execute(fs, 'cd "$DEST"; printf "%s" "$?"', { env: { DEST: target, CDPATH: ":".repeat(12) }, limits: { maxCdWork: 512 } });
  assert.equal(result.exitCode, 0);
  assert.equal(result.stdout, "1");
  assert.match(result.stderr, /cd: helper work limit exceeded/);
  assert.equal(calls.filter(call => call === `lookup:/work/${target}`).length, 3);
});

for (const script of ["unset HOME; cd", "unset OLDPWD; cd -", "cd one two"]) test(`argument/missing-variable precedence ${script}`, async () => {
  const { fs, calls } = await fixture();
  const result = await execute(fs, script, { env: { CDPATH: "x".repeat(129) }, limits: { maxCdPathBytes: 128 } });
  assert.equal(result.exitCode, 1);
  assert.doesNotMatch(result.stderr, /exceeds/);
  assert.deepEqual(calls, ["lookup:/work"]);
});

for (const size of [128, 129]) test(`diagnostic payload ASCII boundary ${size}`, async () => {
  const { fs, hooks } = await fixture();
  hooks.lookup = () => { throw new FsError("EIO", { message: "x".repeat(size - 20) }); };
  const result = await execute(fs, "cd target", { limits: { maxDirectoryDiagnosticBytes: 128 } });
  const payload = result.stderr.replace(/^shell: line 1: /, "").replace(/\n$/, "");
  const diagnostic = "EIO: " + "x".repeat(size - 20) + " '/work/target'";
  assert.equal(payload, size === 128 ? diagnostic : diagnostic.slice(0, 116) + " [truncated]");
});

test("multibyte diagnostic keeps scalar boundary and exact suffix", async () => {
  const { fs, hooks } = await fixture();
  hooks.lookup = () => { throw new FsError("EIO", { message: "a" + "😀".repeat(64) }); };
  const result = await execute(fs, "cd target", { limits: { maxDirectoryDiagnosticBytes: 128 } });
  const payload = result.stderr.replace(/^shell: line 1: /, "").replace(/\n$/, "");
  assert.equal(payload, "EIO: a" + "😀".repeat(27) + " [truncated]");
  assert.ok(Buffer.byteLength(payload) <= 128);
});

test("parent output budget remains authoritative for diagnostic writes", async () => {
  const { fs, hooks } = await fixture();
  hooks.lookup = () => { throw new FsError("EIO", { message: "x".repeat(256) }); };
  await assert.rejects(execute(fs, "cd target", { limits: { maxDirectoryDiagnosticBytes: 128, maxOutputBytes: 10 } }), error => error instanceof ShellLimitError && error.limit === "maxOutputBytes");
});

for (const adapter of ["memory", "readonly", "s3", "webdav"] as const) test(`public ${adapter} cd search and metadata-only delegation`, async () => {
  let backing: FuseFileSystem;
  const requests: string[] = [];
  if (adapter === "s3") backing = createS3FuseFileSystem({ bucket: "cd", transport: new MockS3Client({ buckets: ["cd"] }) });
  else if (adapter === "webdav") backing = createWebDavFuseFileSystem({ baseUrl: "https://cd.invalid/dav/", fetch: async (url, init) => {
    requests.push(`${init?.method}:${new Headers(init?.headers).get("depth")}:${new URL(url).pathname}`);
    const href = new URL(url).pathname;
    if (!new Set(["/dav", "/dav/work", "/dav/one", "/dav/one/target"]).has(href.replace(/\/$/, ""))) return new Response(null, { status: 404 });
    return new Response(`<d:multistatus xmlns:d="DAV:"><d:response><d:href>${href}</d:href><d:propstat><d:prop><d:resourcetype><d:collection/></d:resourcetype></d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response></d:multistatus>`, { status: 207 });
  } });
  else backing = createMemoryFuseFileSystem();
  if (adapter !== "webdav") { await mkdirFusePath(backing, "/work", { recursive: true }); await mkdirFusePath(backing, "/one/target", { recursive: true }); }
  if (adapter === "readonly") backing = createReadOnlyFuseFileSystem(backing);
  const fs = backing;
  try {
    const result = await execute(fs, "CDPATH=/absent:/one; cd target; pwd");
    assert.equal(result.exitCode, 0);
    assert.equal(result.stdout, "/one/target\n/one/target\n");
    assert.equal(result.stderr, "");
    assert.ok(requests.every(request => request.startsWith("PROPFIND:0:")));
    if (adapter === "webdav") {
      // Published lookup refreshes parent metadata before resolving each child.
      assert.deepEqual(requests, [
        "PROPFIND:0:/dav/", "PROPFIND:0:/dav/work",
        "PROPFIND:0:/dav/", "PROPFIND:0:/dav/absent",
        "PROPFIND:0:/dav/", "PROPFIND:0:/dav/one",
        "PROPFIND:0:/dav/one", "PROPFIND:0:/dav/one/target",
        "PROPFIND:0:/dav/", "PROPFIND:0:/dav/one",
        "PROPFIND:0:/dav/one", "PROPFIND:0:/dav/one/target",
        "PROPFIND:0:/dav/one/target",
        "PROPFIND:0:/dav/", "PROPFIND:0:/dav/one",
        "PROPFIND:0:/dav/one", "PROPFIND:0:/dav/one/target",
        "PROPFIND:0:/dav/", "PROPFIND:0:/dav/one",
        "PROPFIND:0:/dav/one", "PROPFIND:0:/dav/one/target",
      ]);
    }
  } finally { await fs.destroy(); }
});
