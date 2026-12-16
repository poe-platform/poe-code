import assert from "node:assert/strict";
import { test } from "node:test";
import { setup } from "./helpers.js";
import { basicCommands } from "../../src/commands/basic.js";
import { createChecksumCommands, evalSyncChecksum } from "../../src/commands/bytes/checksums/index.js";

const manifest = "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855  -\n";

test("checksum adapter defers a stdin manifest that names stdin", () => {
  assert.equal(evalSyncChecksum("sha256sum", new TextEncoder().encode(manifest), ["-c"]), undefined);
});

test("checksum verification preserves failure through a pipeline substitution", async context => {
  const { shell, commands } = setup();
  context.after(() => shell.dispose());
  for (const command of [...basicCommands(), ...createChecksumCommands()]) commands.register(command);
  const result = await shell.exec(`checked=$(printf '%s' '${manifest}' | sha256sum -c); status=$?; printf '%s:%s\\n' "$status" "$checked"`);
  assert.equal(result.stdout, "1:\n");
  assert.equal(result.stderr, "sha256sum: 'standard input': no properly formatted checksum lines found\n");
  assert.equal(result.exitCode, 0);
});
