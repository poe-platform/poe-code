import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { toByteSource } from "safe-bash-contracts";
import { IndexedDocument } from "safe-bash-diff-engine/document";
import { Budget } from "safe-bash-diff-engine/shared";
import { flags } from "./diff-options.js";
import { renderSideBySide } from "./indexed-output.js";
import { run } from "./helpers.test-support.js";

async function documents(right: string, signal = new AbortController().signal) {
  const budget = new Budget({
    command: "diff", args: [], cwd: "/", env: {}, fs: createMemoryFuseFileSystem(), signal,
    stdin: toByteSource(""), stdout: { async write() {} }, stderr: { async write() {} },
  }, {});
  const old = new IndexedDocument(budget), next = new IndexedDocument(budget);
  await old.load(toByteSource("a\n"));
  await next.load(toByteSource(right));
  return { old, next, budget, async close() { await old.close(); await next.close(); await budget.close(); } };
}

// Recorded ASCII layout: width, expanded right start, tabbed right start.
for (const [width, spaces, tabColumn] of [[10000, 5002, 5000], [100000, 50002, 50000]] as const) {
  for (const expand of [false, true]) for (const crs of [0, 1, 2]) {
    test(`bounded side indentation: width=${width}, expand=${expand}, CRs=${crs}`, async t => {
      const right = "b" + "\rc".repeat(crs) + "\n";
      const fixture = await documents(right);
      t.after(() => fixture.close());
      const indent = expand ? " ".repeat(spaces) : "\t".repeat(tabColumn / 8);
      const prefix = expand ? "a" + " ".repeat(spaces - 4) + "|  "
        : "a" + "\t".repeat(tabColumn / 8 - 1) + "      |\t";
      const expected = createHash("sha256").update(prefix + "b" + ("\r" + indent + "c").repeat(crs) + "\n").digest("hex");
      const repeat = String.prototype.repeat;
      let largestRepeat = 0, largestWrite = 0, outstanding = 0;
      t.mock.method(String.prototype, "repeat", function (this: string, count: number) {
        largestRepeat = Math.max(largestRepeat, this.length * count);
        assert.ok(this.length * count <= 4096, `padding allocation: ${count}`);
        return repeat.call(this, count);
      });
      const actual = createHash("sha256");
      await renderSideBySide(fixture.old, fixture.next, 1,
        async () => ({ oldStart: 0, newStart: 0, oldCount: 1, newCount: 1 }),
        flags(["-y", `-W${width}`, ...(expand ? ["-t"] : []), "old", "new"]), fixture.budget,
        async bytes => {
          assert.equal(outstanding, 0, "wait for each sink write");
          outstanding += bytes.length;
          largestWrite = Math.max(largestWrite, bytes.length);
          await Promise.resolve();
          actual.update(bytes);
          outstanding -= bytes.length;
        });
      assert.equal(actual.digest("hex"), expected);
      assert.ok(largestRepeat > 0 && largestRepeat <= 4096);
      assert.ok(largestWrite <= 4096, `retained output block: ${largestWrite}`);
      assert.equal(outstanding, 0);
    });
  }
}

for (const failure of ["cancel", "write", "work"] as const) {
  test(`right indentation stops between blocks on ${failure}`, async t => {
    const controller = new AbortController(), reason = new Error("injected padding failure");
    const fixture = await documents("b\rc\n", controller.signal);
    t.after(() => fixture.close());
    let afterCr = false, paddingWrites = 0, admitted = 0;
    const step = fixture.budget.step.bind(fixture.budget);
    t.mock.method(fixture.budget, "step", (amount = 1) => {
      step(amount);
      if (afterCr) {
        if (failure === "work" && admitted) throw reason;
        admitted += amount;
      }
    });
    await assert.rejects(renderSideBySide(fixture.old, fixture.next, 1,
      async () => ({ oldStart: 0, newStart: 0, oldCount: 1, newCount: 1 }),
      flags(["-y", "-t", "-W100000", "old", "new"]), fixture.budget,
      async bytes => {
        if (afterCr) {
          paddingWrites++;
          assert.equal(bytes.length, 4096);
          assert.equal(admitted, bytes.length, "charge before writing padding");
          await Promise.resolve();
          if (failure === "cancel") controller.abort(reason);
          if (failure === "write") throw reason;
        }
        if (bytes.includes(13)) afterCr = true;
      }), error => error === reason);
    assert.equal(paddingWrites, 1);
  });
}

for (const limit of ["maxOutputBytes", "maxWork"] as const) {
  test(`repeated CR indentation respects ${limit} atomically`, async () => {
    const result = await run("diff", ["-y", "-t", "-W10000", "old", "new"], {
      files: { old: "a\n", new: "b\rc\rd\n" }, options: { [limit]: 10000 },
    });
    assert.equal(result.exitCode, 2, result.stderr);
    assert.equal(result.stdout, "");
    assert.match(result.stderr, limit === "maxWork" ? /work limit exceeded/u : /output byte limit exceeded/u);
  });
}
