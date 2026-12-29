import { expect, it } from "vitest";
import type { RunSnapshot } from "../run.js";
import { HostCallJournal } from "./host-call.js";
import { PromiseReplay, promiseReplayContext } from "./promise-replay.js";
import legacyScheduling from "../../test/fixtures/imported-promise-scheduling-v9.json" with {type: "json"};

it("accepts the recorded legacy imported Promise scheduling trace", () => {
  const snapshot = structuredClone(legacyScheduling) as RunSnapshot;
  const scheduling = new PromiseReplay(snapshot.promiseReplay);
  expect(() => promiseReplayContext.run(scheduling, () =>
    new HostCallJournal(snapshot.sourceHash, [], undefined, snapshot.replay)
  )).not.toThrow();
});

it("rejects an unreachable scheduled imported Promise before replay starts", () => {
  const snapshot = structuredClone(legacyScheduling) as RunSnapshot;
  const outcome = snapshot.replay!.calls.find(call => call.outcome?.data.nodes.some(
    node => node.kind === "settled-imported-promise" && node.scheduleId !== undefined
  ))!.outcome!;
  outcome.data.root = null;
  const scheduling = new PromiseReplay(snapshot.promiseReplay);
  expect(() => promiseReplayContext.run(scheduling, () =>
    new HostCallJournal(snapshot.sourceHash, [], undefined, snapshot.replay)
  )).toThrow(/scheduling|unreachable/i);
});

it.each(["removed", "outer-id", "out-of-range", "duplicate"] as const)(
  "rejects %s imported scheduling metadata before replay starts", mutation => {
    const snapshot = structuredClone(legacyScheduling) as RunSnapshot;
    const outcome = snapshot.replay!.calls.find(call => call.outcome?.data.nodes.some(
      node => node.kind === "settled-imported-promise" && node.scheduleId !== undefined
    ))!.outcome!;
    const node = outcome.data.nodes.find(node => node.kind === "settled-imported-promise")!;
    if (node.kind !== "settled-imported-promise") throw new Error("Expected imported Promise");
    expect(node.scheduleId).toBe(2);
    if (mutation === "removed") delete node.scheduleId;
    if (mutation === "outer-id") node.scheduleId = 1;
    if (mutation === "out-of-range") node.scheduleId = snapshot.promiseReplay!.promises + 1;
    if (mutation === "duplicate") outcome.data.nodes.push(structuredClone(node));
    const scheduling = new PromiseReplay(snapshot.promiseReplay);
    expect(() => promiseReplayContext.run(scheduling, () =>
      new HostCallJournal(snapshot.sourceHash, [], undefined, snapshot.replay)
    )).toThrow(/scheduling/i);
  }
);
