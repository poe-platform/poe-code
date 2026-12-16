import assert from "node:assert/strict";
import { test } from "node:test";
import { createBoundedRegexProvider } from "./execution/bounded-provider.js";
import { RegexExecutor } from "./execution/portable.js";
import { defaults, exprMatchCeilings, trustedWorkerRequests, type ExprMatchReply } from "./execution/protocol.js";

// C/POSIX BRE matches bytes: a dot consumes one byte, including part of UTF-8.
for (const trusted of [false, true]) {
  test(`expr byte matching through ${trusted ? "synchronous" : "asynchronous"} provider transport`, async context => {
    const worker = createBoundedRegexProvider().createWorker(defaults);
    context.after(() => worker.terminate());
    await Promise.resolve();
    let id = 0;
    for (const [subject, pattern, end, capture] of [
      [new TextEncoder().encode("abc"), ".", 1, null],
      [new TextEncoder().encode("é"), ".", 1, null],
      [new TextEncoder().encode("é"), "é", 2, null],
      [Uint8Array.of(255), ".", 1, null],
      [new TextEncoder().encode("é"), "\\(.\\)", 1, { start: 0, end: 1 }],
      [new TextEncoder().encode("é"), "[[:alpha:]]", null, null],
      [new TextEncoder().encode("é"), "z", null, null],
    ] as const) {
      const request = {
        id: ++id,
        descriptor: { kind: "expr-match" as const, pattern: new TextEncoder().encode(pattern), profile: "byte" as const, limits: exprMatchCeilings },
        rows: [{ bytes: subject, all: false, terminated: false }],
      };
      if (trusted) trustedWorkerRequests.add(request);
      const reply = new Promise<ExprMatchReply>(resolve => {
        const listener = (value: unknown) => {
          worker.off("message", listener);
          resolve(value as ExprMatchReply);
        };
        worker.on("message", listener);
      });
      worker.postMessage(request);
      const result = await reply;
      assert.ok("result" in result, JSON.stringify(result));
      assert.deepEqual(result.result.overall, end === null ? null : { start: 0, end });
      assert.equal(result.result.matched, end !== null);
      assert.deepEqual(result.result.capture, capture);
      assert.equal(result.result.hasCapture, capture !== null);
    }
  });
}

test("expr byte input retains work limits and UTF-8 scalar matching", async context => {
  const executor = new RegexExecutor(createBoundedRegexProvider());
  context.after(() => executor.dispose());
  const session = executor.open(new AbortController().signal);
  context.after(() => session.close());
  const descriptor = { kind: "expr-match" as const, pattern: Uint8Array.of(46), profile: "byte" as const, limits: exprMatchCeilings };
  const subject = new TextEncoder().encode("é");
  const result = await session.matchExpr(descriptor, subject);
  assert.deepEqual(result.overall, { start: 0, end: 1 });
  assert.deepEqual((await session.matchExpr({ ...descriptor, profile: "utf8-scalar" }, subject)).overall, { start: 0, end: 2 });
  await assert.rejects(session.matchExpr({ ...descriptor, limits: { ...exprMatchCeilings, maxSteps: result.steps - 1 } }, subject), { category: "limit" });
  await assert.rejects(session.matchExpr({ ...descriptor, limits: { ...exprMatchCeilings, maxSubjectBytes: 1 } }, subject), { category: "limit" });
});
