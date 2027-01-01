import assert from "node:assert/strict";
import { createHook } from "node:async_hooks";
import test from "node:test";
import { arraysExtension } from "../../../../src/shell/extensions/arrays/index.js";
import { mapfileExtension } from "../../../../src/shell/extensions/mapfile/index.js";
import { ShellInput } from "../../../../src/shell/input.js";
import { setup } from "../../helpers.js";

for (const flags of ["", "-C mark -c100000", "-C mark -c128"]) {
  test(`mapfile extension batches buffered records (${flags || "no callback"})`, async context => {
    const counts: number[][] = [];
    for (const lines of [256, 2048]) {
      const pair: number[] = [];
      for (const extension of [false, true]) {
        const { shell } = setup({ extensions: [arraysExtension(), ...(extension ? [mapfileExtension()] : [])] });
        let promises = 0;
        const hook = createHook({ init(_id, type) { if (type === "PROMISE") promises++; } });
        try {
          hook.enable();
          const result = await shell.exec(`mark() { say "$1:$2:\${#rows[@]}"; }; mapfile -t ${flags} rows; say "\${#rows[@]}"`, { stdin: "aa\n".repeat(lines) });
          hook.disable();
          assert.equal(result.exitCode, 0, result.stderr);
          assert.equal(result.stderr, "");
          const callbacks = flags.endsWith("-c128")
            ? Array.from({ length: lines / 128 }, (_, i) => `${(i + 1) * 128 - 1}:aa:${(i + 1) * 128 - 1}\n`).join("") : "";
          assert.equal(result.stdout, callbacks + `${lines}\n`);
          pair.push(promises);
        } finally { hook.disable(); await shell.dispose(); }
      }
      counts.push(pair);
    }
    context.diagnostic(`promise counts [core with arrays, extension]: ${JSON.stringify(counts)}`);
    const growth = counts[1]![1]! - counts[0]![1]!;
    const coreGrowth = counts[1]![0]! - counts[0]![0]!;
    assert.ok(growth < coreGrowth + 1024, `extension promise growth ${growth}, core ${coreGrowth}`);
  });
}

for (const flags of ["", "-s8192"]) test(`buffered mapfile batches yield before draining input (${flags || "assign"})`, async context => {
  const { shell } = setup({ extensions: [mapfileExtension()] });
  context.after(() => shell.dispose());
  const controller = new AbortController();
  const read = ShellInput.prototype.tryRecordSync;
  let records = 0;
  context.mock.method(ShellInput.prototype, "tryRecordSync", function(this: ShellInput, ...args: Parameters<typeof read>) {
    const record = read.apply(this, args);
    if (record) {
      if (++records === 1) setImmediate(() => controller.abort(false));
    }
    return record;
  });
  await assert.rejects(shell.exec(`mapfile -t ${flags} rows`, { stdin: "aa\n".repeat(8192), signal: controller.signal }), reason => reason === false);
  assert.ok(records > 0 && records < 128, `processed ${records} records before yielding`);
});
