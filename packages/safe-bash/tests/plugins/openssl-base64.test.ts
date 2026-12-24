import assert from "node:assert/strict";
import test from "node:test";
import {readFuseFile, writeFuseFile} from "@poe-code/safe-fs/runtime-core";
import {createMemoryFuseFileSystem} from "@poe-code/safe-fs/core";
import {Shell} from "../../src/shell/index.js";
import {evalSyncOpenssl, opensslCommands} from "../../src/commands/openssl/index.js";

test("Base64 decoding defers to the published OpenSSL decoder before reading or writing files", () => {
  for (const args of [
    ["base64", "-d"], ["base64", "-d", "-A"],
    ["enc", "-aes-256-cbc", "-pbkdf2", "-d", "-a", "-k", "password"],
  ]) {
    let reads = 0, writes = 0;
    assert.equal(evalSyncOpenssl(undefined, [...args, "-in", "/input", "-out", "/output"],
      () => {reads++; return new TextEncoder().encode("YWJj");},
      () => {writes++; return true;}), undefined);
    assert.equal(reads, 0);
    assert.equal(writes, 0);
  }
});

test("pinned OpenSSL preserves malformed and unbroken Base64 through shell substitutions", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({fs}).use(opensslCommands());
  try {
    for (const [input, flags, expected] of [["Y!WJj\n", "", ""], ["YWJj", "", ""], ["YWJj", "-A", "abc"]]) {
      await writeFuseFile(fs, "/input", new TextEncoder().encode(input));
      const result = await shell.exec(`for i in 1 2 3; do value=$(openssl base64 -d ${flags} -in /input -out /output); done`);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stderr, "");
      assert.equal(Buffer.from(await readFuseFile(fs, "/output")).toString(), expected);
    }
  } finally {await shell.dispose();}
});
