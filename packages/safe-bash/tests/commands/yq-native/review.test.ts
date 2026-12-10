import { linkFusePath, readFuseDirectory, readFuseFile, readlinkFusePath, statFusePath, symlinkFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { lstat, readFile } from "node:fs/promises";
import test from "node:test";
import { createCommandArguments, FsError, type ByteSource } from "../../../src/contracts/index.js";
import { shellValueFromBytes } from "../../../src/contracts/value.js";
import { createMemoryFuseFileSystem } from "../../../src/fs/memory/index.js";
import { mikeYqCommands } from "safe-bash-command-yq/mike";
import { Shell } from "../../../src/shell/shell.js";
import { ShellLimitError } from "../../../src/shell/types.js";
import { native, nativeOptions, run } from "./helpers.js";

const expressions = [
  { query: "select(.a == 1)", input: 'a: "1"\n', stdout: 'a: "1"\n' },
  { query: ".a | length", input: "a: -123\n", stdout: "4\n" },
  { query: ".a = .missing", input: "a: 1\n", stdout: "a: 1\n" },
  { query: ".a + .b", input: "a: null\nb: 3\n", stdout: "3\n" },
] as const;

interface InPlaceRequest {
  readonly id: string;
  readonly args: readonly string[];
  readonly files: Readonly<Record<string, string>>;
  readonly symlinks?: Readonly<Record<string, string>>;
  readonly hardlinks?: Readonly<Record<string, string>>;
}

interface CapturedEntry {
  readonly type: "file" | "symlink";
  readonly mode: number;
  readonly nlink: number;
  readonly ino: number;
  readonly bytesHex?: string;
  readonly readlink?: string;
}

interface InPlaceCapture {
  readonly id: string;
  readonly status: number;
  readonly stdout: string;
  readonly stderr: string;
  readonly before: Readonly<Record<string, CapturedEntry>>;
  readonly after: Readonly<Record<string, CapturedEntry>>;
  readonly temporaryAfter: Readonly<Record<string, unknown>>;
}

const requestPath = new URL("./INPLACE_REQUEST.json", import.meta.url);
const evidencePath = new URL("./ORACLE_INPLACE_ROOT.json", import.meta.url);
for (const path of [requestPath, evidencePath]) {
  const stat = await lstat(path);
  assert.ok(stat.isFile() && stat.size <= 1024 * 1024, "review evidence must be bounded regular JSON");
}
const requestBytes = await readFile(requestPath);
const evidenceBytes = await readFile(evidencePath);
assert.equal(createHash("sha256").update(requestBytes).digest("hex"), "c2636c1bddbbf2f0df3aa3844f3b1ac85b52efea7bc0910cc55953ef2406112f");
assert.equal(createHash("sha256").update(evidenceBytes).digest("hex"), "ffb6e840b17b284c49f70c0e53e8c90ba1d39e8f3cb164e0aa785832d30f4fff");
const requests = (JSON.parse(requestBytes.toString()) as { cases: readonly InPlaceRequest[] }).cases;
const captures = (JSON.parse(evidenceBytes.toString()) as { cases: readonly InPlaceCapture[] }).cases;
assert.equal(requests.length, 14);
assert.equal(captures.length, 14);

for (const entry of expressions) {
  test(`review: pinned common expression ${entry.query}`, async () => {
    assert.deepEqual(await run([entry.query], entry.input), { status: 0, stdout: entry.stdout, stderr: "" });
  });
}

test("review: live pinned oracle confirms the four independent expression expectations", nativeOptions, async () => {
  for (const entry of expressions) assert.deepEqual(await native([entry.query], entry.input), {
    status: 0, stdout: entry.stdout, stderr: "",
  });
});

for (const request of requests) {
  test(`review: captured in-place target effects ${request.id}`, async context => {
    const expected = captures.find(entry => entry.id === request.id)!;
    assert.ok(expected);
    if (Object.keys(expected.temporaryAfter).length) context.diagnostic("Known staging-effect gap: native retained temporary entries; this case qualifies target effects only, not full in-place parity.");
    const fs = createMemoryFuseFileSystem();
    for (const [name, text] of Object.entries(request.files)) await writeFuseFile(fs, `/${name}`, Buffer.from(text), { mode: expected.before[name]!.mode });
    for (const [name, target] of Object.entries(request.symlinks ?? {})) await symlinkFusePath(fs, target, `/${name}`);
    for (const [name, target] of Object.entries(request.hardlinks ?? {})) await linkFusePath(fs, `/${target}`, `/${name}`);
    const before = new Map(await Promise.all(Object.keys(expected.before).map(async name => [name, await statFusePath(fs, `/${name}`, {followFinal:false})] as const)));
    // Retain the native capture; the documented atomic-staging contract now
    // refuses hardlinks and replaces the resolved symlink target's inode.
    const hardlink = request.id === "hardlink";
    assert.deepEqual(await run(request.args, "", { fs: fs }), hardlink
      ? { status: 1, stdout: "", stderr: "Error: in-place update requires a singly linked regular file\n" }
      : { status: expected.status, stdout: expected.stdout, stderr: expected.stderr });
    const afterEntries = hardlink ? expected.before : expected.after;
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => Buffer.from(entry.name).toString("utf8")).sort(), Object.keys(afterEntries).sort());
    for (const [name, entry] of Object.entries(afterEntries)) {
      const actual = await statFusePath(fs, `/${name}`, {followFinal:false});
      assert.equal(actual.type, entry.type, name);
      assert.equal(actual.nlink, BigInt(entry.nlink), name);
      const retainedIdentity = request.id === "symlink" && entry.type === "file" ? false : entry.ino === expected.before[name]!.ino;
      assert.equal(actual.ino === before.get(name)!.ino, retainedIdentity, `${name}: retained versus replaced identity`);
      if (entry.type === "file") {
        assert.equal(actual.mode! & 0o7777, entry.mode & 0o7777, name);
        assert.equal(Buffer.from(await readFuseFile(fs, `/${name}`)).toString("hex"), entry.bytesHex, name);
      } else {
        assert.equal(await readlinkFusePath(fs, `/${name}`), entry.readlink, name);
        assert.equal(actual.mode, before.get(name)!.mode, `${name}: unchanged virtual symlink mode`);
      }
    }
  });
}

test("review: invalid raw expression bytes are refused before stdin acquisition", async () => {
  const argumentValues = createCommandArguments([shellValueFromBytes(Uint8Array.of(255))]);
  const stdin: ByteSource = { [Symbol.asyncIterator]() { throw new Error("invalid argv must not acquire input"); } };
  assert.deepEqual(await run(argumentValues.args, "", { argumentValues, stdin }), {
    status: 1, stdout: "", stderr: "Error: yq filename/expression bytes must be valid UTF-8\n",
  });
});

test("review: in-place output-limit refusal preserves the original and leaves no staging entry", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input.yaml", Buffer.from("a: 1\n"));
  const before = await statFusePath(fs, "/input.yaml");
  assert.deepEqual(await run(["-i", '.a = "long value"', "/input.yaml"], "", { fs: fs }, { limits: { maxOutputBytes: 5 } }), {
    status: 1, stdout: "", stderr: "Error: yq limit exceeded: maxOutputBytes\n",
  });
  assert.equal((await statFusePath(fs, "/input.yaml")).ino, before.ino);
  assert.equal(Buffer.from(await readFuseFile(fs, "/input.yaml")).toString(), "a: 1\n");
  assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => Buffer.from(entry.name).toString("utf8")), ["input.yaml"]);
});

for (const scenario of [
  { name: "tiny Shell budget rejects staging", limit: 2, prefix: "", suffix: "", fails: true, published: false },
  { name: "prior stdout shares staging budget", limit: 6, prefix: "review-stdout xx; ", suffix: "", fails: true, published: false },
  { name: "prior stdout and staging fit their exact combined budget", limit: 7, prefix: "review-stdout xx; ", suffix: "", fails: false, published: true },
  { name: "atomic publication consumes exactly one five-byte staging write", limit: 5, prefix: "", suffix: "", fails: false, published: true },
  { name: "published staging consumes the later stdout budget", limit: 5, prefix: "", suffix: "; review-stdout x", fails: true, published: true },
] as const) {
  test(`review: ${scenario.name}`, async context => {
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/input.yaml", Buffer.from("a: 1\n"), { mode: 0o640 });
    const original = await statFusePath(fs, "/input.yaml");
    const shell = new Shell({ fs: fs, limits: { maxOutputBytes: scenario.limit } });
    context.after(() => shell.dispose());
    shell.use(mikeYqCommands({ replace: true }));
    shell.register({ name: "review-stdout", async execute(command) {
      await command.stdout.write(Buffer.from(command.args[0]!));
      return { exitCode: 0 };
    } });
    const script = `${scenario.prefix}yq -i '.a = 2' /input.yaml${scenario.suffix}`;
    const outcome = await shell.exec(script).then(
      result => ({ exitCode: result.exitCode, stdout: result.stdout, stderr: result.stderr }),
      error => {
        assert.ok(error instanceof ShellLimitError);
        return { limit: error.limit };
      },
    );
    const after = await statFusePath(fs, "/input.yaml");
    assert.deepEqual({
      outcome,
      bytes: Buffer.from(await readFuseFile(fs, "/input.yaml")).toString(),
      mode: after.mode! & 0o7777,
      retainedIdentity: after.ino === original.ino,
      entries: (await readFuseDirectory(fs, "/")).map(entry => Buffer.from(entry.name).toString("utf8")),
    }, {
      outcome: scenario.fails ? { limit: "maxOutputBytes" } : { exitCode: 0, stdout: scenario.prefix ? "xx" : "", stderr: "" },
      bytes: scenario.published ? "a: 2\n" : "a: 1\n",
      mode: 0o640,
      retainedIdentity: !scenario.published,
      entries: ["input.yaml"],
    });
  });
}

for (const code of ["EXDEV", "EIO", "ENOENT"] as const) {
  test(`review: failed ${code} atomic publication never falls back to a pathname write`, async () => {
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/input.yaml", Buffer.from("a: 1\n"), { mode: 0o640 });
    const original = await statFusePath(fs, "/input.yaml");
    const native = fs;
    let publications = 0, writes = 0, renames = 0;
    native.publish = async () => { publications++; throw new FsError(code, { message: "publication refused" }); };
    native.write = async () => { writes++; throw new Error("unexpected direct write"); };
    native.rename = async () => { renames++; throw new Error("unexpected rename"); };
    assert.deepEqual(await run(["-i", ".a = 2", "/input.yaml"], "", { fs: fs }), {
      status: 1, stdout: "", stderr: `Error: ${code}: publication refused\n`,
    });
    assert.equal(publications, 1);
    assert.equal(writes, 0);
    assert.equal(renames, 0);
    assert.equal((await statFusePath(fs, "/input.yaml")).ino, original.ino);
    assert.equal(Buffer.from(await readFuseFile(fs, "/input.yaml")).toString(), "a: 1\n");
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => Buffer.from(entry.name).toString("utf8")), ["input.yaml"]);
  });
}

test("review: ordinary Shell stdout is not double charged by yq family accounting", async context => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input.yaml", Buffer.from("a: 1\n"));
  const shell = new Shell({ fs: fs, limits: { maxOutputBytes: 5 } });
  context.after(() => shell.dispose());
  shell.use(mikeYqCommands({ replace: true }));
  const result = await shell.exec("yq . /input.yaml");
  assert.equal(result.exitCode, 0);
  assert.equal(result.stdout, "a: 1\n");
  assert.equal(result.stderr, "");
});

test("diagnostic flags report actual selected nodes and keep verbose output on stderr", async () => {
  const input = 'changed: &ChangedAnchor "ChangedMarker"\n';
  for (const flag of ["-v", "--verbose"]) {
    const result = await run([flag, ".changed"], input);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout, "ChangedMarker\n");
    assert.ok(result.stderr.includes("level=DEBUG"));
    assert.ok(result.stderr.includes(".changed"));
    assert.ok(result.stderr.includes("ChangedMarker"));
    assert.ok(!result.stderr.includes("/home/runner/work/yq"));
  }
  assert.deepEqual(await run(["--debug-node-info", ".changed"], input), {
    status: 0, stderr: "",
    stdout: "kind: ScalarNode\nstyle: DoubleQuotedStyle\nanchor: ChangedAnchor\ntag: '!!str'\nvalue: ChangedMarker\nline: 1\ncolumn: 10\n\n",
  });
  assert.deepEqual(await run(["--verbose=false", "--debug-node-info=false", ".changed"], input), { status: 0, stdout: "ChangedMarker\n", stderr: "" });
});

test("node diagnostics retain collection style and original multi-document locations", async () => {
  const input = 'first: unused\n---\nchanged: &ListAnchor [one, two]\n';
  const result = await run(["eval-all", "--debug-node-info", ".changed | select(. != null)"], input);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout, "kind: SequenceNode\nstyle: FlowStyle\nanchor: ListAnchor\ntag: '!!seq'\nvalue: ''\nline: 3\ncolumn: 10\n\n");
  const computed = await run(["-n", "--debug-node-info", '"fresh"']);
  assert.equal(computed.status, 0, computed.stderr);
  assert.ok(computed.stdout.includes("value: fresh\nline: 0\ncolumn: 0\n"));
});

test("diagnostics obey node/output quotas and await owned stderr writes", async () => {
  for (const flag of ["--debug-node-info", "--verbose"]) {
    for (const limits of [{ maxOutputBytes: 10 }, { maxNodes: 10 }]) {
      const result = await run([flag, ".changed"], 'changed: "Marker"\n', {}, { limits });
      assert.equal(result.status, 1);
      assert.ok(result.stderr.includes("limit exceeded"), result.stderr);
    }
  }
  let complete = false;
  const result = await run(["--verbose", ".changed"], "changed: Marker\n", {
    stderr: { async write() { await Promise.resolve(); complete = true; } },
    stdout: { async write() { assert.equal(complete, true); } },
  });
  assert.equal(result.status, 0);
});

test("Shell diagnostic flags read virtual files and remain local to the invocation", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/changed.yaml", Buffer.from('changed: &ChangedAnchor "ChangedMarker"\n'));
  const shell = new Shell({ fs: fs }).use(mikeYqCommands());
  try {
    const selected = await shell.exec("yq -v .changed /changed.yaml");
    assert.equal(selected.exitCode, 0, selected.stderr);
    assert.equal(selected.stdout, "ChangedMarker\n");
    assert.ok(selected.stderr.includes("Parsed /changed.yaml"));
    const debug = await shell.exec("yq --debug-node-info .changed /changed.yaml");
    assert.equal(debug.exitCode, 0, debug.stderr);
    assert.ok(debug.stdout.includes("anchor: ChangedAnchor\n"));
    const plain = await shell.exec("yq .changed /changed.yaml");
    assert.equal(plain.stdout, "ChangedMarker\n");
    assert.equal(plain.stderr, "");
  } finally { await shell.dispose(); }
});
