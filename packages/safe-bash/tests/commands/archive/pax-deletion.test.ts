import { writeFuseFile, statFusePath, readFuseDirectory, readFuseFile, readlinkFusePath } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "../../../src/index.js";
import { archive, checksum, direct, fixture, header, member, record, source } from "./helpers.js";

const data = Uint8Array.from({ length: 517 }, (_, index) => (index * 43 + 11) % 256);
const createdAtime = 1_600_000_006_250;
const createdMtime = 1_600_000_007_125;
const globalTime = 1_700_000_100.25;
const localTime = 1_700_000_200.5;
const records = (...pairs: [string, string][]) => Buffer.concat(pairs.map(([key, value]) => record(key, value)));
const extended = (type: "x" | "g", ...pairs: [string, string][]) => member("metadata", records(...pairs), type);

async function observed() {
  const fs = createMemoryFuseFileSystem();
  const native = fs, publish = native.publish!, mkdir = native.mkdir!, setattr = native.setattr!;
  const calls: { path: string; atime: number; mtime: number }[] = [];
  native.publish = async (parent, name, source, options) => {
    const entry = await publish(parent, name, source, { atimeNs: BigInt(createdAtime) * 1_000_000n, mtimeNs: BigInt(createdMtime) * 1_000_000n, ...options });
    if (options.atimeNs !== undefined || options.mtimeNs !== undefined)
      calls.push({ path: `${new TextDecoder().decode((await native.getpath!(parent)).bytes())}/${new TextDecoder().decode(name)}`, atime: Number(entry.attr.atimeNs! / 1_000_000n), mtime: Number(entry.attr.mtimeNs! / 1_000_000n) });
    return entry;
  };
  native.mkdir = async (...args) => {
    const entry = await mkdir(...args);
    const attr = await setattr(entry.ino, { atimeNs: BigInt(createdAtime) * 1_000_000n, mtimeNs: BigInt(createdMtime) * 1_000_000n });
    return { ...entry, attr };
  };
  native.setattr = async (...args) => {
    const attr = await setattr(...args);
    if (args[1].atimeNs !== undefined || args[1].mtimeNs !== undefined)
      calls.push({ path: new TextDecoder().decode((await native.getpath!(args[0])).bytes()), atime: Number(attr.atimeNs! / 1_000_000n), mtime: Number(attr.mtimeNs! / 1_000_000n) });
    return attr;
  };
  return { ...await fixture({}, fs), calls };
}

async function rejected(bytes: Uint8Array, diagnostic: RegExp, extra: string[] = [], modes = ["-tf", "-xf"]) {
  for (const mode of modes) {
    const { fs, shell } = await fixture();
    try {
      await writeFuseFile(fs, "/out/keep", Buffer.from("sentinel"));
      const before = await statFusePath(fs, "/out/keep");
      const result = await direct([mode, "-", "-C", "/out", ...extra], fs, { stdin: source(bytes) });
      assert.notEqual(result.exitCode, 0);
      assert.match(result.stderr, diagnostic);
      assert.deepEqual(await statFusePath(fs, "/out/keep"), before);
      assert.deepEqual((await readFuseDirectory(fs, "/out")).map(entry => new TextDecoder().decode(entry.name)), ["keep"]);
      assert.equal(Buffer.from(await readFuseFile(fs, "/out/keep")).toString(), "sentinel");
    } finally { await shell.dispose(); }
  }
}

function mutated(name: string, changes: (bytes: Buffer) => void, type = "0", target = "", payload: Uint8Array = data) {
  const bytes = header(name, payload, type, target);
  changes(bytes);
  checksum(bytes);
  return Buffer.concat([bytes, payload, Buffer.alloc((512 - payload.length % 512) % 512)]);
}

test("D01 local deletion suppresses global and raw time for exactly one member", async () => {
  const { fs, shell, calls } = await observed();
  try {
    const bytes = archive(extended("g", ["mtime", String(globalTime)]), extended("x", ["mtime", ""]), member("deleted", data), member("following", data));
    const result = await shell.exec("tar xf - -C /out", { stdin: bytes });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal((await statFusePath(fs, "/out/deleted")).mtimeNs, BigInt(createdMtime) * 1000000n);
    assert.equal((await statFusePath(fs, "/out/following")).mtimeNs, BigInt(globalTime * 1000) * 1000000n);
    assert.deepEqual(calls.map(call => call.path), ["/out/following"]);
    assert.deepEqual(await readFuseFile(fs, "/out/deleted"), data);
  } finally { await shell.dispose(); }
});

test("D02 global tombstones persist per keyword until explicit reintroduction", async () => {
  const { fs, shell, calls } = await observed();
  try {
    const bytes = archive(extended("g", ["mtime", ""], ["uid", ""], ["gid", ""]), member("first", data), extended("g", ["comment", "unrelated"]), member("second", data), extended("g", ["mtime", String(globalTime)]), member("third", data));
    const listing = await shell.exec("tar tvf -", { stdin: bytes });
    assert.equal(listing.exitCode, 0, listing.stderr);
    assert.equal(listing.stdout, "-rw-r--r-- -/- 517 - first\n-rw-r--r-- -/- 517 - second\n-rw-r--r-- -/- 517 2023-11-14 22:15 third\n");
    const result = await shell.exec("tar xf - -C /out", { stdin: bytes });
    assert.equal(result.exitCode, 0, result.stderr);
    for (const name of ["first", "second"]) assert.equal((await statFusePath(fs, `/out/${name}`)).mtimeNs, BigInt(createdMtime) * 1000000n);
    assert.deepEqual(calls, [{ path: "/out/third", atime: globalTime * 1000, mtime: globalTime * 1000 }]);
  } finally { await shell.dispose(); }
});

test("D03 duplicate deletion and reintroduction use the last per-key record", async () => {
  const { fs, shell } = await observed();
  try {
    const bytes = archive(extended("g", ["mtime", String(globalTime)], ["mtime", ""], ["uid", "23"]), extended("g", ["mtime", ""]), extended("x", ["mtime", ""], ["mtime", String(localTime)]), extended("x", ["gid", "45"]), member("local", data), extended("x", ["mtime", String(localTime)], ["mtime", ""]), member("deleted", data), extended("g", ["mtime", ""], ["mtime", String(globalTime)]), member("global", data));
    const result = await shell.exec("tar xf - -C /out", { stdin: bytes });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal((await statFusePath(fs, "/out/local")).mtimeNs, BigInt(localTime * 1000) * 1000000n);
    assert.equal((await statFusePath(fs, "/out/deleted")).mtimeNs, BigInt(createdMtime) * 1000000n);
    assert.equal((await statFusePath(fs, "/out/global")).mtimeNs, BigInt(globalTime * 1000) * 1000000n);
    assert.match((await shell.exec("tar tvf -", { stdin: bytes })).stdout, /23\/45 517 2023-11-14 22:16 local/u);
  } finally { await shell.dispose(); }
});

test("D04 local state is consumed by excluded members without mutating global deletion", async () => {
  const { fs, shell } = await observed();
  try {
    const bytes = archive(extended("g", ["mtime", ""]), extended("x", ["mtime", String(localTime)]), member("skip", data), member("kept", data), extended("x", ["mtime", String(localTime)]), member("temporary", data), member("resumed", data));
    const result = await shell.exec("tar xf - -C /out --exclude=skip", { stdin: bytes });
    assert.equal(result.exitCode, 0, result.stderr);
    await assert.rejects(statFusePath(fs, "/out/skip"), { code: "ENOENT" });
    for (const name of ["kept", "resumed"]) assert.equal((await statFusePath(fs, `/out/${name}`)).mtimeNs, BigInt(createdMtime) * 1000000n);
    assert.equal((await statFusePath(fs, "/out/temporary")).mtimeNs, BigInt(localTime * 1000) * 1000000n);
  } finally { await shell.dispose(); }
});

test("D05 deleted required path rejects before effects and cannot resurrect GNU names", async () => {
  for (const type of ["x", "g"] as const) {
    await rejected(archive(member("long", Buffer.from("gnu-name\0"), "L"), extended(type, ["path", ""]), member("keep", data)), /missing effective path/u);
  }
  const { fs, shell } = await fixture();
  try {
    const bytes = archive(extended("g", ["path", ""]), extended("x", ["path", "restored"]), member("raw", data));
    const result = await shell.exec("tar xf - -C /out", { stdin: bytes });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(await readFuseFile(fs, "/out/restored"), data);
  } finally { await shell.dispose(); }
});

test("D06 deleted regular size fails even when excluded and reintroduction preserves alignment", async () => {
  await rejected(archive(extended("x", ["size", ""]), member("keep", data)), /missing effective size/u, ["--exclude=keep"]);
  const { fs, shell } = await fixture();
  try {
    const bytes = archive(extended("g", ["size", ""]), extended("x", ["size", "517"]), mutated("first", bytes => bytes.fill(0, 124, 136)), extended("x", ["size", "3"]), member("next", Uint8Array.of(7, 8, 9)));
    const result = await shell.exec("tar xf - -C /out", { stdin: bytes });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(await readFuseFile(fs, "/out/first"), data);
    assert.deepEqual(await readFuseFile(fs, "/out/next"), Uint8Array.of(7, 8, 9));
    const limited = await direct(["tf", "-"], fs, { stdin: source(bytes) }, { limits: { maxEntryBytes: 516 } });
    assert.notEqual(limited.exitCode, 0);
    assert.match(limited.stderr, /limit/u);
  } finally { await shell.dispose(); }
});

test("D07 link deletion blocks raw and GNU targets while restored hardlinks share identity", async () => {
  for (const type of ["1", "2"]) await rejected(archive(member("long", Buffer.from("keep\0"), "K"), extended("x", ["linkpath", ""]), member("link", Buffer.alloc(0), type, "keep")), /missing effective linkpath/u);
  const { fs, shell } = await fixture();
  try {
    const bytes = archive(member("target", data), extended("g", ["linkpath", ""]), extended("x", ["linkpath", "target"]), member("hard", Buffer.alloc(0), "1", "raw"));
    const result = await shell.exec("tar xf - -C /out", { stdin: bytes });
    assert.equal(result.exitCode, 0, result.stderr);
    const target = await statFusePath(fs, "/out/target"), hard = await statFusePath(fs, "/out/hard");
    assert.notEqual(target.identityDomain, undefined);
    assert.equal(hard.identityDomain, target.identityDomain);
    assert.equal(hard.dev, target.dev);
    assert.equal(hard.ino, target.ino);
    await writeFuseFile(fs, "/out/hard", Uint8Array.of(99), { flag: "a" });
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out/target")), Buffer.concat([data, Uint8Array.of(99)]));
  } finally { await shell.dispose(); }
});

test("D08 deleted mtime preserves deterministic file and deferred-directory backend state", async () => {
  const { fs, shell, calls } = await observed();
  try {
    const bytes = archive(extended("g", ["mtime", ""]), member("file", data), member("directory", Buffer.alloc(0), "5"));
    const result = await shell.exec("tar xf - -C /out", { stdin: bytes });
    assert.equal(result.exitCode, 0, result.stderr);
    for (const name of ["file", "directory"]) {
      const stat = await statFusePath(fs, `/out/${name}`);
      assert.equal(stat.atimeNs, BigInt(createdAtime) * 1000000n);
      assert.equal(stat.mtimeNs, BigInt(createdMtime) * 1000000n);
    }
    assert.deepEqual(calls, []);
  } finally { await shell.dispose(); }
});

test("D09 paired timestamp restoration preserves the missing counterpart and propagates errors", async () => {
  for (const [pairs, atime, mtime] of [
    [[["mtime", ""], ["atime", String(localTime)]], localTime * 1000, createdMtime],
    [[["mtime", String(localTime)], ["atime", ""]], createdAtime, localTime * 1000],
    [[["mtime", ""], ["atime", ""]], createdAtime, createdMtime],
    [[["mtime", String(localTime)]], localTime * 1000, localTime * 1000],
  ] as [Array<[string, string]>, number, number][]) {
    const { fs, shell, calls } = await observed();
    try {
      const result = await shell.exec("tar xf - -C /out", { stdin: archive(extended("x", ...pairs), member("file", data)) });
      assert.equal(result.exitCode, 0, result.stderr);
      const stat = await statFusePath(fs, "/out/file");
      assert.equal(stat.atimeNs, BigInt(atime) * 1000000n);
      assert.equal(stat.mtimeNs, BigInt(mtime) * 1000000n);
      assert.deepEqual(calls, atime === createdAtime && mtime === createdMtime ? [] : [{ path: "/out/file", atime, mtime }]);
    } finally { await shell.dispose(); }
  }
  for (const stage of ["admission", "finalization"] as const) for (const abort of [false, true]) {
    const { fs, shell } = await observed();
    const controller = new AbortController();
    const reason = new Error("deleted-time cancellation");
    const failure = new Error("deleted-time observation denied");
    const reported: unknown[] = [];
    const deny = () => {
      if (abort) controller.abort(reason);
      throw failure;
    };
    try {
      const native = fs, publish = native.publish!;
      native.publish = async (parent, name, source, options) => {
        if (stage === "admission") return deny();
        return publish(parent, name, (async function* () { for await (const bytes of source) yield bytes; deny(); })(), options);
      };
      const execution = direct(["xf", "-", "-C", "/out"], fs, { signal: controller.signal, onInternalError(error) { reported.push(error); }, stdin: source(archive(extended("x", ["mtime", ""], ["atime", String(localTime)]), member("file", data), member("later", data))) });
      if (abort) await assert.rejects(execution, error => error === reason);
      else {
        const result = await execution;
        assert.equal(result.exitCode, 2);
        assert.equal(result.stderr, "tar: internal error\n");
        assert.equal(reported.length, 1);
        assert.equal(reported[0], failure);
      }
      if (abort) assert.deepEqual(reported, []);
      await assert.rejects(statFusePath(fs, "/out/file", { followFinal: false }), { code: "ENOENT" });
      assert.deepEqual(await readFuseDirectory(fs, "/out"), []);
      await assert.rejects(statFusePath(fs, "/out/later", { followFinal: false }), { code: "ENOENT" });
    } finally { await shell.dispose(); }
  }
});

test("D10 effective PAX and GNU paths mask only unselected raw semantic fields", async () => {
  const invalid = (bytes: Buffer) => { bytes[0] = 255; bytes[345] = 255; bytes[157] = 255; };
  for (const metadata of [extended("x", ["path", "safe"], ["linkpath", "target"]), Buffer.concat([member("long", Buffer.from("safe\0"), "L"), member("long", Buffer.from("target\0"), "K")])]) {
    const { fs, shell } = await fixture();
    try {
      const bytes = archive(member("target", data), metadata, mutated("bad", invalid, "2", "bad", Buffer.alloc(0)));
      const result = await shell.exec("tar xf - -C /out", { stdin: bytes });
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(await readlinkFusePath(fs, "/out/safe"), "target");
    } finally { await shell.dispose(); }
  }
  await rejected(archive(mutated("bad", invalid)), /UTF-8/u);
  await rejected(archive(extended("x", ["path", "../escape"]), member("keep", data)), /parent/u, [], ["-xf"]);
  await rejected(archive(extended("x", ["path", "safe"], ["linkpath", "/outside"]), member("bad", Buffer.alloc(0), "2", "keep")), /symlink target escapes extraction root/u, [], ["-xf"]);
});

test("D11 selected numeric PAX values bypass malformed raw numbers but retain effective validation", async () => {
  const invalid = (bytes: Buffer) => { for (const [offset, width] of [[108, 8], [116, 8], [124, 12], [136, 12]]) bytes.fill(57, offset!, offset! + width!); };
  const { fs, shell } = await fixture();
  try {
    const bytes = archive(extended("x", ["uid", "12"], ["gid", "34"], ["size", "517"], ["mtime", String(localTime)]), mutated("file", invalid));
    const listing = await shell.exec("tar tvf -", { stdin: bytes });
    assert.equal(listing.exitCode, 0, listing.stderr);
    assert.equal(listing.stdout, "-rw-r--r-- 12/34 517 2023-11-14 22:16 file\n");
    const result = await shell.exec("tar xf - -C /out", { stdin: bytes });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(await readFuseFile(fs, "/out/file"), data);
    const deleted = archive(extended("x", ["uid", ""], ["gid", ""], ["size", "517"], ["mtime", ""]), mutated("file", invalid));
    const missing = await shell.exec("tar tvf -", { stdin: deleted });
    assert.equal(missing.exitCode, 0, missing.stderr);
    assert.equal(missing.stdout, "-rw-r--r-- -/- 517 - file\n");
  } finally { await shell.dispose(); }
  await rejected(archive(mutated("keep", invalid)), /numeric|octal/u);
  for (const [key, value] of [["size", "-1"], ["uid", "9007199254740992"], ["mtime", "NaN"]]) await rejected(archive(extended("x", [key!, value!]), member("keep", data)), /invalid PAX/u);
});

test("D12 tombstones retain structural, framing, critical-layout and resource guards", async () => {
  const damaged = member("keep", data);
  damaged[0] = 255;
  const badExtension = member("metadata", record("mtime", ""), "x");
  badExtension.fill(57, 124, 136); checksum(badExtension);
  const cases: [Buffer, RegExp][] = [
    [archive(extended("x", ["path", "safe"]), damaged), /checksum/u],
    [archive(extended("g", ["size", "0"]), badExtension), /octal/u],
    [archive(member("metadata", Buffer.from("15 mtime=\n"), "x"), member("keep", data)), /PAX/u],
    [archive(extended("x", ["mtime", ""])), /orphan/u],
    [archive(extended("x", ["GNU.sparse.size", ""], ["GNU.sparse.size", "0"], ["mtime", ""]), member("keep", data)), /unsupported PAX/u],
    [archive(extended("x", ["hdrcharset", "BINARY"], ["hdrcharset", ""], ["mtime", ""]), member("keep", data)), /charset/u],
  ];
  for (const [bytes, diagnostic] of cases) await rejected(bytes, diagnostic);
  const { fs, shell } = await fixture();
  try {
    for (const limits of [{ maxPaxBytes: 4 }, { maxMembers: 1 }, { maxEntryBytes: 516 }, { maxTotalBytes: 516 }]) {
      const result = await direct(["xf", "-", "-C", "/out"], fs, { stdin: source(archive(extended("g", ["mtime", ""]), member("keep", data))) }, { limits });
      assert.notEqual(result.exitCode, 0);
      assert.match(result.stderr, /limit/u);
      assert.deepEqual(await readFuseDirectory(fs, "/out"), []);
    }
  } finally { await shell.dispose(); }
});
