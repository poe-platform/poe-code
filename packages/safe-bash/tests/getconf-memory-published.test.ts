import assert from "node:assert/strict";
import test from "node:test";
import { createGetconfCommand } from "../src/commands/getconf/index.js";
import type { CommandContext } from "../src/contracts/index.js";

test("bundled getconf admits list storage and retires it through the owning budget", async () => {
  const reason = new Error("owning memory budget exhausted");
  let live = 0;
  let reserves = 0;
  let releases = 0;
  let output = "";
  const command = createGetconfCommand({ variables: { AUDIT: "é\n漢😀" } });
  const context: CommandContext = {
    command: "getconf", args: ["-a"], cwd: "/", env: {},
    signal: new AbortController().signal,
    get fs(): never { return assert.fail("list must not access the filesystem"); },
    get stdin(): never { return assert.fail("list must not read stdin"); },
    stdout: { async write(bytes) { assert.ok(live >= bytes.length); output += new TextDecoder().decode(bytes); } },
    stderr: { async write() { assert.fail("memory denial must propagate"); } },
    memoryBudget: { reserve() { throw reason; } },
  };
  await assert.rejects(async () => command.execute(context), error => error === reason);
  assert.equal(output, "");
  Object.assign(context, { memoryBudget: { reserve(bytes: number) {
    reserves++;
    live += bytes;
    return () => { releases++; live -= bytes; };
  } } });
  assert.deepEqual(await command.execute(context), { exitCode: 0 });
  assert.ok(output.endsWith("AUDIT                              é\n漢😀\n"));
  assert.ok(reserves > 0);
  assert.equal(releases, reserves);
  assert.equal(live, 0);
});
