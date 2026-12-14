import { expect, it, vi } from "vitest";
import { cosNumber, cosString } from "../ast.js";
import { parseContentSteps } from "./parser.js";

it("emits state events without a generator just to forward each event", () => {
  const work = parseContentSteps();
  const prototype = Object.getPrototypeOf(Object.getPrototypeOf((function* () {})())) as Generator;
  const next = vi.spyOn(prototype, "next");
  let resumes: number;
  const events = [];
  try {
    work.next();
    for (let i = 0; i < 100; i++) {
      events.push(work.next({ operator: "w", operands: [cosNumber(i)] }).value);
      work.next();
    }
    resumes = next.mock.calls.length;
  } finally { next.mockRestore(); work.return(); }
  expect(events).toEqual(Array.from({ length: 100 }, (_, i) => ({
    kind: "event", event: { kind: "state-op", operator: "w", operands: [cosNumber(i)] }
  })));
  expect(resumes).toBe(201);
});

it("keeps incremental text fragments independent through group and end boundaries", () => {
  const work = parseContentSteps();
  work.next();
  expect(work.next({ operator: "BT", operands: [] }).value).toEqual({ kind: "operator" });
  const first = work.next({ operator: "Tj", operands: [cosString("first")] }).value;
  work.next();
  const second = work.next({ operator: "Tj", operands: [cosString("second")] }).value;
  work.next();
  expect(work.next({ operator: "q", operands: [] }).value).toMatchObject({
    kind: "event", event: { kind: "begin-group", group: { kind: "graphics-group" } }
  });
  work.next();
  expect(work.next({ operator: "ET", operands: [] }).value).toEqual({
    kind: "event", event: { kind: "text-object", commands: [], continuation: true, end: true }
  });
  expect(first).toEqual({ kind: "event", event: {
    kind: "text-object", commands: [{ kind: "show-text", token: cosString("first") }], end: false
  } });
  expect(second).toEqual({ kind: "event", event: {
    kind: "text-object", commands: [{ kind: "show-text", token: cosString("second") }], continuation: true, end: false
  } });
  work.return();
});
