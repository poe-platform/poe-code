import { describe, expect, test } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments, readFuseFile, writeFuseFile, toByteSource, type CommandDefinition } from "safe-bash-contracts";
import { createOpenScadCommand, openScadCommands, type OpenScadCommandsOptions } from "./index.js";

async function run(args: string[], source: string, options: OpenScadCommandsOptions = {}, command = createOpenScadCommand(options)) {
  const signal = new AbortController().signal;
  const fs = createMemoryFuseFileSystem(), stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
  await writeFuseFile(fs, "/model.scad", new TextEncoder().encode(source));
  const result = await command.execute({ command: "openscad", args: createCommandArguments(args).args,
    cwd: "/", env: {}, fs, signal, stdin: toByteSource(source),
    stdout: { async write(bytes) { stdout.push(bytes.slice()); } }, stderr: { async write(bytes) { stderr.push(bytes.slice()); } } });
  return { ...result, fs, stdout: new Uint8Array(stdout.flatMap(x => [...x])), stderr: new TextDecoder().decode(new Uint8Array(stderr.flatMap(x => [...x]))) };
}

// OpenSCAD 2026.11-RC1 treats the presence of --render as the mode switch,
// including string values such as false, 0 and unrecognized values.
test.each(["true", "false", "1", "0", "foo"])("accepts native --render=%s values", async value => {
  const result = await run(["model.scad", "-o", "out.echo", `--render=${value}`], "echo($preview);", { preview: true });
  expect(result.exitCode, result.stderr).toBe(0);
  expect(new TextDecoder().decode(await readFuseFile(result.fs, "/out.echo"))).toBe("ECHO: false\n");
});

test("retains preview precedence with an explicit render value", async () => {
  for (const flags of [["--preview", "--render=true"], ["--render=false", "--preview"]]) {
    const result = await run(["model.scad", "-o", "out.echo", ...flags], "echo($preview);");
    expect(result.exitCode, result.stderr).toBe(0);
    expect(new TextDecoder().decode(await readFuseFile(result.fs, "/out.echo"))).toBe("ECHO: true\n");
  }
});

test("renders the same PNG with bare and explicitly valued render flags", async () => {
  const args = ["model.scad", "-o", "out.png", "--imgsize=16,16"];
  const bare = await run([...args, "--render"], "square(3);");
  const valued = await run([...args, "--render=true"], "square(3);");
  expect(valued.exitCode, valued.stderr).toBe(0);
  expect(await readFuseFile(valued.fs, "/out.png")).toEqual(await readFuseFile(bare.fs, "/out.png"));
});

// Recorded with native OpenSCAD 2021.01 and 2026.11-RC1:
// openscad model.scad -o out.echo [--preview] [--render]. Both versions agree.
describe.each(["command", "plugin"])("%s echo preview evaluation", entry => {
  describe.each(["model.scad", "-"])("input %s", input => {
    describe.each([
      { name: "boolean", source: "echo($preview);", preview: "ECHO: true\n", render: "ECHO: false\n" },
      { name: "conditional", source: "echo($preview?1:2);", preview: "ECHO: 1\n", render: "ECHO: 2\n" },
      { name: "module", source: "module show(){echo($preview);}show();", preview: "ECHO: true\n", render: "ECHO: false\n" }
    ])("$name", ({ source, preview, render }) => {
      test.each([
        { mode: "default", flags: [], expected: preview },
        { mode: "preview", flags: ["--preview"], expected: preview },
        { mode: "render", flags: ["--render"], expected: render },
        { mode: "preview then render", flags: ["--preview", "--render"], expected: preview },
        { mode: "render then preview", flags: ["--render", "--preview"], expected: preview }
      ])("native echo mode $mode", async ({ flags, expected }) => {
        const commands: CommandDefinition[] = [];
        if (entry === "plugin") openScadCommands().setup({ commands: { register(command: CommandDefinition) { commands.push(command); } } } as never);
        else commands.push(createOpenScadCommand());
        expect(commands).toHaveLength(1);
        const result = await run([input, "-o", "out.echo", ...flags], source, {}, commands[0]);
        expect(result.exitCode).toBe(0);
        expect(result.stdout).toHaveLength(0);
        expect(result.stderr).toBe("");
        expect(new TextDecoder().decode(await readFuseFile(result.fs, "/model.scad"))).toBe(source);
        const output = new TextDecoder().decode(await readFuseFile(result.fs, "/out.echo"));
        expect(output).toBe(expected);
      });
    });
  });
});

test.each([
  { args: [], defines: { $preview: false }, expected: false },
  { args: [], defines: { $preview: true }, expected: true },
  { args: ["--preview"], defines: { $preview: false }, expected: false },
  { args: ["--render"], defines: { $preview: true }, expected: true },
  { args: ["--render", "--preview"], defines: {}, expected: true },
  { args: ["--preview", "--render"], defines: {}, expected: true },
  { args: ["--preview", "--render", "-D", "$preview=false"], defines: {}, expected: false },
  { args: ["--preview", "--render", "-D", "$preview=true"], defines: {}, expected: true },
  { args: ["--render", "--preview", "-D", "$preview=false"], defines: {}, expected: false },
  { args: ["--render", "--preview", "-D", "$preview=true"], defines: {}, expected: true },
  { args: ["--preview", "-D", "$preview=false"], defines: {}, expected: false },
  { args: ["--render", "-D", "$preview=true"], defines: {}, expected: true }
])("preserves preview define and flag precedence: $args $defines", async ({ args, defines, expected }) => {
  const result = await run(["model.scad", "-o", "out.echo", ...args], "echo($preview);", { defines });
  expect(result.exitCode, result.stderr).toBe(0);
  expect(new TextDecoder().decode(await readFuseFile(result.fs, "/out.echo"))).toBe(`ECHO: ${expected}\n`);
});

test("uses echo preview defaults for an explicit export format and stdout", async () => {
  const result = await run(["model.scad", "-o", "-", "--export-format=echo"], "echo($preview);");
  expect(result.exitCode, result.stderr).toBe(0);
  expect(new TextDecoder().decode(result.stdout)).toBe("ECHO: true\n");
});

test.each(["echo", "stl"])("preserves model assignments to $preview for %s exports", async format => {
  const result = await run(["model.scad", "-o", `out.${format}`], "$preview = true; echo($preview); cube();");
  expect(result.exitCode, result.stderr).toBe(0);
  const output = format === "echo" ? new TextDecoder().decode(await readFuseFile(result.fs, "/out.echo")) : result.stderr;
  expect(output).toBe("ECHO: true\n");
  const overridden = await run(["model.scad", "-o", `out.${format}`], "$preview = false; echo($preview); cube();");
  expect(overridden.exitCode, overridden.stderr).toBe(0);
  const overriddenOutput = format === "echo" ? new TextDecoder().decode(await readFuseFile(overridden.fs, "/out.echo")) : overridden.stderr;
  expect(overriddenOutput).toBe("ECHO: false\n");
});

test("preserves echo preview mode alongside STL exports", async () => {
  const result = await run(["model.scad", "-o", "out.echo", "-o", "out.stl"], "echo($preview); cube();");
  expect(result.exitCode, result.stderr).toBe(0);
  expect(new TextDecoder().decode(await readFuseFile(result.fs, "/out.echo"))).toBe("ECHO: true\n");
});

// PNG defaults recorded from native 2026.11-RC1; HTML uses the same image mode.
test.each(["stl", "png", "html", "svg"])("uses the %s evaluation default", async format => {
  const result = await run(["model.scad", "-o", `out.${format}`, "--imgsize=8,8"], `echo($preview); ${format === "svg" ? "square();" : "cube();"}`);
  expect(result.exitCode, result.stderr).toBe(0);
  expect(result.stderr).toBe(format === "png" || format === "html" ? "ECHO: true\n" : "ECHO: false\n");
});


for (const format of ["png", "html"]) test.each([
  { flags: [], options: {}, expected: true },
  { flags: ["--render"], options: {}, expected: false },
  { flags: ["--preview"], options: {}, expected: true },
  { flags: [], options: { preview: false }, expected: false },
  { flags: ["--preview"], options: { preview: false }, expected: true },
  { flags: ["--render"], options: { preview: true }, expected: false }
])(`uses CLI and SDK preview selection for ${format}: $flags $options`, async ({ flags, options, expected }) => {
  const result = await run(["model.scad", "-o", "out." + format, "--imgsize=16,16", ...flags], "echo($preview);cube();", options);
  expect(result.exitCode, result.stderr).toBe(0); expect(result.stderr).toBe(`ECHO: ${expected}\n`);
});

test("rejects invalid SDK preview values", () => {
  expect(() => createOpenScadCommand({ preview: "true" as unknown as boolean })).toThrow("preview must be a boolean");
});

test.each([
  { flags: ["--preview=throwntogether"], options: {} },
  { flags: ["--preview", "throwntogether"], options: {} },
  { flags: ["--render", "--preview=throwntogether"], options: {} },
  { flags: [], options: { preview: "throwntogether" as const } },
])("renders Thrown Together through CLI and SDK while exporting the evaluated solid: $flags $options", async ({ flags, options }) => {
  const source = 'echo($preview);difference(){cube(6,center=true);translate([2,0,0])cube(6,center=true);}';
  const result = await run(["model.scad", "-o", "out.png", "-o", "out.html", "-o", "out.off", "--imgsize=32,24", ...flags], source, options);
  expect(result.exitCode, result.stderr).toBe(0);
  const html = new TextDecoder().decode(await readFuseFile(result.fs, "/out.html"));
  expect(html).toContain('"thrownTogether":true');
  expect(html).not.toContain('<script src=');
  const regular = await run(["model.scad", "-o", "out.png", "-o", "out.off", "--imgsize=32,24"], source);
  expect(await readFuseFile(result.fs, "/out.png")).not.toEqual(await readFuseFile(regular.fs, "/out.png"));
  expect(await readFuseFile(result.fs, "/out.off")).toEqual(await readFuseFile(regular.fs, "/out.off"));
  expect(result.stderr).toBe('ECHO: true\nECHO: false\n');
});

test("explicit normal preview overrides an SDK Thrown Together default", async () => {
  const result = await run(["model.scad", "-o", "out.html", "--preview"], "cube();", { preview: "throwntogether" });
  expect(result.exitCode, result.stderr).toBe(0);
  expect(new TextDecoder().decode(await readFuseFile(result.fs, "/out.html"))).toContain('"thrownTogether":false');
});

test.each(["foo", "false", "ThrownTogether"])("accepts the native normal preview value %s", async value => {
  const result = await run(["model.scad", "-o", "out.html", `--preview=${value}`], "cube();");
  expect(result.exitCode, result.stderr).toBe(0);
  expect(new TextDecoder().decode(await readFuseFile(result.fs, "/out.html"))).toContain('"thrownTogether":false');
});

test("rejects an empty explicit preview value", async () => {
  const result = await run(["model.scad", "-o", "out.png", "--preview="], "cube();");
  expect(result.exitCode).toBe(1);
  expect(result.stderr).toContain("--preview requires a value");
});

test("keeps summary geometry out of debug previews and bounds normalized operands", async () => {
  const result = await run(["model.scad", "-o", "out.html", "--preview=throwntogether", "--summary=all", "--summary-file=-"], "cube();");
  expect(result.exitCode, result.stderr).toBe(0);
  expect(JSON.parse(new TextDecoder().decode(result.stdout))).not.toHaveProperty("geometry");
  const bounded = await run(["model.scad", "-o", "out.html", "--preview=throwntogether"], "cube();", { limits: { maxVertices: 1 } });
  expect(bounded.exitCode).toBe(1);
  expect(bounded.stderr).toContain("vertex limit");
});


test("accepts a separated native preview value after the source filename", async () => {
  const result = await run(["model.scad", "-o", "out.html", "--preview", "false"], "cube();");
  expect(result.exitCode, result.stderr).toBe(0);
  expect(new TextDecoder().decode(await readFuseFile(result.fs, "/out.html"))).toContain('"thrownTogether":false');
});


test.each([{ views: [] }, { views: ["axes"] }])("accepts native crosshairs without changing exported images: $views", async ({ views }) => {
  const source = "translate([10,0,0])cube(2);", args = ["model.scad", "-o", "out.png", "-o", "out.html", "--imgsize=32,24"];
  const regular = await run([...args, `--view=${views.length ? views.join(",") : "none"}`], source);
  const crosshairs = await run([...args, `--view=${[...views, "crosshairs"].join(",")}`], source);
  expect(crosshairs.exitCode, crosshairs.stderr).toBe(0);
  for (const format of ["png", "html"]) expect(await readFuseFile(crosshairs.fs, `/out.${format}`)).toEqual(await readFuseFile(regular.fs, `/out.${format}`));
});
