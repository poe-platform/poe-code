import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import assert from "node:assert/strict";
import test from "node:test";
import {RustWasmBash} from "./index.js";

for (const runtime of ["TypeScript", "Rust"]) test(`${runtime} yq propagates split expression and write errors`, async () => {
  let shell;
  if (runtime === "Rust") shell = new RustWasmBash({cwd: "/", forceNative: true});
  else {
    const { Shell, agentCommands } = await import("@poe-platform/safe-bash");
    shell = new Shell({fs: createMemoryFuseFileSystem()}).use(agentCommands());
  }
  try {
    const result = await shell.exec(`yq -n -s 'error("stop")' 42`);
    assert.deepEqual([result.exitCode, result.stdout, result.stderr], [1, "", "Error: stop\n"]);
    assert.equal((await shell.exec("mkdir /part.yml; printf 'preserve\\n' > /part.yml/keep")).exitCode, 0);
    const write = await shell.exec(`yq -n -s '"part"' 42`);
    assert.equal(write.exitCode, 1, JSON.stringify(write));
    assert.equal(write.stdout, "");
    assert.match(write.stderr, /part\.yml/);
    assert.equal((await shell.exec("cat /part.yml/keep")).stdout, "preserve\n");
    assert.equal((await shell.exec("printf 'preserve\\n' > /locked.yml; chmod 444 /locked.yml")).exitCode, 0);
    const denied = await shell.exec(`yq -n -s '"locked"' 42`);
    assert.equal(denied.exitCode, 1, JSON.stringify(denied));
    assert.equal(denied.stdout, "");
    assert.match(denied.stderr, /locked\.yml/);
    assert.equal((await shell.exec("cat /locked.yml")).stdout, "preserve\n");
    if (runtime === "Rust") assert.equal(shell._companion, null);
  } finally {await shell.dispose();}
});
