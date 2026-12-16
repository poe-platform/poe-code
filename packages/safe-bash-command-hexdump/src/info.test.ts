import assert from "node:assert/strict";
import { test } from "node:test";
import { run } from "./test-helpers.js";

for (const name of ["hexdump", "hd"]) {
  for (const flag of ["-h", "--help", "-V", "--version"]) {
    test(`${name} ${flag} succeeds without acquiring input`, async () => {
      const result = await run([flag, "/missing"], undefined, { dialect: "util-linux" }, {
        stdin: { [Symbol.asyncIterator]() { throw new Error("must not read stdin"); } },
      }, name);
      assert.equal(result.exitCode, 0);
      assert.equal(result.stderr, "");
      const text = Buffer.from(result.stdout, "hex").toString();
      if (flag === "-V" || flag === "--version") assert.equal(text, `${name} (safe-bash virtual implementation)\n`);
      else {
        assert.ok(text.includes(`Usage: ${name}`));
        assert.ok(text.includes("--color"));
        assert.ok(text.includes("--format-file"));
      }
    });
  }
}

test("informational options preserve parsing order and output limits", async () => {
  assert.equal((await run(["--invalid", "--help"])).exitCode, 1);
  assert.equal((await run(["--help", "--invalid"])).exitCode, 0);
  assert.equal((await run(["--help=yes"])).exitCode, 1);
  assert.equal((await run(["--", "--help"])).exitCode, 1);
  const result = await run(["--version"], undefined, { limits: { maxOutputBytes: 1 } });
  assert.deepEqual(result, { exitCode: 1, stdout: "", stderr: Buffer.from("hexdump: output bytes limit exceeded\n").toString("hex") });
});
