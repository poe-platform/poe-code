import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import assert from "node:assert/strict";
import { test } from "node:test";
import { toByteSource } from "safe-bash-contracts";
import { createJoinCommand } from "./index.js";

// GNU memcasecmp applies LC_CTYPE to each byte, even when LC_COLLATE is C.
for (const [env, encoding, matched] of [
 [{ LC_ALL: "fr_FR.ISO-8859-1" }, "latin1", true],
 [{ LC_ALL: "de_DE@euro" }, "latin1", true],
 [{ LANG: "fr_FR.ISO-8859-1", LC_COLLATE: "C" }, "latin1", true],
 [{ LC_CTYPE: "fr_FR.ISO-8859-1", LC_COLLATE: "C.UTF-8" }, "latin1", true],
 [{ LC_ALL: "C", LC_CTYPE: "fr_FR.ISO-8859-1" }, "latin1", false],
 [{ LC_CTYPE: "C", LC_COLLATE: "fr_FR.ISO-8859-1" }, "latin1", false],
 [{ LC_ALL: "fr_FR.UTF-8" }, "utf8", false],
 [{ LANG: "fr_FR.ISO-8859-1", LC_MESSAGES: "invalid_locale" }, "latin1", false],
] as const) {
 test(`join folds single-byte keys with LC_CTYPE: ${JSON.stringify(env)}`, async () => {
  const fs = createMemoryFuseFileSystem();
  const left = Buffer.from(matched ? "A L1\né L2\nÉ L3\n" : "A L1\nÉ L2\né L3\n", encoding);
  const right = Buffer.from("a R1\né R2\n", encoding);
  await writeFuseFile(fs, "/a", left);
  await writeFuseFile(fs, "/b", right);
  const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
  const result = await createJoinCommand().execute({
   command: "join", args: ["-i", "--check-order", "/a", "/b"], cwd: "/", env, fs,
   stdin: toByteSource(""), signal: new AbortController().signal,
   stdout: { async write(bytes) { stdout.push(bytes.slice()); } },
   stderr: { async write(bytes) { stderr.push(bytes.slice()); } },
  });
  assert.equal(result.exitCode, 0);
  assert.deepEqual(Buffer.concat(stderr), Buffer.alloc(0));
  assert.deepEqual(Buffer.concat(stdout), Buffer.from(matched ? "A L1 R1\né L2 R2\nÉ L3 R2\n" : "A L1 R1\né L3 R2\n", encoding));
  assert.deepEqual(Buffer.from(await readFuseFile(fs, "/a")), left);
  assert.deepEqual(Buffer.from(await readFuseFile(fs, "/b")), right);
 });
}
