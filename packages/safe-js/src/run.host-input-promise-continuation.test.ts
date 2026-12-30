import {expect, it} from "vitest";
import {Budget, dump, run, type RunOptions} from "./index.js";

it.each([false, true].flatMap(extension => [false, true].flatMap(property => [false, true].map(rejected => ({extension, property, rejected})))))( 
  "recovers a pending host input during initialization (extension=$extension, property=$property, rejected=$rejected)", async ({extension, property, rejected}) => {
    const input = Object.assign(new Promise<number>(() => {}), property ? {large: "x".repeat(256)} : {});
    const source = `const value = await input.then(x => ["fulfilled", x], e => ["rejected", e]); return [...value, input === alias, ${property ? "input.large" : "blocker"}.length]`;
    const options = {extensions: extension ? [] : undefined, bindings: {input, blocker: "x".repeat(256), alias: input},
      hostInputIdentity: {id: () => "input", resolve: () => input}, budget: new Budget({stringLength: 128})};
    const task = run(source, options);
    await expect(task).rejects.toMatchObject({budget: "stringLength"});
    const snapshot = JSON.parse(await dump(task, {onFailure: "checkpoint"}));
    const replacement = new Promise<number>(() => {});
    const hostCallResumeProvider: RunOptions["hostCallResumeProvider"] = request => ({callId: request.callId,
      sourceHash: request.sourceHash, moduleId: request.moduleId, operation: request.operation,
      argumentDigest: request.argumentDigest, outcome: rejected ? {status: "rejected", reason: 7} : {status: "fulfilled", value: 7}});
    expect(await run(source, {snapshot, extensions: options.extensions, hostCallResumeProvider,
      bindings: {alias: replacement}, hostInputIdentity: {id: () => "input", resolve: () => replacement}}))
      .toMatchObject({ok: true, returnValue: [rejected ? "rejected" : "fulfilled", 7, true, 256]});
  }
);

it.each([false, true])("preserves a pending input across two successive initialization failures (extension=%s)", async extension => {
  const input = Object.assign(new Promise<number>(() => {}), {large: "x".repeat(256)});
  const source = "return [await input, input === alias, input.large.length, blocker.length]";
  const task = run(source, {extensions: extension ? [] : undefined,
    bindings: {input, blocker: "y".repeat(512), alias: input}, budget: new Budget({stringLength: 128}),
    hostInputIdentity: {id: () => "input", resolve: () => input}});
  await expect(task).rejects.toMatchObject({budget: "stringLength"});
  let snapshot = JSON.parse(await dump(task, {onFailure: "checkpoint"}));
  for (let cycle = 0; cycle < 2; cycle++) {
    const replacement = new Promise<number>(() => {});
    const resumed = run(source, {snapshot, extensions: extension ? [] : undefined,
      budget: new Budget({stringLength: cycle === 0 ? 384 : 1024}),
      bindings: {blocker: "y".repeat(512), alias: replacement},
      hostInputIdentity: {id: () => "input", resolve: () => replacement},
      hostCallResumeProvider: request => ({callId: request.callId, sourceHash: request.sourceHash,
        moduleId: request.moduleId, operation: request.operation, argumentDigest: request.argumentDigest,
        outcome: {status: "fulfilled", value: 7}})});
    if (cycle === 0) {
      await expect(resumed).rejects.toMatchObject({code: "budgetExceeded"});
      snapshot = JSON.parse(await dump(resumed, {onFailure: "checkpoint"}));
    } else expect(await resumed).toMatchObject({ok: true, returnValue: [7, true, 256, 512]});
  }
});
