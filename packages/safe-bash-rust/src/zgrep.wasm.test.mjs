import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import assert from "node:assert/strict";
import test from "node:test";
import {RustWasmBash} from "./index.js";

for (const runtime of ["TypeScript", "Rust"]) {
  test(`${runtime} grep family supports version flags without requiring a pattern`, async () => {
    let shell;
    if (runtime === "Rust") shell = new RustWasmBash({cwd: "/", forceNative: true});
    else {
      const { Shell, agentCommands } = await import("@poe-platform/safe-bash");
      shell = new Shell({fs: createMemoryFuseFileSystem()}).use(agentCommands());
    }
    try {
      assert.equal((await shell.exec("printf '%s\\n' --version other > /patterns")).exitCode, 0);
      for (const name of ["grep", "egrep", "fgrep", "rgrep", "zgrep"]) {
        for (const args of ["--version", "--v", "--ver", "-V", "-iV", "--version /missing.gz"]) {
          const result = await shell.exec(`${name} ${args}`);
          assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, `${name} (safe-bash)\n`, ""]);
        }
        for (const args of ["-e --version", "-- --version"]) {
          const result = await shell.exec(`${name} ${args} /patterns`);
          assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, "--version\n", ""]);
        }
        const unread = await shell.exec(`printf payload | { ${name} --version; cat; }`);
        assert.deepEqual([unread.exitCode, unread.stdout, unread.stderr], [0, `${name} (safe-bash)\npayload`, ""]);
      }
      if (runtime === "Rust") assert.equal(shell._companion, null);
    } finally { await shell.dispose(); }
  });
}

test("Rust zgrep searches gzip and plain files without a TypeScript bridge", async () => {
  const shell = new RustWasmBash({cwd: "/", forceNative: true});
  try {
    const setup = await shell.exec("printf 'hit\\nmiss\\nHIT again\\n' > /plain; gzip -c /plain > /a.gz");
    assert.equal(setup.exitCode, 0, setup.stderr);
    for (const [script, stdout] of [
      ["zgrep -in hit /a.gz", "1:hit\n3:HIT again\n"],
      ["zgrep -c hit /a.gz /plain", "/a.gz:1\n/plain:1\n"],
      ["zgrep -n hit < /a.gz", "1:hit\n"],
      ["printf 'hi' | gzip > /members.gz; printf 't\\nhit 2\\n' | gzip >> /members.gz; zgrep -n hit /members.gz", "1:hit\n2:hit 2\n"],
    ]) {
      const result = await shell.exec(script);
      assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, stdout, ""]);
    }
    assert.equal((await shell.exec("command -v zgrep")).exitCode, 0);
    assert.equal(shell._companion, null);
  } finally {await shell.dispose();}
});
