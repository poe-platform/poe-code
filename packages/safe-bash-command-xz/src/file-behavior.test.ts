import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { readFuseFile, readlinkFusePath, setattrFusePath, statFusePath, symlinkFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { chunks, run } from "../tests/helpers.js";

// XZ Utils 5.8.3: skipped suffixes and special files are warnings (status 2),
// even with --force; --quiet hides the warning without changing the status.
for (const [command, suffix] of [["xz", ".txz"], ["lzma", ".tlz"]] as const) {
  test(`${command} reports skipped aliases and processes the next operand`, async () => {
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, `/archive${suffix}`, Buffer.from("retained"));
    await writeFuseFile(fs, "/next", Buffer.from("next"));
    for (const args of [[], ["-f"], ["-q"], ["-qq"]]) {
      const result = await run(command, [...args, `/archive${suffix}`], chunks(), { fs });
      assert.equal(result.exitCode, 2, result.stderr);
      assert.equal(result.stdout.length, 0);
      assert.equal(result.stderr, args.includes("-q") || args.includes("-qq") ? "" : `${command}: /archive${suffix}: File already has '${suffix}' suffix, skipping\n`);
      assert.equal(Buffer.from(await readFuseFile(fs, `/archive${suffix}`)).toString(), "retained");
    }
    const result = await run(command, [`/archive${suffix}`, "/next"], chunks(), { fs });
    assert.equal(result.exitCode, 2, result.stderr);
    assert.ok((await readFuseFile(fs, `/next.${command}`)).length > 0);
    const failed = await run(command, [`/archive${suffix}`, "/missing"], chunks(), { fs });
    assert.equal(failed.exitCode, 1);
  });
}

test("unlzma restores a .tlz archive to .tar", async () => {
  const encoded = await run("lzma", ["-c"], chunks(Buffer.from("tar contents")));
  assert.equal(encoded.exitCode, 0, encoded.stderr);
  await writeFuseFile(encoded.fs, "/archive.tlz", encoded.stdout);
  const decoded = await run("unlzma", ["/archive.tlz"], chunks(), { fs: encoded.fs });
  assert.equal(decoded.exitCode, 0, decoded.stderr);
  assert.equal(decoded.stdout.length, 0);
  assert.equal(Buffer.from(await readFuseFile(encoded.fs, "/archive.tar")).toString(), "tar contents");
  await assert.rejects(statFusePath(encoded.fs, "/archive.tlz"), { code: "ENOENT" });
});

test("xz symlink and permission warnings retain input while force replaces only the link", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/target", Buffer.from("linked"));
  await symlinkFusePath(fs, "target", "/link");
  const skipped = await run("xz", ["/link"], chunks(), { fs });
  assert.equal(skipped.exitCode, 2, skipped.stderr);
  assert.equal(await readlinkFusePath(fs, "/link"), "target");
  await setattrFusePath(fs, "/target", { mode: 0o4640 });
  const special = await run("xz", ["/target"], chunks(), { fs });
  assert.equal(special.exitCode, 2, special.stderr);
  assert.match(special.stderr, /setuid or setgid bit set, skipping/);
  const forced = await run("xz", ["-f", "/link"], chunks(), { fs });
  assert.equal(forced.exitCode, 0, forced.stderr);
  assert.equal(forced.stderr, "");
  assert.equal(forced.stdout.length, 0);
  await assert.rejects(statFusePath(fs, "/link", { followFinal: false }), { code: "ENOENT" });
  assert.equal(Buffer.from(await readFuseFile(fs, "/target")).toString(), "linked");
  assert.equal((await statFusePath(fs, "/link.xz")).mode! & 0o7777, 0o640);
  await symlinkFusePath(fs, "link.xz", "/packed");
  const checked = await run("xz", ["-t", "/packed"], chunks(), { fs });
  assert.equal(checked.exitCode, 0, checked.stderr);
  assert.equal(checked.stdout.length, 0);
  assert.equal(checked.stderr, "");
  const decoded = await run("xzcat", ["/link.xz"], chunks(), { fs });
  assert.equal(decoded.exitCode, 0, decoded.stderr);
  assert.equal(decoded.stdout.toString(), "linked");
});
