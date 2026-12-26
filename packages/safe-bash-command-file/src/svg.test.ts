import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { toByteSource } from "safe-bash-contracts";
import { run } from "./helpers.js";

// MIME results recorded with file/libmagic 5.45, LC_ALL=C, TZ=UTC.
const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="4" height="4"><rect width="4" height="4"/></svg>\n';
for (const [name, text, expected] of [
  ["SVG root", svg, ["image/svg+xml", "image/svg+xml", "image/svg+xml", "text/plain"]],
  ["XML SVG", '<?xml version="1.0"?>\n' + svg, ["image/svg+xml", "image/svg+xml", "image/svg+xml", "text/plain"]],
  ["ASCII", "hello\n", ["text/plain", "application/octet-stream", "application/octet-stream", "text/plain"]],
  ["JSON", '{"a":1}\n', ["application/json", "application/json", "application/json", "application/json"]],
] as const) {
  for (const [index, excluded] of [[], ["-e", "text"], ["-e", "ascii"], ["-e", "soft"]].entries()) {
    test(`file: ${name} with ${excluded.join(" ") || "default matching"} on file and stdin`, async () => {
      const bytes = Buffer.from(text);
      const fs = createMemoryFuseFileSystem();
      await writeFuseFile(fs, "/input", bytes);
      for (const option of ["--mime-type", "--mime"]) {
        for (const path of ["/input", "-"]) {
          const args = ["-b", ...excluded, option, path];
          const actual = await run(args, {}, { fs, stdin: toByteSource(bytes) });
          assert.equal(actual.exitCode, 0);
          assert.equal(actual.stderr, "");
          assert.equal(actual.stdout, expected[index] + (option === "--mime" ? "; charset=us-ascii" : "") + "\n", args.join(" "));
        }
      }
    });
  }
}
