import { expect, test } from "vitest";
import { Shell } from "@poe-platform/safe-bash/shell";
import { createMemoryFuseFileSystem } from "@poe-platform/safe-fs";
import { readFuseFile, writeFuseFile } from "@poe-platform/safe-fs/runtime-core";
import { createCommandArguments, toByteSource } from "@poe-platform/safe-bash/contracts";
import { createFalstadCommand, falstadCommands, type FalstadCommandsOptions } from "./index.js";

const source = "R 0 0 -32 0 0 0 40 5 0\nr 0 0 100 0 0 1000\nr 100 0 100 80 0 1000\ng 100 80 100 96 0";

async function run(input = source, args: string[] = [], options: FalstadCommandsOptions = {}, signal = new AbortController().signal) {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input.falstad", new TextEncoder().encode(input));
  let stdout = "", stderr = "";
  const result = await createFalstadCommand(options).execute({ command: "falstad", args: createCommandArguments(args).args,
    cwd: "/", env: {}, fs, signal, stdin: toByteSource(input),
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } } });
  return { ...result, stdout, stderr, fs };
}

test("renders stdin to SVG and virtual input files to JSON measurements", async () => {
  expect(await run()).toMatchObject({ exitCode: 0, stderr: "", stdout: expect.stringContaining("<svg") });
  const result = await run(source, ["input.falstad", "--format", "json", "-o", "state.json"]);
  expect(result).toMatchObject({ exitCode: 0, stdout: "", stderr: "" });
  const data = JSON.parse(new TextDecoder().decode(await readFuseFile(result.fs, "/state.json")));
  expect(data.elements[1].current).toBeCloseTo(0.0025, 9);
});

test.each(["stdin", "file", "output file"])("imports escaped custom logic names through %s", async route => {
  const input = String.raw`! two\swords 0 A Q probe A\qA
208 320 240 352 240 0 two\swords 0`;
  const args = ["--format", "json", "--time", ".00001"];
  if (route !== "stdin") args.unshift("input.falstad");
  if (route === "output file") args.push("-o", "state.json");
  const result = await run(input, args);
  expect(result).toMatchObject({ exitCode: 0, stderr: "" });
  const json = route === "output file"
    ? new TextDecoder().decode(await readFuseFile(result.fs, "/state.json")) : result.stdout;
  if (route === "output file") expect(result.stdout).toBe("");
  expect(JSON.parse(json)).toMatchObject({ time: .00001, elements: [{ voltages: [0, 0] }] });
  expect(new TextDecoder().decode(await readFuseFile(result.fs, "/input.falstad"))).toBe(input);
});

test.each([["--unknown"], ["--time"], ["--format", "exe"], ["--time", "NaN"], ["--theme", "pink"], ["one", "two"]])("rejects malformed arguments %j", async (...args) => {
  expect(await run(source, args)).toMatchObject({ exitCode: 1, stdout: "" });
});

test("malformed circuits and exhausted simulation budgets produce no output", async () => {
  expect(await run("999 0 0 100 0 0")).toMatchObject({ exitCode: 1, stdout: "", stderr: expect.stringContaining("unsupported element") });
  expect(await run(source, ["--time", "1"], { limits: { maxSteps: 2 } })).toMatchObject({ exitCode: 1, stdout: "", stderr: expect.stringContaining("step limit") });
  expect(await run(source, [], { limits: { maxOutputBytes: 5 } })).toMatchObject({ exitCode: 1, stdout: "" });
});

test("honors input bounds and preserves cancellation", async () => {
  await expect(run(source, [], { limits: { maxInputBytes: 4 } })).rejects.toThrow("input byte limit");
  const controller = new AbortController(), reason = new Error("stop simulation"); controller.abort(reason);
  await expect(run(source, [], {}, controller.signal)).rejects.toBe(reason);
});

test("runs a virtual shell script through the published shell plugin", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/circuit.falstad", new TextEncoder().encode(source));
  await writeFuseFile(fs, "/render.sh", new TextEncoder().encode("falstad /circuit.falstad --format json > /state.json\n"));
  const shell = new Shell({ fs, cwd: "/" }).use(falstadCommands());
  try {
    expect(await shell.exec("sh /render.sh")).toMatchObject({ exitCode: 0, stdout: "", stderr: "" });
    const state = JSON.parse(new TextDecoder().decode(await readFuseFile(fs, "/state.json")));
    expect(state.elements[1].current).toBeCloseTo(0.0025, 9);
  } finally { await shell.dispose(); }
});
