import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { evalSyncDate } from "safe-bash-command-date/date";
import { createDateCommands } from "../../src/commands/date/index.js";
import { CommandRegistry } from "../../src/contracts/index.js";
import { Shell } from "../../src/shell/index.js";

test("bundled date accepts GNU input items through shell and synchronous evaluation", async () => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem(), commands: new CommandRegistry(createDateCommands({
    clock: () => 1704458096123,
  })) });
  try {
    const input = '1 day (report (UTC)) 1234 2024-01-05';
    const result = await shell.exec(`date -u -d '${input}' +%FT%T`);
    assert.deepEqual({ exitCode: result.exitCode, stdout: result.stdout, stderr: result.stderr }, {
      exitCode: 0, stdout: "2024-01-06T12:34:00\n", stderr: "",
    });
    assert.equal(evalSyncDate(["-u", "-d", input, "+%FT%T"], undefined), result.stdout);

    const weekdays = await shell.exec("date -u -d 'Fri' +%F; date -u -d 'third monday' +%F");
    assert.equal(weekdays.exitCode, 0);
    assert.equal(weekdays.stderr, "");
    assert.equal(weekdays.stdout, "2024-01-05\n2024-01-22\n");

    const timezone = await shell.exec(`date -u -d 'TZ="EST5EDT,M3.2.0,M11.1.0" 2024-07-05 12:00' +%FT%T`);
    assert.equal(timezone.exitCode, 0);
    assert.equal(timezone.stderr, "");
    assert.equal(timezone.stdout, "2024-07-05T16:00:00\n");

    const invalid = await shell.exec("date -u -d '2024-01-05 2460' +%F");
    assert.equal(invalid.exitCode, 1);
    assert.equal(invalid.stdout, "");
    assert.match(invalid.stderr, /invalid calendar date or time/);
  } finally {
    await shell.dispose();
  }
});
