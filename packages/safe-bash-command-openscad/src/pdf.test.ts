import { expect, test } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments, readFuseFile, writeFuseFile, toByteSource } from "safe-bash-contracts";
import { createOpenScadCommand, type OpenScadCommandsOptions } from "./index.js";
import paintNative from "./pdf-paint.native.json" with { type: "json" };

async function run(args: string[], options: OpenScadCommandsOptions = {}, source = "square([40,30]);") {
  const fs = createMemoryFuseFileSystem(), stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
  await writeFuseFile(fs, "/model.scad", new TextEncoder().encode(source));
  const result = await createOpenScadCommand(options).execute({ command: "openscad", args: createCommandArguments(args).args,
    cwd: "/", env: {}, fs, signal: new AbortController().signal, stdin: toByteSource(source),
    stdout: { async write(bytes) { stdout.push(bytes.slice()); } }, stderr: { async write(bytes) { stderr.push(bytes.slice()); } } });
  return { ...result, fs, stdout: new TextDecoder().decode(new Uint8Array(stdout.flatMap(x => [...x]))), stderr: new TextDecoder().decode(new Uint8Array(stderr.flatMap(x => [...x]))) };
}

for (const model of paintNative.models) test.each(paintNative.cases)(`matches native PDF painting through CLI and SDK for ${model.name}: %j`, async ({ fillPaths, strokePaths, ...pdf }) => {
  const cli = await run(["model.scad", "-o", "model.pdf",
    "-O", "export-pdf/show-scale=false", "-O", `export-pdf/fill=${pdf.fill}`,
    "-O", `export-pdf/stroke=${pdf.stroke}`, "-O", `export-pdf/stroke-width=${pdf.strokeWidth}`,
    "-O", "export-pdf/fill-color=#35A1F0", "-O", "export-pdf/stroke-color=tomato"
  ], {}, model.source);
  const sdk = await run(["model.scad", "-o", "model.pdf"], { pdf: {
    ...pdf, showScale: false, fillColor: "#35A1F0", strokeColor: "tomato"
  } }, model.source);
  for (const result of [cli, sdk]) {
    expect(result.exitCode, result.stderr).toBe(0);
    const output = new TextDecoder().decode(await readFuseFile(result.fs, "/model.pdf"));
    expect(output).toContain("/Count 1");
    expect(output.match(/\nh\n/g)).toHaveLength(2);
    expect(output.match(/^(?:f\*|B\*)$/gm) ?? []).toHaveLength(fillPaths);
    expect(output.match(/^(?:S|B\*)$/gm) ?? []).toHaveLength(strokePaths);
  }
  expect(await readFuseFile(cli.fs, "/model.pdf")).toEqual(await readFuseFile(sdk.fs, "/model.pdf"));
});

test("exports a PDF file with source filename metadata", async () => {
  const result = await run(["model.scad", "-o", "model.pdf"]);
  expect(result.exitCode).toBe(0);
  const output = new TextDecoder().decode(await readFuseFile(result.fs, "/model.pdf"));
  expect(output.startsWith("%PDF-1.4\n")).toBe(true);
  expect(output).toContain("/MediaBox [0 0 595 842]");
  expect(output).toContain("/Title <FEFF006D006F00640065006C002E0073006300610064>");
});

test("shares PDF settings between the SDK and CLI, with explicit CLI settings winning", async () => {
  const result = await run(["-", "-o", "-", "--export-format=pdf", "-O", "export-pdf/paper-size=a6", "--O=export-pdf/orientation=landscape", "-Oexport-pdf/fill=true", "-O", "export-pdf/meta-data-title=Hello=PDF"], {
    pdf: { paperSize: "letter", showScale: false, fillColor: "red", stroke: false }
  });
  expect(result.exitCode).toBe(0);
  expect(result.stdout).toContain("/MediaBox [0 0 420 298]");
  expect(result.stdout).toContain("1 0 0 rg");
  expect(result.stdout).toContain("f*\n");
  expect(result.stdout).not.toContain("Scale is to calibrate");
  expect(result.stdout).toContain("/Title <FEFF00480065006C006C006F003D005000440046>");
});

test("lists PDF export settings without reading a model", async () => {
  const result = await run(["--help-export"], { limits: { maxInputBytes: 0 } });
  expect(result.exitCode).toBe(0);
  expect(result.stdout).toContain("export-pdf/paper-size");
  expect(result.stdout).toContain("show-grid");
  expect(result.stdout).toContain("stroke-width");
});

test.each(["export-pdf/show-grid=maybe", "export-pdf/grid-size=wat", "export-pdf/paper-size=a0", "export-pdf/orientation=up", "export-pdf/unknown=true", "export-pdf/fill", "export-other/fill=true"])("rejects invalid export setting %s", async setting => {
  const result = await run(["model.scad", "-o", "model.pdf", "-O", setting]);
  expect(result.exitCode).toBe(1);
  expect(result.stderr).toContain("export");
  await expect(readFuseFile(result.fs, "/model.pdf")).rejects.toMatchObject({ code: "ENOENT" });
});

test("bounds PDF output and rejects solid inputs", async () => {
  const limited = await run(["model.scad", "-o", "model.pdf"], { limits: { maxOutputBytes: 100 } });
  expect(limited.exitCode).toBe(1);
  expect(limited.stderr).toContain("output byte limit");
  const solid = await run(["model.scad", "-o", "model.pdf"], {}, "cube(2);");
  expect(solid.exitCode).toBe(1);
  expect(solid.stderr).toContain("pdf export requires 2D geometry");
});
