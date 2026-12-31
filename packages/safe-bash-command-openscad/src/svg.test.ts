import { expect, test } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments, readFuseFile, writeFuseFile, toByteSource } from "safe-bash-contracts";
import { createOpenScadCommand, type OpenScadCommandsOptions } from "./index.js";

async function run(args: string[], options: OpenScadCommandsOptions = {}) {
  const fs = createMemoryFuseFileSystem(), stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
  const source = "square([40,30]);";
  await writeFuseFile(fs, "/model.scad", new TextEncoder().encode(source));
  const result = await createOpenScadCommand(options).execute({ command: "openscad", args: createCommandArguments(args).args,
    cwd: "/", env: {}, fs, signal: new AbortController().signal, stdin: toByteSource(source),
    stdout: { async write(bytes) { stdout.push(bytes.slice()); } }, stderr: { async write(bytes) { stderr.push(bytes.slice()); } } });
  return { ...result, fs, stdout: new TextDecoder().decode(new Uint8Array(stdout.flatMap(x => [...x]))), stderr: new TextDecoder().decode(new Uint8Array(stderr.flatMap(x => [...x]))) };
}

test("exports SVG outlines with native stroke padding", async () => {
  const result = await run(["model.scad", "-o", "model.svg"]);
  expect(result.exitCode).toBe(0);
  const output = new TextDecoder().decode(await readFuseFile(result.fs, "/model.svg"));
  expect(output).toContain('viewBox="-1 -31 42 32"');
  expect(output).toContain('fill="none"');
  expect(output).toContain('stroke="black"');
  expect(output).toContain('stroke-width="0.35"');
});

test("shares SVG settings between SDK and CLI with explicit CLI settings winning", async () => {
  const result = await run(["-", "-o", "-", "--export-format=svg", "-O", "export-svg/fill=true", "--O=export-svg/stroke=false", "-Oexport-svg/fill-color=#ff0000"], {
    svg: { fill: false, fillColor: "blue", stroke: true, strokeWidth: 10 }
  });
  expect(result.exitCode).toBe(0);
  expect(result.stdout).toContain('viewBox="0 -30 40 30"');
  expect(result.stdout).toContain('fill="#ff0000"');
  expect(result.stdout).toContain('stroke="none"');
});

test("keeps SVG and PDF style settings independent when exporting both", async () => {
  const result = await run(["model.scad", "-o", "model.svg", "-o", "model.pdf", "-O", "export-svg/stroke-width=10", "-O", "export-svg/stroke-color=red", "-O", "export-pdf/stroke-width=1", "-O", "export-pdf/stroke-color=blue"]);
  expect(result.exitCode).toBe(0);
  const svg = new TextDecoder().decode(await readFuseFile(result.fs, "/model.svg"));
  expect(svg).toContain('viewBox="-5 -35 50 40"');
  expect(svg).toContain('stroke="red"');
  expect(svg).toContain('stroke-width="10"');
  const pdf = new TextDecoder().decode(await readFuseFile(result.fs, "/model.pdf"));
  expect(pdf).toContain("0 0 1 RG");
});

test("lists SVG settings without reading a model", async () => {
  const result = await run(["--help-export"], { limits: { maxInputBytes: 0 } });
  expect(result.exitCode).toBe(0);
  expect(result.stdout).toContain("export-svg/KEY=VALUE");
});

test.each(["export-svg/fill=maybe", "export-svg/stroke-width=NaN", "export-svg/stroke-width=-1", "export-svg/stroke-width=1000", "export-svg/stroke-width=", "export-svg/paper-size=a4", "export-svg/show-grid=true", "export-svg/meta-data-title=test", "export-svg/fill-color=url(https://example.com/paint)"])("rejects invalid SVG export setting %s", async setting => {
  const result = await run(["model.scad", "-o", "model.svg", "-O", setting]);
  expect(result.exitCode).toBe(1);
  expect(result.stderr).not.toBe("");
  await expect(readFuseFile(result.fs, "/model.svg")).rejects.toMatchObject({ code: "ENOENT" });
});
