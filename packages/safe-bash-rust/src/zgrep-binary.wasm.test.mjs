import assert from "node:assert/strict";
import test from "node:test";
import {gzipSync} from "node:zlib";
import {RustWasmBash} from "./index.js";
import {Shell, agentCommands, createMemoryFileSystem} from "@poe-platform/safe-bash";

test("native zgrep binary filtering matches TypeScript batches", async () => {
  const ts = new Shell({fs: createMemoryFileSystem()}).use(agentCommands());
  const rust = new RustWasmBash({cwd: "/", forceNative: true});
  try {
    const inputs = [
      Buffer.from("hit\0miss\nhit 2\n"),
      Buffer.from("hit\n\xffmiss\nhit\n", "latin1"),
      Buffer.from("\xffhit\nmiss\n", "latin1"),
      Buffer.from("miss\0\nhit\n"),
      Buffer.from("hit\nmiss\0"),
      Buffer.from("hit café 😀\n"),
      Buffer.from("hit é\nhit\n"),
      Buffer.from("hit\n".repeat(128) + "miss\0\nhit\n"),
      Buffer.from("miss\n".repeat(127) + "hit\nmiss\xff\nhit\n", "latin1"),
      Buffer.from("hit " + "x".repeat(65530) + "\nmiss\xff\nhit\n", "latin1"),
    ];
    for (const [index, input] of inputs.entries()) {
      for (const encoding of ["plain", "gzip", "members"]) {
        const stdin = encoding === "plain" ? input : encoding === "gzip" ? gzipSync(input)
          : Buffer.concat([gzipSync(input.subarray(0, 5)), gzipSync(input.subarray(5))]);
        for (const flags of ["", "-I", "--binary-files=without-match", "--binary-files=binary",
          "-a", "--binary-files=text", "-F", "-FI", "-Fa", "-aI", "-Ia",
          "-a --binary-files=binary", "-q", "-m 1", "-l", "-L", "-c", "-n", "-v", "-A 1"]) {
          const command = `zgrep ${flags} hit`;
          const expected = await ts.exec(command, {stdin});
          const actual = await rust.exec(command, {stdin});
          const result = r => [r.exitCode, r.stdout, Boolean(r.stderr)];
          assert.deepEqual(result(actual), result(expected), `${index} ${encoding} ${command}: ${actual.stderr}`);
          if (index === 0 && flags === "") assert.deepEqual(result(expected), [1, "", false]);
        }
      }
    }
    assert.equal(rust._companion, null);
  } finally {
    await ts.dispose();
    await rust.dispose();
  }
});
