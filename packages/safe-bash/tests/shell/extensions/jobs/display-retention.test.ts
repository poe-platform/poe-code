import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import test from "node:test";
import { setup } from "../../helpers.js";

test("listed background job names release comments from completed session turns", () => {
  execFileSync(process.execPath, ["--expose-gc", "--import", "tsx", "--input-type=module", "-e", `
    import assert from "node:assert/strict";
    import { setup } from ${JSON.stringify(new URL("../../helpers.ts", import.meta.url).href)};
    const { shell } = setup({ backgroundJobs: true });
    const session = shell.createSession();
    async function batch(label, length) {
      for (let index = 0; index < 16; index++) {
        const result = await session.exec(label + " & # " + "a".repeat(length));
        assert.equal(result.exitCode, 0, result.stderr);
        assert.equal(result.stderr, "");
      }
      await new Promise(resolve => setImmediate(resolve));
      global.gc();
      global.gc();
      return process.memoryUsage().heapUsed;
    }
    try {
      assert.equal((await session.exec("measurement_record_(){ :; }; id(){ :; }")).exitCode, 0);
      await batch("measurement_record_", 32);
      const control = await batch("id measurement_row1", 1024 * 1024);
      const retained = await batch("measurement_record_", 1024 * 1024) - control;
      assert.ok(retained < 3 * 1024 * 1024, "job names retained " + retained + " bytes");
      const listing = await session.exec("jobs");
      assert.equal(listing.exitCode, 0, listing.stderr);
      assert.equal(listing.stderr, "");
      assert.equal(listing.stdout, Array.from({ length: 48 }, (_, index) => {
        const marker = index === 47 ? "+" : index === 46 ? "-" : " ";
        const label = index >= 16 && index < 32 ? "id measurement_row1" : "measurement_record_";
        return "[" + (index + 1) + "]" + marker + "  " + "Done".padEnd(24) + label + "\\n";
      }).join(""));
      assert.equal((await session.exec("wait %48; wait; :")).exitCode, 0);
      assert.equal((await session.exec("jobs")).stdout, "");
      assert.equal((await session.exec("measurement_record_; id")).exitCode, 0);
    } finally { await session.dispose(); await shell.dispose(); }
  `], { stdio: "pipe" });
});

test("retained job names preserve Unicode spelling and completion status", async context => {
  const { shell } = setup({ backgroundJobs: true });
  const session = shell.createSession();
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  shell.register({ name: "measurement_record_", async execute() {
    await gate;
    return { exitCode: 7 };
  } });
  context.after(async () => { release(); await shell.dispose(); });
  const label = "measurement_record_ 'café 🙂'";
  const started = await session.exec(label + " & # unrelated comment");
  assert.equal(started.exitCode, 0, started.stderr);
  const listing = await session.exec("jobs");
  assert.equal(listing.stdout, "[1]+  " + "Running".padEnd(24) + label + " &\n");
  assert.equal(listing.stderr, "");
  release();
  const waited = await session.exec("wait %measurement_record_");
  assert.equal(waited.exitCode, 7, waited.stderr);
  assert.equal(waited.stderr, "");
});
