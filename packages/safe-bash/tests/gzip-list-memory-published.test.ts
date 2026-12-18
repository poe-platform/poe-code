import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { createGzipCommand } from "../src/commands/gzip/index.js";

test("bundled gzip reserves and retires its listing trailer", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  const member = Buffer.from("1f8b0800000000000003cb48cdc9c9e7020020303a3606000000", "hex");
  let live = 0, reservations = 0, releases = 0, stdout = "", stderr = "";
  const result = await createGzipCommand().execute({
    command: "gzip", args: ["-l"], cwd: "/", env: {}, fs,
    signal: new AbortController().signal,
    stdin: (async function* () {
      yield member.subarray(0, 10);
      assert.equal(live, 8);
      yield member.subarray(10);
      assert.equal(live, 8);
    })(),
    memoryBudget: { reserve(bytes) {
      if (bytes !== 8) return () => {};
      reservations++;
      live += bytes;
      return () => { releases++; live -= bytes; };
    } },
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  });
  assert.equal(result.exitCode, 0, stderr);
  assert.equal(stdout, "         compressed        uncompressed  ratio uncompressed_name\n"
    + "                 26                   6 -33.3% stdout\n");
  assert.equal(reservations, 1);
  assert.equal(releases, 1);
  assert.equal(live, 0);
});
