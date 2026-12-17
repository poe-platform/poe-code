import assert from "node:assert/strict";
import test from "node:test";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { archive, fixture, member, record } from "./helpers.js";

test("published tar appends to global PAX archives and creates absent archives", async () => {
  const { fs, shell } = await fixture();
  try {
    await writeFuseFile(fs, "/work/archive.tar", archive(
      member("GlobalHead", record("uid", "42"), "g"),
      member("first", Buffer.from("first\n")),
    ));
    await writeFuseFile(fs, "/work/next", Buffer.from("next\n"));
    for (const command of ["tar -rf archive.tar next", "tar -uf new.tar next"]) {
      const result = await shell.exec(command);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stdout, "");
      assert.equal(result.stderr, "");
    }
    for (const [name, expected] of [["archive.tar", "first\nnext\n"], ["new.tar", "next\n"]]) {
      const result = await shell.exec(`tar -xOf ${name}`);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stderr, "");
      assert.equal(result.stdout, expected);
    }
  } finally { await shell.dispose(); }
});
