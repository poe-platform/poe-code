import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile, statFusePath } from "@poe-code/safe-fs/runtime-core";
import { run, seed } from "./test-helpers.js";

for (const directory of [false, true]) {
  test(`filesystem ownership works without a chown hook for ${directory ? "directories" : "files"}`, async () => {
    const fs = await seed();
    const owners = new Map<bigint, { uid?: number; gid?: number }>();
    const changes: string[] = [];
    const host = { ...fs,
      async lookup(...args: Parameters<typeof fs.lookup>) {
        const entry = await fs.lookup(...args);
        return { ...entry, attr: { ...entry.attr, ...owners.get(entry.attr.ino!) } };
      },
      async getattr(...args: Parameters<typeof fs.getattr>) {
        const stat = await fs.getattr(...args);
        return { ...stat, ...owners.get(stat.ino!) };
      },
      async setattr(...args: Parameters<NonNullable<typeof fs.setattr>>) {
        const [ino, attrs] = args;
        const key = (await fs.getattr(ino, args[2])).ino!;
        if (attrs.uid !== undefined || attrs.gid !== undefined) {
          owners.set(key, { ...owners.get(key), ...(attrs.uid === undefined ? {} : { uid: attrs.uid }), ...(attrs.gid === undefined ? {} : { gid: attrs.gid }) });
          changes.push("ownership");
        }
        if (attrs.mode !== undefined) changes.push("mode");
        const { uid: ignoredUid, gid: ignoredGid, ...rest } = attrs;
        return { ...await fs.setattr!(ino, rest, args[2], args[3]), ...owners.get(key) };
      },
    };
    const args = directory ? ["-d", "-o42", "-g16", "target"] : ["-o42", "-g16", "source", "target"];
    assert.deepEqual(await run(args, host), { exitCode: 0, stdout: "", stderr: "" });
    const stat = await statFusePath(host, "/target");
    assert.equal(stat.uid, 42);
    assert.equal(stat.gid, 16);
    assert.equal(stat.mode! & 0o7777, 0o755);
    assert.deepEqual(changes, ["ownership", "mode"]);
    if (!directory) assert.deepEqual(await readFuseFile(host, "/target"), await readFuseFile(host, "/source"));
  });
}

test("filesystem ownership rejection is reported instead of claiming success", async () => {
  const fs = await seed();
  assert.deepEqual(await run(["-o42", "source", "target"], fs), {
    exitCode: 1, stdout: "", stderr: "install: cannot change ownership of 'target': Operation not supported\n",
  });
  assert.deepEqual(await readFuseFile(fs, "/target"), await readFuseFile(fs, "/source"));
  assert.equal((await statFusePath(fs, "/target")).uid, 0);
});

test("a backend that ignores ownership changes cannot report success", async () => {
  const fs = await seed();
  const host = { ...fs, async setattr(...args: Parameters<NonNullable<typeof fs.setattr>>) {
    const { uid: ignoredUid, gid: ignoredGid, ...rest } = args[1];
    return fs.setattr!(args[0], rest, args[2], args[3]);
  } };
  assert.deepEqual(await run(["-g16", "source", "target"], host), {
    exitCode: 1, stdout: "", stderr: "install: cannot change ownership of 'target': Operation not supported\n",
  });
  assert.equal((await statFusePath(fs, "/target")).gid, 0);
});

test("an existing directory with matching ownership needs no chown hook", async () => {
  const fs = await seed();
  assert.equal((await run(["-d", "target"], fs)).exitCode, 0);
  assert.deepEqual(await run(["-d", "-o0", "-g0", "target"], fs), { exitCode: 0, stdout: "", stderr: "" });
});

test("host-only capabilities still fail before creating a destination without hooks", async () => {
  for (const [option, message] of [
    ["-obuilder", "cannot resolve user 'builder': Operation not supported (account database unavailable)"],
    ["-gbuilders", "cannot resolve group 'builders': Operation not supported (account database unavailable)"],
    ["-s", "cannot strip files: Operation not supported (trusted strip hook unavailable)"],
    ["-Z", "cannot apply security context: Operation not supported (host profile unavailable)"],
  ]) {
    const fs = await seed();
    assert.deepEqual(await run([option!, "source", "target"], fs, {}, {}, false), {
      exitCode: 1, stdout: "", stderr: `install: ${message}\n`,
    });
    await assert.rejects(statFusePath(fs, "/target"), { code: "ENOENT" });
  }
});
