import { vi } from "vitest";

// These fixtures exercise archive contents, not host timer scheduling.
vi.mock("@poe-code/office-package", async importOriginal => {
  const actual = await importOriginal<typeof import("@poe-code/office-package")>();
  return { ...actual, createZipCodec(...[runtime, profile]: Parameters<typeof actual.createZipCodec>) {
    return actual.createZipCodec(runtime ?? {
      compression: actual.createCompressionCodec(),
      fail(message: string): never { throw new actual.CodecError(message); },
      async yieldTurn(signal: AbortSignal) {
        signal.throwIfAborted();
        await Promise.resolve();
        signal.throwIfAborted();
      }
    }, profile);
  } };
});

vi.mock("../../src/budget.js", async importOriginal => {
  const budget = await importOriginal<typeof import("safe-bash-docx-engine/budget")>();
  return { ...budget, DocumentBudget: class extends budget.DocumentBudget {
    constructor(limits?: Partial<import("safe-bash-docx-engine/budget").DocumentLimits>, signal?: AbortSignal,
      yieldTurn = async (signal: AbortSignal) => {
        signal.throwIfAborted();
        await Promise.resolve();
        signal.throwIfAborted();
      }) {
      super(limits, signal, yieldTurn);
    }
  } };
});
