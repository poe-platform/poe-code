import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { toByteSource } from "safe-bash-contracts";
import { run } from "./helpers.js";

// Recorded file/libmagic 5.45 MIME types: default, -e encoding, -e text, -e soft.
for (const [name, text, types] of [
  ["HTML", "<!DOCTYPE html><html><head><title>Audit</title></head><body>Hello</body></html>\n",
    ["text/html", "text/plain", "application/octet-stream", "text/plain"]],
  ["XML", '<?xml version="1.0"?><root><item>hello</item></root>\n',
    ["text/xml", "text/plain", "application/octet-stream", "text/plain"]],
  ["ASCII", "hello world\n",
    ["text/plain", "text/plain", "application/octet-stream", "text/plain"]],
  ["JSON", '{"name":"audit","items":[1,2,3]}\n',
    ["application/json", "application/json", "application/json", "application/json"]],
] as const) {
  for (const [index, excluded] of ["", "encoding", "text", "soft"].entries()) {
    for (const mode of ["--mime-type", "--mime"]) {
      for (const input of ["input", "-"]) {
        test(`${name} ${mode} with ${excluded || "no"} exclusion via ${input}`, async () => {
          const fs = createMemoryFuseFileSystem();
          try {
            await writeFuseFile(fs, "/input", Buffer.from(text));
            const flags = excluded ? ["-e", excluded] : [];
            const actual = await run(["-b", ...flags, mode, input], {}, { fs, stdin: toByteSource(text) });
            const charset = mode === "--mime" ? `; charset=${excluded === "encoding" ? "binary" : "us-ascii"}` : "";
            assert.equal(actual.stdout, `${types[index]}${charset}\n`);
            assert.equal(actual.stderr, "");
            assert.equal(actual.exitCode, 0);
          } finally {
            await fs.destroy();
          }
        });
      }
    }
  }
}
