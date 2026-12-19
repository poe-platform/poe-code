import { execFileSync } from "node:child_process";
import { test } from "node:test";

test("small session literals release surrounding uncached scripts across turns", context => {
  const output = execFileSync(process.execPath, ["--expose-gc", "--import", "tsx", "--input-type=module", "-e", `
    import assert from "node:assert/strict";
    import { setup } from ${JSON.stringify(new URL("./helpers.ts", import.meta.url).href)};
    const { shell } = setup();
    const session = shell.createSession();
    const names = Array.from({ length: 24 }, (_, index) => "k" + index);
    async function heap() {
      await session.exec(":");
      await new Promise(setImmediate);
      global.gc();
      global.gc();
      return process.memoryUsage().heapUsed;
    }
    async function assign(index, padding, prefix) {
      const value = prefix + index;
      const result = await session.exec(names[index] + "=" + value + " #" + index + "x".repeat(padding));
      assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, "", ""]);
      assert.equal(session.state.variables[names[index]], value);
    }
    try {
      for (let index = 0; index < names.length; index++) await assign(index, 32, "report_summary_key_");
      const baseline = await heap();
      const growth = {};
      for (let index = 0; index < names.length; index++) {
        await assign(index, 512 * 1024, "report_summary_key_");
        if ((index + 1) % 12 === 0) growth["assigned" + (index + 1)] = await heap() - baseline;
      }
      const result = await session.exec("say " + names.map(name => "$" + name).join(" "));
      assert.deepEqual([result.exitCode, result.stdout, result.stderr],
        [0, names.map((_, index) => "report_summary_key_" + index).join(" ") + "\\n", ""]);
      for (let index = 0; index < names.length; index++) await assign(index, 0, "replacement_key_");
      growth.overwritten = await heap() - baseline;
      for (let index = 0; index < names.length; index++) await assign(index, 512 * 1024, "report_summary_key_");
      growth.refilled = await heap() - baseline;
      const cleared = await session.exec("unset " + names.join(" "));
      assert.deepEqual([cleared.exitCode, cleared.stdout, cleared.stderr], [0, "", ""]);
      for (const name of names) assert.equal(session.state.variables[name], undefined);
      growth.unset = await heap() - baseline;
      console.log(JSON.stringify(growth));
      assert.ok(Object.values(growth).every(bytes => bytes < 3 * 1024 * 1024), JSON.stringify(growth));
    } finally {
      await session.dispose();
      await shell.dispose();
    }
  `], { encoding: "utf8", stdio: "pipe" });
  context.diagnostic(output.trim());
});
