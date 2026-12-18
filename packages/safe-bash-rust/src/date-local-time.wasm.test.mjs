import assert from "node:assert/strict";
import test from "node:test";
import {RustWasmBash} from "./index.js";

// Recorded GNU date cases. No host date command or host timezone is used.
for (const now of [Date.UTC(2024, 0, 1), Date.UTC(2024, 6, 1)]) {
  test(`date resolves local dates independently of clock ${now}`, async t => {
    t.mock.timers.enable({apis: ["Date"], now});
    const shell = new RustWasmBash({cwd: "/", env: {TZ: "America/New_York"}, forceNative: true});
    try {
      const cases = [
        ["2024-01-05 00:00", "1704430800 2024-01-05 00:00:00 -0500"],
        ["2024-07-05 00:00", "1720152000 2024-07-05 00:00:00 -0400"],
        ["2024-11-03 01:30", "1730611800 2024-11-03 01:30:00 -0400"],
        ["2024-11-03 01:30 -0500", "1730615400 2024-11-03 01:30:00 -0500"],
        ["2024-01-05 00:00 -0400", "1704427200 2024-01-04 23:00:00 -0500"],
        ["2024-01-05 00:00 UTC", "1704412800 2024-01-04 19:00:00 -0500"],
        ["@1704430800", "1704430800 2024-01-05 00:00:00 -0500"],
        ["2024-03-10 02:30 -0500", "1710055800 2024-03-10 03:30:00 -0400"],
      ];
      for (const [input, expected] of cases) {
        const result = await shell.exec(`date -d '${input}' '+%s %F %T %z'`);
        assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, `${expected}\n`, ""], input);
      }
      const batch = await shell.exec("date -f - '+%s %F %T %z'", {stdin: cases.map(([input]) => input).join("\n") + "\n"});
      assert.deepEqual([batch.exitCode, batch.stdout, batch.stderr], [0, cases.map(([, expected]) => expected).join("\n") + "\n", ""]);
      for (const option of ["-d '2024-03-10 02:30'", "-f -"]) {
        const gap = await shell.exec(`date ${option} '+%s'`, {stdin: "2024-03-10 02:30\n"});
        assert.deepEqual([gap.exitCode, gap.stdout, gap.stderr], [1, "", "date: unsupported or invalid date: 2024-03-10 02:30\n"]);
      }
      const mixed = await shell.exec("date -f - '+%s'", {stdin: "2024-03-10 02:30\n2024-07-05 00:00\n"});
      assert.deepEqual([mixed.exitCode, mixed.stdout, mixed.stderr], [1, "1720152000\n", "date: unsupported or invalid date: 2024-03-10 02:30\n"]);
      const utc = await shell.exec("date -u -d '2024-07-05 00:00' '+%s %F %T %z'");
      assert.deepEqual([utc.exitCode, utc.stdout, utc.stderr], [0, "1720137600 2024-07-05 00:00:00 +0000\n", ""]);
      const reference = await shell.exec("touch -d @1704430800 reference; date -r reference '+%s %F %T %z'");
      assert.deepEqual([reference.exitCode, reference.stdout, reference.stderr], [0, cases[0][1] + "\n", ""]);
      assert.equal(shell._companion, null);
    } finally { await shell.dispose(); }
  });
}
