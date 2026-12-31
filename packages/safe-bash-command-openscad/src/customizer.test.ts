import { expect, test } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments, readFuseFile, writeFuseFile, toByteSource } from "safe-bash-contracts";
import { createOpenScadCommand, type OpenScadCommandsOptions } from "./index.js";
import native from "./customizer.native.json" with { type: "json" };
import { customizerDefinitions } from "./customizer.js";
import { evaluateScad } from "openscad-engine";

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

test.each(native.cases)("loads native customizer values: $name", async row => {
  const result = await run(row.source, { parameterSets: { Case: row.values } }, ["-p", "params.json", "-P", "Case", ...("flags" in row ? row.flags : [])]);
  expect(result.exitCode, result.stderr).toBe(row.exitCode);
  expect(new TextDecoder().decode(await readFuseFile(result.fs, "/out.echo"))).toBe(row.output.split("\n").filter(line => !line.startsWith("WARNING:")).join("\n"));
  for (const line of row.output.split("\n").filter(line => line.startsWith("WARNING:"))) expect(result.stderr).toContain(line.slice(0, line.indexOf(" in file")));
});

// Recorded OpenSCAD 2026.11-RC1 behavior: only ASCII whitespace is accepted.
for (const mode of ["CLI", "SDK"]) test.each([
  ["plain", "", true], ["space", " ", true], ["tab", "\t", true],
  ["LF", "\n", true], ["CR", "\r", true], ["VT", "\v", true], ["FF", "\f", true],
  ["NBSP", "\u00a0", false], ["em space", "\u2003", false]
] as const)(`loads Boolean presets with %s through ${mode}`, async (_name, whitespace, accepted) => {
  for (const initial of [false, true]) for (const [token, value] of [["false", false], ["true", true], ["0", false], ["1", true]] as const) {
    for (const saved of new Set([whitespace + token, token + whitespace, whitespace + token + whitespace])) {
      const source = `a=${initial};\necho([is_num(a),is_bool(a),is_string(a),is_list(a),a]);`;
      const parameters = JSON.stringify({ parameterSets: { Saved: { a: saved } } });
      const result = await run(source, parameters, mode === "CLI" ? ["-p", "params.json", "-P", "Saved"] : [],
        mode === "SDK" ? { parameterFile: "params.json", parameterSet: "Saved" } : {});
      try {
        expect(result.exitCode, result.stderr).toBe(0);
        expect(result.stderr).toBe("");
        expect(new TextDecoder().decode(await readFuseFile(result.fs, "/out.echo")))
          .toBe(`ECHO: [false, true, false, false, ${accepted ? value : initial}]\n`);
        expect(new TextDecoder().decode(await readFuseFile(result.fs, "/model.scad"))).toBe(source);
        expect(new TextDecoder().decode(await readFuseFile(result.fs, "/params.json"))).toBe(parameters);
      } finally { await result.fs.destroy(); }
    }
  }
});

test("ignores a missing parameter set", async () => {
  const result = await run("a=1;echo(a);", { parameterSets: { Saved: { a: "3" } } }, ["-p", "params.json", "-P", "Missing"]);
  expect(result.exitCode).toBe(0);
  expect(new TextDecoder().decode(await readFuseFile(result.fs, "/out.echo"))).toBe("ECHO: 1\n");
});

test("AST output retains the selected customizer values", async () => {
  const result = await run("a=1;\necho(a);", { parameterSets: { Saved: { a: "7" } } },
    ["-p", "params.json", "-P", "Saved", "-o", "out.ast"], { defines: { a: 2 } });
  expect(result.exitCode).toBe(0);
  const exported = await evaluateScad(new TextDecoder().decode(await readFuseFile(result.fs, "/out.ast")));
  expect(exported.echoes[0]?.text).toBe("ECHO: 7");
});

test("counts parameter file bytes against the shared input limit", async () => {
  const source = "a=1;echo(a);", parameters = { parameterSets: { Saved: { a: "3" } } };
  const result = await run(source, parameters, ["-p", "params.json", "-P", "Saved"], { limits: { maxInputBytes: source.length + JSON.stringify(parameters).length - 1 } });
  expect(result.exitCode).toBe(1);
  expect(result.stderr).toContain("EFBIG");
  await expect(readFuseFile(result.fs, "/out.echo")).rejects.toMatchObject({ code: "ENOENT" });
});

test("SDK parameter selection and CLI overrides share the virtual files", async () => {
  const parameters = { parameterSets: { Saved: { a: "3" }, Other: { a: "4" } } };
  for (const [flags, expected] of [[[], 3], [["-P", "Other"], 4]] as const) {
    const result = await run("a=1;echo(a);", parameters, [...flags, "-d", "out.d"], { parameterFile: "params.json", parameterSet: "Saved", defines: { a: 2 } });
    expect(result.exitCode, result.stderr).toBe(0);
    expect(new TextDecoder().decode(await readFuseFile(result.fs, "/out.echo"))).toBe(`ECHO: ${expected}\n`);
    expect(new TextDecoder().decode(await readFuseFile(result.fs, "/out.d"))).toContain("/params.json");
  }
});

test.each([["-p", "missing.json"], ["-P", "Saved"]])("incomplete parameter selection does not load a file: %s", async (flag, value) => {
  const result = await run("a=1;echo(a);", {}, [flag, value]);
  expect(result.exitCode, result.stderr).toBe(0);
  expect(new TextDecoder().decode(await readFuseFile(result.fs, "/out.echo"))).toBe("ECHO: 1\n");
});

test("does not evaluate saved expressions or let them add statements", async () => {
  const result = await run("a=[1,2];echo(a);", { parameterSets: { Saved: { a: "[3,4];echo(999)" } } }, ["-p", "params.json", "-P", "Saved"]);
  expect(result.exitCode, result.stderr).toBe(0);
  expect(new TextDecoder().decode(await readFuseFile(result.fs, "/out.echo"))).toBe("ECHO: [1, 2]\n");
});

test.each(["missing.json", "params.json"])("reports an unreadable parameter file and keeps model defaults: %s", async file => {
  const result = await run("a=1;echo(a);", "{bad", ["-p", file, "-P", "Saved"]);
  expect(result.exitCode, result.stderr).toBe(0);
  expect(result.stderr).toContain("ERROR: Cannot open Parameter Set");
  expect(new TextDecoder().decode(await readFuseFile(result.fs, "/out.echo"))).toBe("ECHO: 1\n");
});

test("customizer scanning cooperatively preserves cancellation", async () => {
  const controller = new AbortController(), reason = new Error("cancel parameters");
  const source = "a=1;\n" + "// model comment\n".repeat(10000);
  const pending = customizerDefinitions(source, { a: "2" }, { signal: controller.signal });
  setTimeout(() => controller.abort(reason), 0);
  await expect(pending).rejects.toBe(reason);
});

test("bounds dropdown entries in comments independently of syntax nodes", async () => {
  const source = `a="a";//[${Array.from({ length: 100 }, (_, i) => `choice${i}`).join(",")}]\necho(a);`;
  const result = await run(source, { parameterSets: { Saved: { a: "choice99" } } }, ["-p", "params.json", "-P", "Saved"], { limits: { maxNodes: 30 } });
  expect(result.exitCode).toBe(1);
  expect(result.stderr).toContain("customizer option limit exceeded");
});

test.each([false, true])("customizer warnings honor hardwarnings with quiet=%s", async quiet => {
  const result = await run("a=5;//[0:3]\necho(a);", { parameterSets: { Saved: { a: "2" } } }, ["-p", "params.json", "-P", "Saved", "--hardwarnings", ...quiet ? ["-q"] : []]);
  expect(result.exitCode).toBe(1);
  expect(result.stderr.includes('WARNING: Parameter "a"')).toBe(!quiet);
  await expect(readFuseFile(result.fs, "/out.echo")).rejects.toMatchObject({ code: "ENOENT" });
});
