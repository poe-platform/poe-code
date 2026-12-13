import { describe, expect, it } from "vitest";
import { exerciseCallbackProof } from "./fixtures/final-async-proof.js";

describe("public reconstructed callback result proofs", () => {
  const expected = { same: true, calls: 1, value: 7 };

  it("recovers a joined data proof without starting another callback", async () => {
    const evidence = await exerciseCallbackProof("data");
    expect(evidence.original).toEqual(expected);
    expect(evidence.resumed).toEqual(expected);
    expect(evidence.callbackInvocations).toBe(1);
    expect(evidence.replayedCallbackIds).toHaveLength(1);
    expect(evidence.consumed).toBe(true);
  });

  it("preserves a returned source function and its aliases through a public proof", async () => {
    const evidence = await exerciseCallbackProof("function");
    expect(evidence.original).toEqual(expected);
    expect(evidence.resumed).toEqual(expected);
    expect(evidence.callbackInvocations).toBe(1);
    expect(evidence.replayedCallbackIds).toHaveLength(1);
    expect(evidence.consumed).toBe(true);
  });
});
