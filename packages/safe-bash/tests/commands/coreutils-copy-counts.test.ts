import assert from "node:assert/strict";
import test from "node:test";
import { linkFusePath, resolveFusePath, setattrFusePath, statFusePath, symlinkFusePath } from "@poe-code/safe-fs/runtime-core";
import { fixture, run } from "./helpers.js";

for (const flag of ["-a", "--archive"]) test(`cp ${flag} preserves metadata and hard links`, async () => {
  const fs = await fixture({ "src/file": "abc" });
  await setattrFusePath(fs, "/work/src/file", { mode: 0o640, atimeNs: 1_000_000_000n, mtimeNs: 2_000_000_000n });
  await linkFusePath(fs, "/work/src/file", "/work/src/other");
  const result = await run("cp", [flag, "src", "dst"], { fs });
  assert.equal(result.exitCode, 0, result.stderr);
  const stat = await statFusePath(fs, "/work/dst/file");
  assert.equal(stat.mode! & 0o777, 0o640);
  assert.equal(stat.uid, (await statFusePath(fs, "/work/src/file")).uid);
  assert.equal(stat.gid, (await statFusePath(fs, "/work/src/file")).gid);
  assert.equal(stat.atimeNs, 1_000_000_000n);
  assert.equal(stat.mtimeNs, 2_000_000_000n);
  const first = await resolveFusePath(fs, "/work/dst/file");
  try {
    const other = await resolveFusePath(fs, "/work/dst/other");
    try { assert.equal(await fs.sameInode!(first.ino, other.ino), true); }
    finally { await other.forget(); }
  } finally { await first.forget(); }
});

for (const [flags, type] of [
  [["-R"], "symlink"], [["-aL"], "file"], [["-P", "-L"], "file"],
  [["-L", "-P"], "symlink"], [["-RP", "-H"], "file"], [["-aH"], "file"],
  [["--archive", "--dereference"], "file"], [["-H", "-P"], "symlink"],
  [["-La"], "symlink"], [["-P", "-S", "-L"], "symlink"],
] as const) test(`cp ${flags.join(" ")} applies symlink precedence`, async () => {
  const fs = await fixture({ file: "abc" });
  await symlinkFusePath(fs, "file", "/work/sym");
  const result = await run("cp", [...flags, "sym", "dst"], { fs });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal((await statFusePath(fs, "/work/dst", { followFinal: false })).type, type);
});

test("cp -RH follows operand links but preserves nested links", async () => {
  const fs = await fixture({ "src/file": "abc" });
  await symlinkFusePath(fs, "file", "/work/src/link");
  await symlinkFusePath(fs, "src", "/work/operand");
  const result = await run("cp", ["-RH", "operand", "dst"], { fs });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal((await statFusePath(fs, "/work/dst", { followFinal: false })).type, "directory");
  assert.equal((await statFusePath(fs, "/work/dst/link", { followFinal: false })).type, "symlink");
});

for (const [command, args, expected] of [
  ["tail", ["+2"], "2\n3\n"], ["head", ["-q", "-2"], "1\n2\n"],
  ["tail", ["-q", "-2"], "2\n3\n"], ["head", ["-n", "-2"], "1\n"],
] as const) test(`${command} ${args.join(" ")} accepts signed and legacy counts`, async () => {
  const result = await run(command, args, { stdin: "1\n2\n3\n" });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, expected);
});

for (const command of ["head", "tail"]) for (const [suffix, count] of [["b", 512], ["kB", 1000], ["K", 1024], ["M", 1048576], ["G", 1073741824]] as const) {
  test(`${command} accepts byte multiplier ${suffix}`, async () => {
    const stdin = "a".repeat(1024) + "b".repeat(1024);
    const result = await run(command, ["-c", `1${suffix}`], { stdin });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, command === "head" ? stdin.slice(0, count) : stdin.slice(-count));
  });
}

test("tail -10f accepts an attached follow flag", async () => {
  const result = await run("tail", ["-10f", "--max-idle=0"], { stdin: "1\n2\n" });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, "1\n2\n");
});

test("head treats bare +N as a filename", async () => {
  const fs = await fixture({ "+2": "file contents" });
  const result = await run("head", ["+2"], { fs });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, "file contents");
});

for (const command of ["head", "tail"]) {
  test(`${command} accepts a byte multiplier without a numeric prefix`, async () => {
    const stdin = "x".repeat(1100);
    const result = await run(command, ["-c", "K"], { stdin });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, "x".repeat(1024));
  });
  for (const amount of ["1KBjunk", "+", "--2"]) {
    test(`${command} rejects invalid count ${amount}`, async () => {
      const result = await run(command, ["-c", amount], { stdin: "abc" });
      assert.equal(result.exitCode, 2);
      assert.ok(result.stderr.includes("invalid number"), result.stderr);
    });
  }
  for (const amount of ["9007199254740992", "9007199254740991K"]) {
    test(`${command} accepts counts beyond the safe integer range`, async () => {
      const result = await run(command, ["-c", amount], { stdin: "abc" });
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stdout, "abc");
      assert.equal(result.stderr, "");
    });
  }
  test(`${command} keeps signed option values and filenames after -- intact`, async () => {
    const fs = await fixture({ "-2": "abc", "+2": "xyz" });
    const result = await run(command, ["-c", "+2", "--", "-2", "+2"], { fs });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.ok(result.stdout.includes(command === "head" ? "ab" : "bc"), result.stdout);
    assert.ok(result.stdout.includes(command === "head" ? "xy" : "yz"), result.stdout);
  });
}
