import { describe, expect, it, vi } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/fs/memory";
import { writeFuseFile } from "@poe-code/safe-fs";
import { Shell } from "../../src/shell/shell.js";
import { createStandardCommandsWithGrep } from "../../src/commands/standard.js";


function allocationGuard(): number[] {
  const requests: number[] = [];
  vi.stubGlobal("Uint8Array", new Proxy(Uint8Array, {
    construct(target, args, newTarget) {
      const length: unknown = args[0];
      if (typeof length === "number") {
        requests.push(length);
        if (length > 1024 * 1024) throw new RangeError("review allocation guard: no large allocation performed");
      }
      return Reflect.construct(target, args, newTarget);
    },
  }));
  return requests;
}
describe("native filesystem read allocation boundaries", () => {
    it.each([
        { script: "head -c 9007199254740991 /file", maximum: 65536, output: "inside\n" },
        { script: "cmp -n 9007199254740991 /file /equal", maximum: 4096, output: "" },
        { script: "cat < /file", maximum: 65536, output: "inside\n" },
    ])("keeps native shell reads bounded for $script", async ({ script, maximum, output }) => {
        const memory = createMemoryFuseFileSystem();
        await writeFuseFile(memory, "/file", new TextEncoder().encode("inside\n"));
        await writeFuseFile(memory, "/equal", new TextEncoder().encode("inside\n"));
        const native = memory;
        const reads = vi.spyOn(native, "read");
        const shell = new Shell({ fs: native });
        for (const definition of createStandardCommandsWithGrep({}, []))
            shell.commands.register(definition);
        const requests = allocationGuard();
        try {
            const result = await shell.exec(script);
            expect(result.exitCode).toBe(0);
            expect(result.stdout).toBe(output);
            expect(result.stderr).toBe("");
            expect(reads.mock.calls.length).toBeGreaterThan(0);
            expect(Math.max(...reads.mock.calls.map(call => call[3]))).toBeLessThanOrEqual(maximum);
            expect(requests).not.toContain(Number.MAX_SAFE_INTEGER);
        }
        finally {
            vi.unstubAllGlobals();
            await shell.dispose();
        }
    });
});
