import { build } from "esbuild";
import { createContext, runInContext } from "node:vm";
import { beforeAll, expect, it } from "vitest";
import { Shell } from "@poe-platform/safe-bash/shell";
import * as contracts from "@poe-platform/safe-bash/contracts";
import * as ioRuntime from "@poe-platform/safe-bash/contracts/io";
import * as yieldRuntime from "@poe-platform/safe-bash/contracts/yield";
import * as filesystem from "@poe-platform/safe-fs/core";
import { canonicalFs } from "../packages/package-lint/src/bundle-policy.js";
import { resolveConsumerGraph } from "./bundle-graph.mjs";

// Exercise the root consumer bundle with the real installed shell. Leaf command
// tests use standalone contracts; the published host owns this assembly's runtime.
const module = { exports: {} as {
  falstadCommands(): contracts.VirtualShellPlugin;
  createFalstadCommand(): contracts.CommandDefinition;
} };
beforeAll(async () => {
  const graph = resolveConsumerGraph({ alias: {
    "safe-bash-circuit-engine": new URL("../packages/safe-bash-circuit-engine/src/index.ts", import.meta.url).pathname,
  }, external: [] }, canonicalFs);
  const result = await build({ ...graph,
    entryPoints: [new URL("../packages/safe-bash-command-falstad/src/index.ts", import.meta.url).pathname],
    bundle: true, write: false, platform: "node", format: "cjs", target: "node22",
  });
  runInContext(result.outputFiles[0]!.text, createContext({ module, exports: module.exports,
    TextEncoder, TextDecoder, Uint8Array, Buffer, Error, AbortController, AbortSignal, setTimeout, clearTimeout,
    require(specifier: string) {
      if (specifier === "@poe-platform/safe-bash/contracts") return contracts;
      if (specifier === "@poe-platform/safe-bash/contracts/io") return ioRuntime;
      if (specifier === "@poe-platform/safe-bash/contracts/yield") return yieldRuntime;
      if (specifier === "@poe-platform/safe-fs/core" || specifier === "@poe-platform/safe-fs/contracts") return filesystem;
      throw new Error(`Unexpected bundled dependency: ${specifier}`);
    },
  }));
});

it("runs a virtual shell script through the published Falstad plugin bundle", async () => {
  const fs = filesystem.createMemoryFuseFileSystem();
  const source = "R 0 0 -32 0 0 0 40 5 0\nr 0 0 100 0 0 1000\nr 100 0 100 80 0 1000\ng 100 80 100 96 0";
  await filesystem.writeFuseFile(fs, "/circuit.falstad", new TextEncoder().encode(source));
  await filesystem.writeFuseFile(fs, "/render.sh", new TextEncoder().encode("falstad /circuit.falstad --format json > /state.json\n"));
  const shell = new Shell({ fs, cwd: "/" }).use(module.exports.falstadCommands());
  try {
    expect(await shell.exec("sh /render.sh")).toMatchObject({ exitCode: 0, stdout: "", stderr: "" });
    const state = JSON.parse(new TextDecoder().decode(await filesystem.readFuseFile(fs, "/state.json")));
    expect(state.elements[1].current).toBeCloseTo(0.0025, 9);
  } finally { await shell.dispose(); }
});

it("shares owned arguments and yield cancellation with the published host", async () => {
  const controller = new AbortController(), reason = { stop: "host cancellation" };
  let checkpoints = 0;
  yieldRuntime.registerYieldCheckpoint(controller.signal, () => { checkpoints++; controller.abort(reason); });
  const carrier = contracts.createCommandArguments(["--format", "json"]);
  const context: contracts.CommandContext = {
    command: "falstad", args: carrier.args, argumentValues: carrier,
    cwd: "/", env: {}, fs: filesystem.createMemoryFuseFileSystem(), signal: controller.signal,
    stdin: contracts.toByteSource("r 0 0 100 0 0 1000"),
    stdout: { async write() { throw new Error("Cancelled command wrote output"); } },
    stderr: { async write() { throw new Error("Cancelled command wrote an error"); } },
  };
  await expect(module.exports.createFalstadCommand().execute(context)).rejects.toBe(reason);
  expect(checkpoints).toBe(1);
});
