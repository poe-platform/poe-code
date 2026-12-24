import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments, toByteSource, type CommandContext } from "safe-bash-contracts";
import { expect, test } from "vitest";
import { layoutCommand, type GraphvizCommandsOptions } from "./index.js";

async function fixture(format: string, source = "digraph { a -> b }") {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/in.dot", new TextEncoder().encode(source));
  await writeFuseFile(fs, "/out", new TextEncoder().encode("existing output"));
  const context: CommandContext = {
    command: "dot",
    args: createCommandArguments([`-T${format}`, "/in.dot", "-o", "/out"]).args,
    cwd: "/",
    env: {},
    fs,
    signal: new AbortController().signal,
    stdin: toByteSource(""),
    stdout: { async write() {} },
    stderr: { async write() {} }
  };
  return context;
}

for (const format of ["xdot1.2", "tk", "svg", "pic", "svg_inline", "png", "gv", "fig", "pov"]) {
  test(`${format} refuses owner memory before replacing the destination`, async () => {
    const context = await fixture(format);
    const reason = new RangeError("owner declined memory");
    await expect(
      layoutCommand("dot", {}).execute({
        ...context,
        memoryBudget: {
          reserve(bytes) {
            if (bytes > 0) throw reason;
            return () => {};
          }
        }
      })
    ).rejects.toBe(reason);
    expect(new TextDecoder().decode(await readFuseFile(context.fs, "/out"))).toBe(
      "existing output"
    );
  });

  test(`${format} owns retained output and balances every reservation on success, refusal and cancellation`, async () => {
    const reservations: number[] = [];
    let live = 0,
      peak = 0;
    const budget = {
      reserve(bytes: number) {
        expect(Number.isSafeInteger(bytes) && bytes > 0).toBe(true);
        reservations.push(bytes);
        live += bytes;
        peak = Math.max(peak, live);
        let released = false;
        return () => {
          expect(released).toBe(false);
          released = true;
          live -= bytes;
        };
      }
    };
    const context = await fixture(format, "digraph { a -> b } digraph { c -> d }");
    expect(
      await layoutCommand("dot", {}).execute({
        ...context,
        memoryBudget: budget,
        checkBudget() {
          expect(live).toBeGreaterThanOrEqual(0);
        }
      })
    ).toEqual({ exitCode: 0 });
    const bytes = await readFuseFile(context.fs, "/out");
    expect(bytes.length).toBeGreaterThan(100);
    expect(peak).toBeGreaterThan(bytes.length * 2);
    expect(live).toBe(0);
    const count = reservations.length;
    expect(count).toBeGreaterThan(3);
    for (const cancel of [false, true])
      for (let stop = 1; stop <= count; stop++) {
        const ctx = await fixture(format, "digraph { a -> b } digraph { c -> d }");
        const controller = new AbortController();
        const reason = new Error(cancel ? "owner cancelled render" : "owner refused render");
        let calls = 0;
        await expect(
          layoutCommand("dot", {}).execute({
            ...ctx,
            signal: controller.signal,
            memoryBudget: {
              reserve(bytes) {
                if (++calls === stop && !cancel) throw reason;
                const release = budget.reserve(bytes);
                if (calls === stop) controller.abort(reason);
                return release;
              }
            }
          })
        ).rejects.toBe(reason);
        expect(live).toBe(0);
        expect(new TextDecoder().decode(await readFuseFile(ctx.fs, "/out"))).toBe(
          "existing output"
        );
      }
  });

  test(`${format} keeps command-local limits with an owner`, async () => {
    const baseline = await fixture(format);
    await layoutCommand("dot", {}).execute(baseline);
    const size = (await readFuseFile(baseline.fs, "/out")).length;
    for (const limits of [
      { maxInputBytes: 17 },
      { maxNodes: 1 },
      { maxEdges: 0 },
      { maxLayoutCost: 0 },
      { maxOutputBytes: size - 1 },
      ...(format === "png" ? [{ maxPixels: 0 }] : [])
    ]) {
      const context = await fixture(format);
      let live = 0;
      const options: GraphvizCommandsOptions = { limits };
      expect(
        await layoutCommand("dot", options).execute({
          ...context,
          memoryBudget: {
            reserve(bytes) {
              live += bytes;
              return () => {
                live -= bytes;
              };
            }
          }
        })
      ).toEqual({ exitCode: 1 });
      expect(live).toBe(0);
      expect(new TextDecoder().decode(await readFuseFile(context.fs, "/out"))).toBe(
        "existing output"
      );
    }
  });
}

for (const format of ["tk", "svg", "pic", "svg_inline", "png", "fig"])
  test(`${format} owns output until a failing sink settles`, async () => {
    const context = await fixture(format);
    const reason = new Error("sink failed");
    let live = 0;
    await expect(
      layoutCommand("dot", {}).execute({
        ...context,
        args: createCommandArguments([`-T${format}`, "/in.dot"]).args,
        memoryBudget: {
          reserve(bytes) {
            live += bytes;
            return () => {
              live -= bytes;
            };
          }
        },
        stdout: {
          async write(bytes) {
            await Promise.resolve();
            expect(live).toBeGreaterThanOrEqual(bytes.length);
            throw reason;
          }
        }
      })
    ).rejects.toBe(reason);
    expect(live).toBe(0);
  });
