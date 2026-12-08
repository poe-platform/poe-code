import assert from "node:assert/strict";
import test from "node:test";
import { gunzipSync, gzipSync } from "node:zlib";
import { memory, run, wrap } from "./helpers.js";

const fixture = {
  files: { file: "WRONG root source must remain", "target/file": "RIGHT selected source" },
  directories: ["target/inner"], links: { jump: "target/inner" },
};

for (const mode of ["-c", "-k"]) test(`gzip ${mode} pins source across a transient ancestor swap`, async () => {
  const fs = await memory({ files: { "sub/a": "ordinary", "private/a": "topsecret" } });
  const swap = async <T>(read: () => Promise<T>): Promise<T> => {
    await fs.rename("/work/sub", "/work/held");
    await fs.symlink("/work/private", "/work/sub");
    try { return await read(); }
    finally { await fs.rm("/work/sub"); await fs.rename("/work/held", "/work/sub"); }
  };
  let closed = 0;
  const wrapped = wrap(fs, {
    read: (...args) => swap(() => fs.fuse!.read(...args)),
    async release(...args) { closed++; await fs.fuse!.release(...args); },
  });
  const actual = await run("gzip", [mode, "sub/a"], "", {}, { fs: wrapped });
  assert.equal(actual.exitCode, 0, actual.stderr.toString());
  const compressed = mode === "-c" ? actual.stdout : await fs.readFile("/work/sub/a.gz");
  assert.equal(gunzipSync(compressed).toString(), "ordinary");
  assert.equal(closed, 1);
  assert.equal(Buffer.from(await fs.readFile("/work/sub/a")).toString(), "ordinary");
});

for (const mode of ["-c", "-k"]) test(`gzip ${mode} rejects a different file opened after preflight`, async () => {
  const fs = await memory({ files: { "sub/a": "ordinary", "private/a": "topsecret" } });
  let reads = 0;
  let closes = 0;
  const wrapped = wrap(fs, {
    async lookup(...args) {
      const entry = await fs.fuse!.lookup(...args);
      if (new TextDecoder().decode(args[1]) === 'a' && ++closes === 2) {
        await fs.rm('/work/sub/a');
        await fs.writeFile('/work/sub/a', Buffer.from('replacement'));
        await fs.fuse!.forget(entry.ino, 1);
        return fs.fuse!.lookup(...args);
      }
      return entry;
    },
    async read(...args) { reads++; return fs.fuse!.read(...args); },
  });
  const actual = await run("gzip", [mode, "sub/a"], "", {}, { fs: wrapped });
  assert.equal(actual.exitCode, 1);
  assert.equal(reads, 0);
  assert.ok(closes >= 2);
  assert.equal(actual.stdout.length, 0);
  await assert.rejects(fs.lstat("/work/sub/a.gz"), { code: "ENOENT" });
  assert.deepEqual((await fs.readdir("/work/sub")).map(entry => entry.name), ["a"]);
});

test("gzip refuses a backend without retained reads before acquiring source or output", async () => {
  const fs = await memory({ files: { a: "ordinary" } });
  const wrapped = wrap(fs, {
    async open() { throw Object.assign(new Error('native retained reads unavailable'), { code: 'ENOTSUP' }); },
    async publish(_parent, _name, source) { for await (const chunk of source) { void chunk; } assert.fail('unsupported source published'); },
  });
  for (const mode of ["-c", "-k"]) {
    const actual = await run("gzip", [mode, "a"], "", {}, { fs: wrapped });
    assert.equal(actual.exitCode, 1);
    assert.equal(actual.stdout.length, 0);
  }
});

test("gzip stdin-output path follows symlink before dot-dot with canonical traversal", async () => {
  const actual = await run("gzip", ["-cn", "jump/../file"], "", fixture);
  assert.equal(actual.exitCode, 0, actual.stderr.toString());
  assert.equal(gunzipSync(actual.stdout).toString(), fixture.files["target/file"]);
});

for (const keep of [false, true]) test(`gzip path resolution publishes beside real source, keep=${keep}`, async () => {
  const args = [keep ? "-kn" : "-n", "jump/../file"];
  const actual = await run("gzip", args, "", fixture);
  assert.equal(actual.exitCode, 0, actual.stderr.toString());
  await assert.rejects(actual.fs.lstat("/work/file.gz"), { code: "ENOENT" });
  if (keep) assert.equal(Buffer.from(await actual.fs.readFile("/work/target/file")).toString(), fixture.files["target/file"]);
  else await assert.rejects(actual.fs.lstat("/work/target/file"), { code: "ENOENT" });
  assert.deepEqual((await actual.fs.readdir("/work/target")).map(entry => entry.name).sort(), keep ? ["file", "file.gz", "inner"] : ["file.gz", "inner"]);
});

test("gunzip dot-dot path never truncates the lexical sibling", async () => {
  const data = { files: { "file.gz": gzipSync("WRONG"), file: "PROTECTED", "target/file.gz": gzipSync("RIGHT") }, directories: fixture.directories, links: fixture.links };
  const actual = await run("gunzip", ["-f", "jump/../file.gz"], "", data);
  assert.equal(actual.exitCode, 0, actual.stderr.toString());
  assert.equal(Buffer.from(await actual.fs.readFile("/work/file")).toString(), "PROTECTED");
  await assert.rejects(actual.fs.lstat("/work/target/file.gz"), { code: "ENOENT" });
});

test("canonical output overlap through dot-dot aliases is rejected before edits", async () => {
  const data = { ...fixture, files: { ...fixture.files, "target/file.gz": "preexisting" } };
  const result = await run("gzip", ["-f", "jump/../file", "target/file.gz"], "", data);
  assert.notEqual(result.exitCode, 0);
  for (const [name, value] of Object.entries(data.files)) assert.equal(Buffer.from(await result.fs.readFile(`/work/${name}`)).toString(), value);
});
