import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import test from "node:test";
import {createMemoryFuseFileSystem} from "@poe-code/safe-fs";
import type {CommandContext} from "safe-bash-contracts";
import {createOpensslCommand} from "./index.js";

test("password hashes preserve native salt bytes and literal dollar signs", async () => {
  for (const mode of ["1", "apr1", "5", "6"]) {
    for (const salt of ["é".repeat(10), "a".repeat(7) + "é", "a".repeat(15) + "é", "😀".repeat(5), "salt$trailer", `$${mode}$salt$hash`]) {
      const args = ["passwd", `-${mode}`, "-salt", salt, "password"];
      const expected = execFileSync(process.env.OPENSSL_TEST_BINARY ?? "openssl", args);
      const chunks: Buffer[] = [];
      let stderr = "";
      const result = await createOpensslCommand().execute({
        args, cwd: "/", env: {}, fs: createMemoryFuseFileSystem(), signal: new AbortController().signal,
        stdin: (async function* () {})(),
        stdout: {async write(bytes: Uint8Array) { chunks.push(Buffer.from(bytes)); }},
        stderr: {async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); }},
      } as unknown as CommandContext);
      assert.equal(result.exitCode, 0, stderr);
      assert.deepEqual(Buffer.concat(chunks), expected, `${mode}/${salt}`);
    }
  }
});
