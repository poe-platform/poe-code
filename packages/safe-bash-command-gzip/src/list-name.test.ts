import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem, mkdirFusePath, readFuseFile, setattrFusePath, writeFuseFile } from "@poe-code/safe-fs/core";
import { chunks, helloMember, run } from "./test-helpers.js";

// Recorded GNU gzip headers/output, UTC and C.UTF-8; each payload is 17 × "alpha\n".
const fixtures = [
  ["alpha.txt", "1f8b0808d20296490003616c7068612e747874004bcc29c848e44aa43109006421d47866000000", "                 39"],
  ["café 東京.txt", "1f8b0808d20296490003636166c3a920e69db1e4baac2e747874004bcc29c848e44aa43109006421d47866000000", "                 46"],
  ["a b.txt", "1f8b0808d202964900036120622e747874004bcc29c848e44aa43109006421d47866000000", "                 37"],
] as const;
const header = "         compressed        uncompressed  ratio uncompressed_name\n";

for (const [name, hex, size] of fixtures) {
  test(`gzip list restores ${name} only when --name is selected`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    await mkdirFusePath(fs, "/nested", { recursive: true });
    const member = Buffer.from(hex, "hex");
    await writeFuseFile(fs, "/nested/renamed.gz", member);
    await setattrFusePath(fs, "/nested/renamed.gz", { mtimeNs: 946684800000000000n });
    for (const [args, restore, verbose, quiet] of [
      [["-lN"], true, false, false], [["--list", "--name"], true, false, false],
      [["-lvN"], true, true, false], [["-lqN"], true, false, true],
      [["-l"], false, false, false], [["-lvn"], false, true, false],
      [["-lNn"], false, false, false], [["-lnN"], true, false, false],
    ] as const) {
      const result = await run("gzip", [...args, "nested/renamed.gz"], undefined, { fs });
      const prefix = verbose ? `defla 78d42164 ${restore ? "Feb 13 23:31" : "Jan  1 00:00"} ` : "";
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stderr, "");
      assert.equal(result.stdout.toString(), (quiet ? "" : (verbose ? "method  crc     date  time  " : "") + header)
        + `${prefix}${size}                 102  89.2% nested/${restore ? name : "renamed"}\n`, args.join(" "));
      assert.deepEqual(await readFuseFile(fs, "/nested/renamed.gz"), new Uint8Array(member));
    }
  });
}

test("gzip list preserves operand directory spelling and uses the saved basename", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  await mkdirFusePath(fs, "/nested", { recursive: true });
  const member = Buffer.from("1f8b0808d2029649000369676e6f7265642f706174682f616c7068612e747874004bcc29c848e44aa43109006421d47866000000", "hex");
  await writeFuseFile(fs, "/nested/renamed.gz", member);
  for (const operand of ["nested/renamed.gz", "./nested/renamed.gz", "/nested/renamed.gz", "nested/renamed"]) {
    const result = await run("gzip", ["-lN", operand], undefined, { fs });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout.toString(), header + "                 52                 102  89.2% "
      + operand.slice(0, operand.lastIndexOf("/") + 1) + "alpha.txt\n");
  }
});

test("gzip list restores names for multiple operands without changing totals", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  await writeFuseFile(fs, "/one.gz", Buffer.from(fixtures[0][1], "hex"));
  await writeFuseFile(fs, "/two.gz", Buffer.from(fixtures[1][1], "hex"));
  const result = await run("gzip", ["-lN", "one.gz", "two.gz"], undefined, { fs });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.equal(result.stdout.toString(), header
    + "                 39                 102  89.2% alpha.txt\n"
    + "                 46                 102  89.2% café 東京.txt\n"
    + "                 85                 204  75.5% (totals)\n");
});

test("gzip list reads a saved UTF-8 name across fragmented stdin", async () => {
  const member = Buffer.from(fixtures[1][1], "hex");
  const result = await run("gzip", ["-lqN"], chunks(...Array.from(member, byte => Uint8Array.of(byte))));
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.equal(result.stdout.toString(), "                 46                 102  89.2% café 東京.txt\n");
});

test("gzip list falls back to the archive name when no original name is stored", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  await writeFuseFile(fs, "/renamed.gz", helloMember);
  const result = await run("gzip", ["-lN", "renamed.gz"], undefined, { fs });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.equal(result.stdout.toString(), header + "                 26                   6 -33.3% renamed\n");
});
