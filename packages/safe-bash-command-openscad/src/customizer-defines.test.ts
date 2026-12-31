import { expect, test } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments, readFuseFile, writeFuseFile, toByteSource } from "safe-bash-contracts";
import { createOpenScadCommand, type OpenScadCommandsOptions } from "./index.js";
import nativeDefines from "./customizer-defines.native.json" with { type: "json" };

async function run(source: string, parameters: unknown, flags: string[] = [], options: OpenScadCommandsOptions = {}) {
  const fs = createMemoryFuseFileSystem(), errors: Uint8Array[] = [];
  await writeFuseFile(fs, "/model.scad", new TextEncoder().encode(source));
  await writeFuseFile(fs, "/params.json", new TextEncoder().encode(typeof parameters === "string" ? parameters : JSON.stringify(parameters)));
  const result = await createOpenScadCommand(options).execute({
    command: "openscad", args: createCommandArguments(["model.scad", "-o", "out.echo", ...flags]).args,
    fs, cwd: "/", env: {}, signal: new AbortController().signal, stdin: toByteSource(""),
    stdout: { async write() {} }, stderr: { async write(bytes) { errors.push(bytes); } }
  });
  return { ...result, fs, stderr: errors.map(bytes => new TextDecoder().decode(bytes)).join("") };
}

test.each(nativeDefines.cases)("matches native presets with CLI and SDK defines: $name", async row => {
  for (const sdk of [false, true]) {
    const result = await run(row.source, { parameterSets: { Saved: { a: row.saved } } },
      ["--hardwarnings", ...sdk ? [] : ["-D", row.definition]],
      { parameterFile: "params.json", parameterSet: "Saved", ...sdk ? { defines: { a: row.define } } : {} });
    try {
      expect(result.exitCode, result.stderr).toBe(row.exitCode);
      expect(result.stderr).toBe(row.stderr);
      expect(new TextDecoder().decode(await readFuseFile(result.fs, "/out.echo")), sdk ? "SDK" : "CLI").toBe(row.output);
      expect(new TextDecoder().decode(await readFuseFile(result.fs, "/model.scad"))).toBe(row.source);
      expect(JSON.parse(new TextDecoder().decode(await readFuseFile(result.fs, "/params.json"))))
        .toEqual({ parameterSets: { Saved: { a: row.saved } } });
    } finally { await result.fs.destroy(); }
  }
});

test.each([{ a: 3 }, { a: "blue" }, { a: false }, { a: [4, 5] }])("retains SDK values without a selected preset: %j", async ({ a }) => {
  const source = "a=1.5; // [0:4]\necho(a);";
  for (const options of [{ defines: { a } }, { defines: { a }, parameterFile: "params.json", parameterSet: "Missing" }]) {
    const result = await run(source, { parameterSets: { Saved: { a: "99" } } }, ["--hardwarnings"], options);
    try {
      expect(result.exitCode, result.stderr).toBe(0);
      expect(result.stderr).toBe("");
      expect(new TextDecoder().decode(await readFuseFile(result.fs, "/out.echo"))).toBe(`ECHO: ${JSON.stringify(a).replaceAll(",", ", ")}\n`);
    } finally { await result.fs.destroy(); }
  }
});

test("CLI definitions retain model scope and take precedence over SDK preset classification", async () => {
  for (const [definition, expected] of [["a=base*2", "6"], ['a="blue"', '"99"']] as const) {
    const result = await run("base=3;\na=1.5; // [0:4]\necho(a);", { parameterSets: { Saved: { a: "99" } } },
      ["-D", definition, "--hardwarnings"], { defines: { a: false }, parameterFile: "params.json", parameterSet: "Saved" });
    try {
      expect(result.exitCode, result.stderr).toBe(0);
      expect(result.stderr).toBe("");
      expect(new TextDecoder().decode(await readFuseFile(result.fs, "/out.echo"))).toBe(`ECHO: ${expected}\n`);
    } finally { await result.fs.destroy(); }
  }
});

test.each([false, true])("retains genuine source overwrite warnings with SDK presets and quiet=%s", async quiet => {
  const result = await run("a=1;\na=2;\necho(a);", { parameterSets: { Saved: { a: "99" } } },
    ["--hardwarnings", ...quiet ? ["--quiet"] : []], { defines: { a: 3 }, parameterFile: "params.json", parameterSet: "Saved" });
  try {
    expect(result.exitCode).toBe(1);
    expect(result.stderr.includes('"a" was assigned')).toBe(!quiet);
    if (quiet) expect(result.stderr).toBe("");
    else expect(result.stderr).toContain("stopped because --hardwarnings is enabled");
    await expect(readFuseFile(result.fs, "/out.echo")).rejects.toMatchObject({ code: "ENOENT" });
  } finally { await result.fs.destroy(); }
});

test.each([
  ["echo(a);", "99"],
  ["a=5; // [0:3]\necho(a);", "99"],
  ["a=1; module m() {}\necho(a);", "3"]
])("SDK declarations preserve CLI customizer eligibility: %s", async (source, expected) => {
  for (const sdk of [false, true]) {
    const result = await run(source, { parameterSets: { Saved: { a: "99" } } },
      ["--hardwarnings", ...sdk ? [] : ["-D", "a=3"]],
      { parameterFile: "params.json", parameterSet: "Saved", ...sdk ? { defines: { a: 3 } } : {} });
    try {
      expect(result.exitCode, result.stderr).toBe(0);
      expect(result.stderr).toBe("");
      expect(new TextDecoder().decode(await readFuseFile(result.fs, "/out.echo"))).toBe(`ECHO: ${expected}\n`);
    } finally { await result.fs.destroy(); }
  }
});
