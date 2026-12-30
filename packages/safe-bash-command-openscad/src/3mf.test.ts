import { expect, test } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments, readFuseFile, writeFuseFile, toByteSource } from "safe-bash-contracts";
import { createOpenScadCommand } from "./index.js";

test("exports and imports 3MF through the virtual filesystem in render mode", async () => {
  const fs = createMemoryFuseFileSystem(), stdout: Uint8Array[] = []; let stderr = "";
  await writeFuseFile(fs, "/model.scad", new TextEncoder().encode("cube($preview?[9,9,9]:[2,3,4]);"));
  const command = createOpenScadCommand();
  const run = (args: string[]) => command.execute({ command: "openscad", args: createCommandArguments(args).args,
    cwd: "/", env: {}, fs, signal: new AbortController().signal, stdin: toByteSource(""),
    stdout: { async write(bytes) { stdout.push(bytes.slice()); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } } });
  const exported = await run(["model.scad", "--preview", "-o", "model.3mf"]);
  expect(exported.exitCode, stderr).toBe(0);
  const bytes = await readFuseFile(fs, "/model.3mf");
  expect([...bytes.slice(0,4)]).toEqual([80,75,3,4]);
  const streamed = await run(["model.scad", "-o", "-", "--export-format", "3mf"]);
  expect(streamed.exitCode, stderr).toBe(0);
  expect(new Uint8Array(stdout.flatMap(chunk => [...chunk]))).toEqual(bytes);
  await writeFuseFile(fs, "/import.scad", new TextEncoder().encode('import("model.3mf");'));
  expect((await run(["import.scad", "-o", "model.off"])).exitCode, stderr).toBe(0);
  const lines = new TextDecoder().decode(await readFuseFile(fs, "/model.off")).trim().split("\n");
  const vertices = lines.slice(2, 10).map(line => line.split(" ").map(Number));
  expect([0,1,2].map(axis => Math.max(...vertices.map(point => point[axis]!)))).toEqual([2,3,4]);
});
