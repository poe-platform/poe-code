import {expect, it, onTestFinished, vi} from "vitest";
import {Budget, run} from "./index.js";
import {runResources} from "./interp/resources.js";

it("interrupts a pending host operation after it catches a fatal guest callback error", async () => {
  const controller = new AbortController();
  onTestFinished(() => controller.abort());
  const execution = run("return await host(() => { for (;;) {} });", {
    signal: controller.signal,
    budget: new Budget({maxSteps: 200}),
    bindings: {host: async (callback: () => Promise<unknown>) => {
      try {await callback();} catch { /* The host keeps its own operation pending. */ }
      return await new Promise(() => {});
    }}
  });
  await expect(execution).rejects.toMatchObject({code: "budgetExceeded", budget: "steps"});
});

it("disposes host resources when a fatal callback interrupts a pending operation", async () => {
  const controller = new AbortController();
  onTestFinished(() => controller.abort());
  const cleanup = vi.fn();
  const execution = run("return await host(() => Array(4));", {
    signal: controller.signal,
    budget: new Budget({arrayLength: 3}),
    bindings: {host: async (callback: () => Promise<unknown>) => {
      runResources.getStore()!.add(async () => {cleanup();});
      try {await callback();} catch { /* Keep the host operation pending after its callback fails. */ }
      return await new Promise(() => {});
    }}
  });
  await expect(execution).rejects.toMatchObject({code: "budgetExceeded", budget: "arrayLength"});
  expect(cleanup).toHaveBeenCalledOnce();
});

it("lets the host handle an ordinary guest callback exception", async () => {
  const execution = run('return await host(() => { throw new TypeError("ordinary"); });', {
    bindings: {host: async (callback: () => Promise<unknown>) => {
      try {await callback();} catch (error) {return error instanceof TypeError ? "handled" : "wrong error";}
    }}
  });
  await expect(execution).resolves.toMatchObject({ok: true, returnValue: "handled"});
});
