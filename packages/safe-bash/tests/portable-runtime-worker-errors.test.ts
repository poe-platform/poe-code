import assert from "node:assert/strict";
import { test } from "node:test";
import { portableRuntime } from "./helpers/portable-runtime.js";

test("portable workers preserve thrown errors and arbitrary values", async () => {
  for (const [source, expected] of [
    ['"worker failure"', "worker failure"],
    ['({ message: "worker failure", detail: 7 })', { message: "worker failure", detail: 7 }],
    ["null", null],
    ['new Error("worker failure")', new Error("worker failure")]
  ] as const) {
    const { api } = await portableRuntime(`
      export const failure = new Promise(resolve => {
        const url = URL.createObjectURL(new Blob([${JSON.stringify(`throw ${source};`)}]));
        const worker = new Worker(url);
        worker.onerror = error => {
          URL.revokeObjectURL(url);
          worker.terminate();
          resolve(error);
        };
      });
    `);
    const failure: unknown = await Reflect.get(api, "failure");
    if (expected instanceof Error) {
      assert.ok(failure instanceof Error);
      assert.equal(failure.name, expected.name);
      assert.equal(failure.message, expected.message);
    } else {
      assert.deepEqual(failure, expected);
    }
  }
});
