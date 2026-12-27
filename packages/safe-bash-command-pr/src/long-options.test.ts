import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments } from "safe-bash-contracts";
import { createPrCommand } from "./index.js";

for (const chunkSize of [1, 17]) {
  for (const args of [
    ["--help"], ["--hel"], ["--version"], ["--versio"], ["--ver"], ["--ve"], ["--v"],
    ["--h"], ["--he"],
    ["--hea", "TITLE", "-D", "DATE", "-l", "11"],
    ["--omit-pag"],
    ["--help=value"], ["--hel=value"], ["--version=value"], ["--v=value"],
  ]) {
    test(`pr long options: ${args.join(" ")}, ${chunkSize}-byte chunks`, async () => {
      const values = createCommandArguments(args);
      let stdout = "", stderr = "", reads = 0;
      const result = await createPrCommand().execute({
        command: "pr", args: values.args, argumentValues: values, cwd: "/", env: {},
        fs: createMemoryFuseFileSystem(),
        stdin: { async *[Symbol.asyncIterator]() {
          reads++;
          const input = new TextEncoder().encode("text\n");
          for (let offset = 0; offset < input.length; offset += chunkSize) {
            yield input.subarray(offset, offset + chunkSize);
          }
        } },
        stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
        signal: new AbortController().signal,
      });
      const option = args[0]!;
      if (option === "--h" || option === "--he") {
        assert.equal(result.exitCode, 1);
        assert.equal(stdout, "");
        assert.match(stderr, /is ambiguous/);
        assert.match(stderr, /'--header'/);
        assert.match(stderr, /'--help'/);
      } else if (option.includes("=")) {
        assert.equal(result.exitCode, 1);
        assert.equal(stdout, "");
        assert.match(stderr, /doesn't allow an argument/);
      } else {
        assert.equal(result.exitCode, 0, stderr);
        assert.equal(stderr, "");
        if (option === "--hea") {
          assert.match(stdout, /DATE\s+TITLE\s+Page 1/);
          assert.match(stdout, /\ntext\n/);
        } else if (option === "--omit-pag") {
          assert.equal(stdout, "text\n");
        } else {
          assert.match(stdout, option.startsWith("--hel") ? /^Usage: pr / : /^pr\b/);
          assert.equal(reads, 0, "informational options must not consume stdin");
        }
      }
    });
  }
}
