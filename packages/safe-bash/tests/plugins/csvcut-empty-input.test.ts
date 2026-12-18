import assert from "node:assert/strict";
import test from "node:test";
import { cutCsv, parseCsvRecords } from "../../src/commands/csvcut/index.js";

for (const api of ["cutCsv", "parseCsvRecords"] as const) {
  test(`bundled ${api} cancels an empty producer on a host turn`, async () => {
    const controller = new AbortController();
    const reason = new Error("cancel empty input");
    let pulls = 0;
    let retired = 0;
    const source = async function* () {
      try {
        for (; pulls < 8192; pulls++) yield new Uint8Array();
        throw new Error("input sentinel reached");
      } finally { retired++; }
    };
    const timer = setImmediate(() => controller.abort(reason));
    try {
      const stream = api === "cutCsv"
        ? cutCsv(source, {}, { signal: controller.signal })
        : parseCsvRecords(source, { signal: controller.signal });
      await assert.rejects(stream.next(), error => error === reason);
      assert.ok(pulls < 8192);
      assert.equal(retired, 1);
    } finally { clearImmediate(timer); }
  });
}
