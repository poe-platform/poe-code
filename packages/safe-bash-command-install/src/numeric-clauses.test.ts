import assert from "node:assert/strict";
import test from "node:test";
import { mkdirFusePath, statFusePath } from "@poe-code/safe-fs/runtime-core";
import { parseMode } from "./mode.js";
import { run, seed } from "./test-helpers.js";

// GNU gnulib modechange.c at 41e7b7e0d159d8ac0eb385964119f350ac9dfc3f.
for (const [mode, file, directory, directoryMask] of [
  ["+600,u+x", 0o700, 0o700, 0o700],
  ["u+x,+600", 0o700, 0o700, 0o700],
  ["+600,-100", 0o600, 0o600, 0o700],
  ["+600,=400", 0o400, 0o400, 0o7777],
  ["+600,=0", 0, 0, 0o7777],
  ["+600,-0", 0o600, 0o600, 0o600],
  ["+6000,=755", 0o755, 0o755, 0o7777],
  ["+6000,-2000", 0o4000, 0o4000, 0o6000],
  ["+600,+X", 0o600, 0o711, 0o711],
  ["+600,g=u", 0o660, 0o660, 0o670],
  ["+r+600", 0o644, 0o644, 0o644],
  ["+0000600,u+x", 0o700, 0o700, 0o700],
] as const) {
  test(`install numeric clause mode: ${mode}`, () => {
    assert.deepEqual(parseMode(mode), { file, directory, directoryMask });
  });
}

for (const mode of ["u+600", "a+600", "+10000,u+x", "+600,+10000", "+600+x", "+600=700", "+600,u+8", "+600,+8", "+600,+678", "+600r", "600,u+x", "u+x,600", "+600,"]) {
  test(`install rejects invalid numeric clause: ${mode}`, () => {
    assert.throws(() => parseMode(mode), /invalid mode/);
  });
}

test("install applies numeric clause lists to files and existing directories", async () => {
  const fs = await seed();
  for (const [mode, expected] of [["+600,u+x", 0o700], ["u+x,+600", 0o700], ["+600,-100", 0o600]] as const) {
    assert.deepEqual(await run(["-m", mode, "source", "target"], fs), { exitCode: 0, stdout: "", stderr: "" });
    assert.equal((await statFusePath(fs, "/target")).mode! & 0o7777, expected);
    const directory = `/dir-${mode}`;
    await mkdirFusePath(fs, directory, { mode: 0o6777 });
    assert.deepEqual(await run(["-d", "-m", mode, directory], fs), { exitCode: 0, stdout: "", stderr: "" });
    assert.equal((await statFusePath(fs, directory)).mode! & 0o7777, 0o6077 | expected);
  }
});
