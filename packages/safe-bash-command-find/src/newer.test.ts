import { readFuseDirectory, setattrFusePath, statFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { toByteSource, type FuseStat } from "safe-bash-contracts";
import type { FuseFileSystem } from "@poe-code/safe-fs/runtime-core";
import { createFindCommand } from "./index.js";

async function run(fs: FuseFileSystem, args: string[], env: Record<string, string> = {}) {
  let stdout = "", stderr = "";
  const result = await createFindCommand().execute({
    command: "find", args, cwd: "/", env, fs: fs,
    signal: new AbortController().signal, stdin: toByteSource(""),
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  });
  return { ...result, stdout, stderr };
}

async function mockMetadata(context: TestContext, fs: ReturnType<typeof createMemoryFuseFileSystem>, names: string[], inspect: (path: string) => Promise<FuseStat>) {
  for (const name of names) await writeFuseFile(fs, `/${name}`, new Uint8Array());
  const core = fs, lookup = core.lookup.bind(core);
  context.mock.method(core, "lookup", async (...args: Parameters<typeof core.lookup>) => {
    const entry = await lookup(...args);
    const name = new TextDecoder().decode(args[1]);
    return { ...entry, attr: await inspect(`/${name}`) };
  });
}

const fields = { a: "atimeNs", c: "ctimeNs", m: "mtimeNs", B: "birthtimeNs" } as const;
for (const [predicate, field] of [["-anewer", "atimeNs"], ["-cnewer", "ctimeNs"]] as const) {
  test(`find ${predicate} compares candidate time strictly to reference modification time`, async context => {
    const fs = createMemoryFuseFileSystem();
    const reference: FuseStat = { type: "file", size: 0n, mode: 0o644, atimeNs: 100n, ctimeNs: 200n, mtimeNs: 300n };
    await mockMetadata(context, fs, ["reference", "older", "equal", "newer"], async (path: string) => path === "/reference" ? reference : {
      ...reference, mtimeNs: 0n, [field]: reference.mtimeNs! + (path === "/older" ? -1n : path === "/newer" ? 1n : 0n),
    });
    assert.deepEqual(await run(fs, ["older", "equal", "newer", predicate, "reference"]),
      { exitCode: 0, stdout: "newer\n", stderr: "" });
  });
}

for (const [x, field] of Object.entries(fields)) {
  for (const [y, referenceField] of Object.entries(fields)) {
    test(`find -newer${x}${y} compares the selected timestamps strictly`, async context => {
      const fs = createMemoryFuseFileSystem();
      const reference: FuseStat = { type: "file", size: 0n, mode: 0o644, atimeNs: 100n, ctimeNs: 200n, mtimeNs: 300n, birthtimeNs: 400n };
      await mockMetadata(context, fs, ["reference", "older", "equal", "newer"], async (path: string) => path === "/reference" ? reference : {
        ...reference, [field]: reference[referenceField]! + (path === "/older" ? -1n : path === "/newer" ? 1n : 0n),
      });
      assert.deepEqual(await run(fs, ["older", "equal", "newer", `-newer${x}${y}`, "reference"]),
        { exitCode: 0, stdout: "newer\n", stderr: "" });
    });
  }
  test(`find -newer${x}t compares the selected timestamp to a date`, async context => {
    const fs = createMemoryFuseFileSystem();
    await mockMetadata(context, fs, ["reference", "older", "equal", "newer"], async (path: string) => ({
      type: "file", size: 0n, mode: 0o644, atimeNs: 0n, ctimeNs: 0n, mtimeNs: 0n, birthtimeNs: 0n,
      [field]: BigInt(Date.UTC(2020, 5, 1)) * 1_000_000n + (path === "/older" ? -1n : path === "/newer" ? 1n : 0n),
    }));
    assert.deepEqual(await run(fs, ["older", "equal", "newer", `-newer${x}t`, "2020-06-01"]),
      { exitCode: 0, stdout: "newer\n", stderr: "" });
  });
}

test("find snapshots a shared reference once for different timestamp fields", async context => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/candidate", new Uint8Array());
  await writeFuseFile(fs, "/reference", new Uint8Array());
  await setattrFusePath(fs, "/candidate", { atimeNs: BigInt(150) * 1_000_000n, mtimeNs: BigInt(150) * 1_000_000n });
  await setattrFusePath(fs, "/reference", { atimeNs: BigInt(100) * 1_000_000n, mtimeNs: BigInt(200) * 1_000_000n });
  const core = fs, lookup = core.lookup.bind(core);
  let reads = 0;
  context.mock.method(core, "lookup", async (...args: Parameters<typeof core.lookup>) => {
    if (new TextDecoder().decode(args[1]) === "reference") reads++;
    return lookup(...args);
  });
  assert.deepEqual(await run(fs, ["candidate", "-newerma", "reference", "!", "-newermm", "reference"]),
    { exitCode: 0, stdout: "candidate\n", stderr: "" });
  assert.equal(reads, 1);
});

for (const [date, timezone] of [["2020-06-01", "UTC"], ["2020-05-31 20:00:00", "EST5EDT"], ["2020-05-31 20:00:00", "America/New_York"],
  ["2020-06-01T02:00:00+02:00", "UTC"], ["@1590969600", "UTC"], ["1 day ago", "UTC"]]) {
  test(`find date comparison parses ${date} in ${timezone}`, async context => {
    context.mock.method(Date, "now", () => Date.UTC(2020, 5, 2));
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/file", new Uint8Array());
    await setattrFusePath(fs, "/file", { atimeNs: BigInt(0) * 1_000_000n, mtimeNs: BigInt(Date.UTC(2020, 5, 1) + 1) * 1_000_000n });
    assert.deepEqual(await run(fs, ["file", "-newermt", date!, "!", "-newermt", "@1590969600.001"], { TZ: timezone! }),
      { exitCode: 0, stdout: "file\n", stderr: "" });
  });
}

test("find date comparisons retain nanoseconds at a modern epoch", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/file", new Uint8Array());
  await setattrFusePath(fs, "/file", { mtimeNs: 1590969600000000001n });
  assert.deepEqual(await run(fs, ["file", "-newermt", "@1590969600", "!", "-newermt", "@1590969600.000000001"]),
    { exitCode: 0, stdout: "file\n", stderr: "" });
});

for (const args of [["-anewer"], ["-cnewer"], ["-anewer", "missing"], ["-cnewer", "missing"],
  ["-newermt"], ["-newermt", "not-a-date"], ["-newermt", "2020-02-30"],
  ["-newerma", "missing"], ["-newertm", "reference"], ["-newermx", "reference"]]) {
  test(`find validates ${args.join(" ")} before deleting`, async () => {
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/keep", new Uint8Array());
    const result = await run(fs, ["keep", "-delete", ...args]);
    assert.notEqual(result.exitCode, 0);
    assert.notEqual(result.stderr, "");
    assert.equal(result.stdout, "");
    assert.ok(await statFusePath(fs, "/keep", { followFinal: false }));
  });
}

test("find treats missing candidate birth time as false and rejects missing reference birth time", async context => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/file", new Uint8Array());
  const core = fs, lookup = core.lookup.bind(core);
  context.mock.method(core, "lookup", async (...args: Parameters<typeof core.lookup>) => {
    const entry = await lookup(...args);
    const { birthtimeNs: ignored, ...attr } = entry.attr;
    return { ...entry, attr };
  });
  assert.deepEqual(await run(fs, ["file", "-newerBt", "@0"]), { exitCode: 0, stdout: "", stderr: "" });
  const result = await run(fs, ["file", "-delete", "-newermB", "file"]);
  assert.notEqual(result.exitCode, 0);
  assert.ok(result.stderr.includes("birth time"));
  assert.equal(result.stdout, "");
  assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => ({ name: new TextDecoder().decode(entry.name), type: entry.type })), [{ name: "file", type: "file" }]);
});

for (const [predicate, field] of [["-atime", "atimeNs"], ["-ctime", "ctimeNs"]] as const) {
  test(`find ${predicate} uses day intervals and the selected timestamp`, async context => {
    const now = Date.UTC(2026, 10, 27);
    const day = 86_400_000;
    context.mock.method(Date, "now", () => now);
    const fs = createMemoryFuseFileSystem();
    await mockMetadata(context, fs, ["recent", "yesterday", "old"], async (path: string) => ({
      type: "file", size: 0n, mode: 0o644, mtimeNs: 0n, atimeNs: 0n, ctimeNs: 0n,
      [field]: BigInt(now - (path === "/recent" ? 0 : path === "/yesterday" ? 1.5 : 8.5) * day) * 1_000_000n,
    }));
    for (const [operand, expected] of [["0", "recent\n"], ["-1", "recent\n"], ["1", "yesterday\n"], ["+7", "old\n"], ["+30", ""]]) {
      assert.deepEqual(await run(fs, ["recent", "yesterday", "old", predicate, operand!]),
        { exitCode: 0, stdout: expected, stderr: "" });
    }
  });
}

for (const [predicate, field] of [["-anewer", "atimeNs"], ["-cnewer", "ctimeNs"]] as const) {
  test(`find ${predicate} compares strictly against reference modification time`, async context => {
    const fs = createMemoryFuseFileSystem();
    await mockMetadata(context, fs, ["reference", "older", "equal", "newer"], async (path: string) => path === "/reference"
      ? { type: "file", size: 0n, mode: 0o644, mtimeNs: 100n, atimeNs: 1000n, ctimeNs: 1000n }
      : { type: "file", size: 0n, mode: 0o644, mtimeNs: 1000n, atimeNs: 0n, ctimeNs: 0n,
        [field]: path === "/older" ? 99n : path === "/equal" ? 100n : 101n });
    assert.deepEqual(await run(fs, ["older", "equal", "newer", predicate, "reference"]),
      { exitCode: 0, stdout: "newer\n", stderr: "" });
  });
}

test("find access and change predicates support the cleanup sequence", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/a", new Uint8Array());
  for (const args of [["-atime", "0", "-name", "a"], ["-ctime", "0", "-name", "a"], ["-ctime", "-1", "-type", "f"]]) {
    assert.deepEqual(await run(fs, [".", ...args]), { exitCode: 0, stdout: "./a\n", stderr: "" });
  }
  await writeFuseFile(fs, "/old", new Uint8Array());
  await setattrFusePath(fs, "/old", { atimeNs: BigInt(Date.UTC(2001, 0, 1)) * 1_000_000n, mtimeNs: BigInt(Date.UTC(2001, 0, 1)) * 1_000_000n });
  for (const [predicate, expected] of [["-anewer", "./a\n"], ["-cnewer", "./a\n./old\n"]]) {
    assert.deepEqual(await run(fs, [".", "-type", "f", predicate!, "old"]),
      { exitCode: 0, stdout: expected, stderr: "" });
  }
});
