import { expect, it, vi } from "vitest";
import { run } from "../run.js";
import * as properties from "./guest-proxy-set.js";

it("shares one call context across array-method writes", async () => {
  const write = vi.spyOn(properties, "sandboxSetProperty");
  try {
    const result = await run(`
    const seen=[], values=[0,0];
    Object.defineProperty(values,"0",{set(value){seen.push([0,value,this===values])}});
    Object.defineProperty(values,"1",{set(value){seen.push([1,value,this===values])}});
    values.fill(7);
    return seen;
  `);
    expect(result).toMatchObject({ok: true, returnValue: [[0,7,true],[1,7,true]]});
    const calls = write.mock.calls.filter(([, , value]) => value === 7);
    expect(calls).toHaveLength(2);
    expect(calls[0][5]).toBeDefined();
    expect(calls[0][5]).toBe(calls[1][5]);
  } finally { write.mockRestore(); }
});
