import { expect, test } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments, readFuseFile, writeFuseFile, toByteSource } from "safe-bash-contracts";
import { createOpenScadCommand, type OpenScadCommandsOptions } from "./index.js";

async function run(source: string, flags: string[] = [], options: OpenScadCommandsOptions = {}, input = "model.scad") {
  const fs = createMemoryFuseFileSystem(), output: Uint8Array[] = [], errors: Uint8Array[] = [];
  await writeFuseFile(fs, "/model.scad", new TextEncoder().encode(source));
  await writeFuseFile(fs, "/presets.json", new TextEncoder().encode(JSON.stringify({ parameterSets: { Saved: { size: "4" } } })));
  const result = await createOpenScadCommand(options).execute({ command: "openscad", args: createCommandArguments([input, ...flags]).args,
    fs, cwd: "/", env: {}, signal: new AbortController().signal, stdin: toByteSource(source),
    stdout: { async write(bytes) { output.push(bytes.slice()); } }, stderr: { async write(bytes) { errors.push(bytes.slice()); } } });
  return { ...result, fs, stdout: new TextDecoder().decode(new Uint8Array(output.flatMap(bytes => [...bytes]))), stderr: new TextDecoder().decode(new Uint8Array(errors.flatMap(bytes => [...bytes]))) };
}

const source = '/* [Size] */\n// Overall size\nsize=2; // [1:5]\ncube(size);';
const parameter = { name: "size", group: "Size", caption: "Overall size", type: "number", initial: 2, min: 1, max: 5, step: 1 };

test("exports parameter JSON without building geometry or loading imported assets", async () => {
  const result = await run(source + '\nimport("missing.stl");', ["-o", "out.param"], { limits: { maxVertices: 0, maxFaces: 0, maxFiles: 1 } });
  expect(result.exitCode, result.stderr).toBe(0);
  expect(JSON.parse(new TextDecoder().decode(await readFuseFile(result.fs, "/out.param")))).toEqual({ title: "model", parameters: [parameter] });
});

test.each(["model.scad", "-"])("writes parameter metadata to stdout from %s and supports a title", async input => {
  const result = await run(source, ["-o", "-", "--export-format=param", "--title=My bracket"], {}, input);
  expect(result.exitCode, result.stderr).toBe(0);
  expect(JSON.parse(result.stdout)).toEqual({ title: "My bracket", parameters: [parameter] });
});

test.each([false,true])("retains annotations when applying a saved preset, SDK=%s", async sdk => {
  const result = await run(source, ["-o", "out.param", ...(sdk ? [] : ["-p", "presets.json", "-P", "Saved"])], sdk ? { parameterFile: "presets.json", parameterSet: "Saved" } : {});
  expect(result.exitCode, result.stderr).toBe(0);
  expect(JSON.parse(new TextDecoder().decode(await readFuseFile(result.fs, "/out.param")))).toEqual({ title: "model", parameters: [{ ...parameter, initial: 4 }] });
});

test("source overrides take precedence over SDK declarations", async () => {
  const result = await run(source, ["-o", "-", "--export-format=param", "-D", "size=3"], { defines: { size: 9 } });
  expect(result.exitCode, result.stderr).toBe(0);
  expect(JSON.parse(result.stdout).parameters).toEqual([{ name: "size", group: "Size", type: "number", initial: 3, step: 1 }]);
});

test.each([
  { flags: [], preview: true }, { flags: ["--render"], preview: false }, { flags: ["--preview"], preview: true }
])("parameter exports retain native preview and echo behavior: $flags", async ({ flags, preview }) => {
  const result = await run('size=2;echo($preview);', ["-o", "out.param", ...flags]);
  expect(result.exitCode).toBe(0);
  expect(result.stderr).toBe(`ECHO: ${preview}\n`);
});

test("exports an empty schema and shares the output byte budget", async () => {
  const empty = await run("", ["-o", "-", "--export-format=param"]);
  expect(empty.exitCode).toBe(0);
  expect(JSON.parse(empty.stdout)).toEqual({ title: "model" });
  const limited = await run(source, ["-o", "out.param"], { limits: { maxOutputBytes: 40 } });
  expect(limited.exitCode).toBe(1);
  expect(limited.stderr).toContain("output byte limit");
});

test("reports assertion failure but still exports parameter metadata as native does", async () => {
  const result = await run('size=2;assert(false);', ["-o", "out.param"]);
  expect(result.exitCode).toBe(0);
  expect(result.stderr).toContain("Assertion failed");
  expect(JSON.parse(new TextDecoder().decode(await readFuseFile(result.fs, "/out.param")))).toEqual({ title: "model", parameters: [{ name: "size", group: "Parameters", type: "number", initial: 2, step: 1 }] });
  const limited = await run('size=2;cube();', ["-o", "out.param"], { limits: { maxSteps: 0 } });
  expect(limited.exitCode).toBe(1);
  expect(limited.stderr).toContain("evaluation step limit");
});

test("combines parameter metadata with solid output", async () => {
  const result = await run(source, ["-o", "out.param", "-o", "out.off"]);
  expect(result.exitCode, result.stderr).toBe(0);
  expect(JSON.parse(new TextDecoder().decode(await readFuseFile(result.fs, "/out.param")))).toEqual({ title: "model", parameters: [parameter] });
  expect(new TextDecoder().decode(await readFuseFile(result.fs, "/out.off"))).toContain("OFF\n8 6 0");
});

test("reports source and customizer warnings once and honors hardwarnings", async () => {
  const escaped = await run('label="\\q";', ["-o", "out.param"]);
  expect(escaped.exitCode).toBe(0);
  expect(escaped.stderr.split("Undefined escape sequence")).toHaveLength(2);
  const adjusted = await run('size=10; // [1:5]\n', ["-o", "out.param", "-p", "presets.json", "-P", "Saved"]);
  expect(adjusted.exitCode).toBe(0);
  expect(adjusted.stderr.split("adjusting maximum value")).toHaveLength(2);
  const strict = await run('size=10; // [1:5]\n', ["-o", "out.param", "--hardwarnings"]);
  expect(strict.exitCode).toBe(1);
  expect(strict.stderr).toContain("adjusting maximum value");
});
