import { expect, it } from "vitest";
import { declareHostOperation, dump, run } from "./index.js";

it.each([false, true].flatMap(extensions => [false, true].flatMap(async =>
  ["body", "parameter", "nested"].map(stage => ({extensions, async, stage}))))) (
  "restores entry-point call frames ($extensions/$async/$stage)", async ({extensions, async, stage}) => {
    const source = `let prefix = 1;
      function nested() { prefix++; mark(); return 7; }
      export default ${async ? "async" : ""} function(${stage === "parameter" ? "n = (prefix++, mark(), 7)" : ""}) {
        ${stage === "body" ? "prefix++; mark(); const n = 7;" : stage === "nested" ? "const n = nested();" : ""}
        try { return [prefix, n]; } finally { prefix++; }
      }`;
    const entered = Promise.withResolvers<void>();
    const options = {...(extensions ? {extensions: []} : {}), entryPointArgs: []};
    const original = run(source, {...options, bindings: {mark: declareHostOperation(() => entered.resolve(), "re-issue")}});
    await Promise.race([entered.promise, original.then(() => { throw new Error("Finished before checkpoint"); })]);
    let snapshot;
    try {
      await original.pause();
      snapshot = JSON.parse(await dump(original));
      expect(original.executionState).toBe("paused");
    } finally {
      original.resume();
      expect(await original).toMatchObject({ok: true, returnValue: [2, 7]});
    }
    for (let cycle = 0; cycle < 2; cycle++) {
      expect(await run(source, {...options, snapshot, bindings: {
        mark: declareHostOperation(() => { throw new Error("Repeated entry prefix"); }, "re-issue")
      }})).toMatchObject({ok: true, returnValue: [2, 7]});
    }
  }
);
