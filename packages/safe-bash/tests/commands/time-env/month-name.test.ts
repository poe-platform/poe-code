import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFileSystem } from "../../../src/fs/memory/index.js";
import { agentCommands } from "../../../src/plugins/index.js";
import { Shell } from "../../../src/shell/index.js";

for (const [script, expected] of [
  ["date -u -d 'Tue Nov 14 22:13:20 2023' +%s", "1700000000\n"],
  ['date -u -d "$(date -u -d @1700000000 \'+%c\')" +%F', "2023-11-14\n"],
] as const) {
  test(`Shell date parses asctime layout: ${script}`, async () => {
    const shell = new Shell({ fs: (createMemoryFileSystem()).fuse!, cwd: "/work" }).use(agentCommands());
    try {
      const result = await shell.exec(script);
      assert.equal(result.stdout, expected);
      assert.equal(result.stderr, "");
      assert.equal(result.exitCode, 0);
    } finally { await shell.dispose(); }
  });
}

test("Shell date accepts month-name dates and its default UTC output", async () => {
  const shell = new Shell({ fs: (createMemoryFileSystem()).fuse!, cwd: "/work" }).use(agentCommands());
  try {
    const result = await shell.exec("date -u -d 'Jan 5 2024' +%F; date -u -d '5 Jan 2024' +%F; date -u -d '5-Jan-2024' +%F; date -u -d 'January 5, 2024 3pm' +%FT%T; date -u -d 'Fri Jan  5 10:20:30 UTC 2024' +%s");
    assert.equal(result.stdout, "2024-01-05\n2024-01-05\n2024-01-05\n2024-01-05T15:00:00\n1704450030\n");
    assert.equal(result.stderr, "");
    assert.equal(result.exitCode, 0);
    const roundTrip = await shell.exec('stamp=$(date -u -d @1704450030); date -u -d "$stamp" +%s');
    assert.equal(roundTrip.stdout, "1704450030\n");
    assert.equal(roundTrip.stderr, "");
    assert.equal(roundTrip.exitCode, 0);
  } finally { await shell.dispose(); }
});


test("Shell date accepts weekday prefixes before explicit dates", async () => {
  const shell = new Shell({ fs: (createMemoryFileSystem()).fuse!, cwd: "/work" }).use(agentCommands());
  try {
    const result = await shell.exec("date -u -d 'Fri, 5 Jan 2024' +%F; date -u -d 'Friday January 5 2024' +%F; date -u -d 'fri 2024-01-05' +%F");
    assert.equal(result.stdout, "2024-01-05\n2024-01-05\n2024-01-05\n");
    assert.equal(result.stderr, "");
    assert.equal(result.exitCode, 0);
  } finally { await shell.dispose(); }
});
