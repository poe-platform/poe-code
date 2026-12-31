import { expect, test } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments, readFuseFile, writeFuseFile, toByteSource } from "safe-bash-contracts";
import { evaluateScad } from "openscad-engine";
import { createOpenScadCommand, type OpenScadCommandsOptions } from "./index.js";

async function run(args: string[], source = "translate([$t*10,0,0])cube(2);", options: OpenScadCommandsOptions = {}, signal = new AbortController().signal) {
  const fs = createMemoryFuseFileSystem(), errors: Uint8Array[] = [];
  await writeFuseFile(fs, "/model.scad", new TextEncoder().encode(source));
  const result = await createOpenScadCommand(options).execute({ command: "openscad", args: createCommandArguments(args).args,
    cwd: "/", env: {}, fs, signal, stdin: toByteSource(source),
    stdout: { async write() {} }, stderr: { async write(bytes) { errors.push(bytes); } } });
  return { ...result, fs, stderr: errors.map(bytes => new TextDecoder().decode(bytes)).join("") };
}

// Recorded native --animate 3: frame00000.csg through frame00002.csg, $t=i/3.
test.each(["CLI", "SDK"])("renders numbered animation frames through %s", async mode => {
  const result = await run(["model.scad", "-o", "frame.csg", "-d", "frames.d", ...(mode === "CLI" ? ["--animate", "3"] : [])], undefined,
    mode === "SDK" ? { animationFrames: 3 } : {});
  expect(result.exitCode, result.stderr).toBe(0);
  for (let frame = 0; frame < 3; frame++) {
    const path = `/frame0000${frame}.csg`, source = new TextDecoder().decode(await readFuseFile(result.fs, path));
    const evaluated = await evaluateScad(source);
    expect(evaluated.scene[0]?.parameters.v).toEqual([frame / 3 * 10,0,0]);
  }
  expect(new TextDecoder().decode(await readFuseFile(result.fs, "/frames.d"))).toBe("frame00000.csg frame00001.csg frame00002.csg: /model.scad\n");
  await expect(readFuseFile(result.fs, "/frame.csg")).rejects.toMatchObject({ code: "ENOENT" });
});

test("reads animation stdin once and combines echo output", async () => {
  const result = await run(["-", "-o", "frames.echo", "--animate=3"], "echo($t);");
  expect(result.exitCode, result.stderr).toBe(0);
  expect(new TextDecoder().decode(await readFuseFile(result.fs, "/frames.echo"))).toBe("ECHO: 0\nECHO: 0.333333\nECHO: 0.666667\n");
});

test.each(["$t=0.9;", ""])("preserves source and explicit time overrides: %s", async prefix => {
  const result = await run(["model.scad", "-o", "frame.echo", "--animate=2", ...(!prefix ? ["-D", "$t=0.75"] : [])], prefix + "echo($t);");
  expect(result.exitCode).toBe(0);
  const value = prefix ? "0.9" : "0.75";
  expect(new TextDecoder().decode(await readFuseFile(result.fs, "/frame.echo"))).toBe(`ECHO: ${value}\nECHO: ${value}\n`);
});

test("CLI animation zero overrides SDK selection and keeps the original filename", async () => {
  const result = await run(["model.scad", "-o", "frame.csg", "--animate=0"], undefined, { animationFrames: 3 });
  expect(result.exitCode).toBe(0);
  expect(new TextDecoder().decode(await readFuseFile(result.fs, "/frame.csg"))).toContain("translate");
});

test("renders PNG and offline HTML for each frame", async () => {
  const result = await run(["model.scad", "-o", "image.png", "-o", "image.html", "--animate=2", "--imgsize=16,12"]);
  expect(result.exitCode, result.stderr).toBe(0);
  for (const frame of ["00000", "00001"]) {
    expect([...((await readFuseFile(result.fs, `/image${frame}.png`)).slice(0,8))]).toEqual([137,80,78,71,13,10,26,10]);
    expect(new TextDecoder().decode(await readFuseFile(result.fs, `/image${frame}.html`))).toContain('<script id="model"');
  }
});

test.each(["-1", "0.5", "Infinity", "", "9007199254740992"])("rejects invalid frame count %s", async count => {
  const result = await run(["model.scad", "-o", "image.png", "--animate=" + count]);
  expect(result.exitCode).toBe(1);
  expect(result.stderr).toContain("nonnegative safe integer");
});

test("admits total frame outputs before evaluation and shares the output byte budget", async () => {
  const files = await run(["model.scad", "-o", "image.png", "--animate=3"], "assert(false);", { limits: { maxFiles: 2 } });
  expect(files.exitCode).toBe(1);
  expect(files.stderr).toContain("output file limit");
  const bytes = await run(["model.scad", "-o", "frame.echo", "--animate=3"], "echo($t);", { limits: { maxOutputBytes: 24 } });
  expect(bytes.exitCode).toBe(1);
  expect(bytes.stderr).toContain("output byte limit");
});

test("rejects animated stdout before evaluating", async () => {
  const result = await run(["model.scad", "-o", "-", "--export-format=csg", "--animate=3"], "assert(false);");
  expect(result.exitCode).toBe(1);
  expect(result.stderr).toContain("stdout");
});

test("cancels a sequence of small animation frames with the original reason", async () => {
  const controller = new AbortController(), reason = new Error("stop animation");
  const pending = run(["model.scad", "-o", "frame.echo", "--animate=1000"], "echo($t);", {}, controller.signal);
  const timer = setTimeout(() => controller.abort(reason), 5);
  try { await expect(pending).rejects.toBe(reason); } finally { clearTimeout(timer); }
});

test.each([-1, Infinity, 0.5])("rejects invalid SDK animation count %s", animationFrames => {
  expect(() => createOpenScadCommand({ animationFrames })).toThrow("nonnegative safe integer");
});
