import { expect, test, vi } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments } from "safe-bash-contracts/command";
import { cooperationCases } from "./command-cooperation.fixture.js";
import { createEnvsubstCommand } from "../packages/safe-bash-command-envsubst/src/index.js";
cooperationCases([
  ["envsubst", createEnvsubstCommand, [], "$NAME\n".repeat(10000), {}]
]);

const formats = [
  ["duplicates", "$A ${B} $A ".repeat(820), "A\nB\nA\n".repeat(820)],
  ["literal", "x".repeat(8193), ""],
  ["unbraced name", "$" + "A".repeat(8193), "A".repeat(8193) + "\n"],
  ["braced name", "${" + "A".repeat(8193) + "}", "A".repeat(8193) + "\n"],
  ["invalid braces", "${" + "A".repeat(8193) + "$B", "B\n"],
] as const;

for (const [label, format, listing] of formats) {
  for (const variables of [true, false]) {
    const cancellations = variables && label === "duplicates" ? ["none", "scan", "output"] : ["none", "scan"];
    for (const cancel of cancellations) {
      test(`envsubst ${variables ? "listing" : "selection"} ${label} ${cancel === "none" ? "cooperates" : `cancels during ${cancel}`} with frozen clocks`, async () => {
        const controller = new AbortController();
        const reason = new Error("cancel format scanning");
        const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
        let turns = 0, reads = 0, writesAfterAbort = 0;
        const args = createCommandArguments(variables ? ["-v", format] : [format]);
        const timeout = globalThis.setTimeout;
        vi.stubGlobal("setImmediate", undefined);
        vi.stubGlobal("setTimeout", ((callback: () => void, delay?: number) => {
          turns++;
          return timeout(() => {
            if (cancel === "scan" || (cancel === "output" && stdout.length > 0)) controller.abort(reason);
            callback();
          }, delay);
        }) as typeof setTimeout);
        vi.spyOn(Date, "now").mockReturnValue(0);
        vi.spyOn(performance, "now").mockReturnValue(0);
        try {
          const execution = Promise.resolve(createEnvsubstCommand().execute({
            command: "envsubst", args: args.args, argumentValues: args,
            cwd: "/", env: { A: "alpha", B: "beta" }, fs: createMemoryFuseFileSystem(),
            signal: controller.signal,
            stdin: { async *[Symbol.asyncIterator]() {
              reads++;
              expect(variables).toBe(false);
              expect(turns).toBeGreaterThanOrEqual(2);
              yield new TextEncoder().encode("$A ${B} $C");
            } },
            stdout: { async write(bytes) {
              if (controller.signal.aborted) writesAfterAbort++;
              stdout.push(bytes.slice());
            } },
            stderr: { async write(bytes) {
              if (controller.signal.aborted) writesAfterAbort++;
              stderr.push(bytes.slice());
            } },
          }));
          if (cancel !== "none") {
            await expect(execution).rejects.toBe(reason);
            expect(reads).toBe(0);
            if (cancel === "scan") expect(stdout).toEqual([]);
            else expect(Buffer.concat(stdout).toString()).toBe(listing.slice(0, 4096));
          } else {
            expect((await execution).exitCode).toBe(0);
            expect(turns).toBeGreaterThanOrEqual(2);
            expect(reads).toBe(variables ? 0 : 1);
            const expected = label === "duplicates" ? "alpha beta $C"
              : label === "invalid braces" ? "$A beta $C" : "$A ${B} $C";
            expect(Buffer.concat(stdout).toString()).toBe(variables ? listing : expected);
            if (variables) expect(stdout.every(bytes => bytes.length <= 4096)).toBe(true);
          }
          expect(stderr).toEqual([]);
          expect(writesAfterAbort).toBe(0);
        } finally {
          vi.restoreAllMocks();
          vi.unstubAllGlobals();
        }
      });
    }
  }
}
