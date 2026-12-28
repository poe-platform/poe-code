import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { readFileSync } from "node:fs";
import { expect, test } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { registerYieldCheckpoint } from "safe-bash-contracts/yield";
import { PdfDocument, decodePng } from "@poe-code/pdf-ast";
import { createDotCommand, type DotCommandsOptions } from "./index.js";

async function run(source: string, args: string[] = [], options: DotCommandsOptions = {}, signal = new AbortController().signal) {
  const fs = createMemoryFuseFileSystem(); let stdout = ""; let stderr = "";
  const result = await createDotCommand(options).execute({ command: "dot", args: createCommandArguments(args).args,
    cwd: "/", env: {}, fs: fs, signal, stdin: toByteSource(source),
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } }, stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } } });
  return { ...result, stdout, stderr };
}

test("admits layout cost before running graph algorithms", async () => {
  expect(await run("digraph { a -> b }", [], { limits: { maxLayoutCost: 0 } })).toMatchObject({ exitCode: 1, stdout: "", stderr: "dot: graph layout cost limit exceeded\n" });
});

test.each([
  'digraph { a -> b [minlen="1000000000"] }',
  `digraph { { ${Array.from({ length: 30 }, (_, i) => `a${i}`).join(";")} } -> { ${Array.from({ length: 30 }, (_, i) => `b${i}`).join(";")} } }`,
])("rejects rank and Cartesian edge amplification", async source => {
  expect(await run(source)).toMatchObject({ exitCode: 1, stdout: "", stderr: "dot: graph layout cost limit exceeded\n" });
});

test.each([["-T"], ["-Tunsupported"], ["-o"], ["--unknown"], ["a", "b"]])("rejects invalid options %j", async (...args) => {
  expect(await run("digraph { a -> b }", args)).toMatchObject({ exitCode: 1, stdout: "" });
});

test("rejects malformed DOT without output", async () => {
  expect(await run("digraph { a -> }")).toMatchObject({ exitCode: 1, stdout: "" });
});

test("rejects overflowing geometry without SVG output", async () => {
  expect(await run('digraph { a [width="1e308"] }', ["-Tsvg"])).toMatchObject({
    exitCode: 1, stdout: "", stderr: "dot: DOT geometry must be finite\n"
  });
});

test("enforces input/node limits and cancellation", async () => {
  await expect(run("digraph { a }", [], { limits: { maxInputBytes: 1 } })).rejects.toThrow("input byte limit");
  expect(await run("digraph { a }", [], { limits: { maxNodes: 0 } })).toMatchObject({ exitCode: 1, stdout: "" });
  const controller = new AbortController(); const reason = new Error("stop DOT");
  registerYieldCheckpoint(controller.signal, () => controller.abort(reason));
  await expect(run("digraph { a }", [], {}, controller.signal)).rejects.toBe(reason);
});

test.each(["svg", "pdf", "png"])("renders DOT to %s in the VFS", async format => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/graph.dot", new TextEncoder().encode('digraph { a [label="Build"]; a -> b; }'));
  const result = await createDotCommand().execute({ command: "dot", args: createCommandArguments([`-T${format}`, "graph.dot", "-o", `out.${format}`]).args,
    cwd: "/", env: {}, fs: fs, signal: new AbortController().signal, stdin: (async function* () {})(),
    stdout: { async write() {} }, stderr: { async write() {} } });
  expect(result.exitCode).toBe(0);
  const bytes = await readFuseFile(fs, `/out.${format}`);
  if (format === "svg") expect(new TextDecoder().decode(bytes)).toContain("Build");
  if (format === "pdf") expect(PdfDocument.load(bytes).pageCount).toBe(1);
  if (format === "png") expect(decodePng(bytes).width).toBeGreaterThan(0);
});

test("CLI defaults override initial declarations and canon retains ordered object styles", async () => {
  const source = readFileSync(new URL("./fixtures/styles.dot", import.meta.url), "utf8");
  const defaults = ["-Gbgcolor=#000000", "-Nfillcolor=#edf5ff", "-Nshape=box", "-Nstyle=rounded,filled", "-Ecolor=#637f96"];
  const svg = await run(source, ["-Tsvg", ...defaults]);
  const canon = await run(source, ["-Tcanon", ...defaults]);
  expect(svg.exitCode).toBe(0);
  expect(canon.exitCode).toBe(0);
  expect(svg.stdout).toBe((await run(canon.stdout, ["-Tsvg"])).stdout);
  for (const color of ["#000000", "#edf5ff", "#ccfbf1", "#e0f2fe", "#fce7f3"])
    expect(svg.stdout).toContain(`fill="${color}"`);
  for (const color of ["#d97706", "#637f96", "#7c3aed"])
    expect(svg.stdout).toContain(`stroke="${color}"`);
  expect(svg.stdout).toMatch(/<rect x="0" y="0"[^>]*fill="#000000"/);
  expect((await run("digraph { a }", ["-Tsvg", ...defaults])).stdout).toMatch(/<rect x="0" y="0"[^>]*fill="#000000"/);
});

test("defaults to attributed DOT and supports multiple output formats", async () => {
  const source = "digraph { a -> b }";
  const attributed = await run(source);
  expect(attributed.exitCode, attributed.stderr).toBe(0);
  expect(attributed.stdout).toBe((await run(source, ["-Tdot"])).stdout);
  expect(attributed.stdout).toContain('"pos"=');
  const formats = await run(source, ["-Tcanon", "-Tplain:dot:core"]);
  expect(formats.exitCode, formats.stderr).toBe(0);
  expect(formats.stdout).toBe((await run(source, ["-Tcanon"])).stdout + (await run(source, ["-Tplain"])).stdout);
  expect(await run(source, ["-Tsvg:missing"])).toMatchObject({ exitCode: 1, stdout: "" });
});

test("the pinned engine supports extended plain ports and xdot drawings", async () => {
  const source = 'digraph { a [shape=record,label="<out> café"]; b [shape=record,label="<in> In"]; a:out:e -> b:in:w }';
  const plain = await run(source, ["-Tplain-ext"]);
  expect(plain.exitCode, plain.stderr).toBe(0);
  expect(plain.stdout).toContain('edge "a:out:e" "b:in:w" ');
  const xdot = await run(source, ["-Txdot"]);
  expect(xdot.exitCode, xdot.stderr).toBe(0);
  expect(xdot.stdout).toContain('"xdotversion"="1.7"');
  expect(xdot.stdout).toContain('"_draw_"=');
  expect(xdot.stdout).toContain("5 -café");
});

test("the pinned engine rejects excessive record nesting without output", async () => {
  const label = "{".repeat(257) + "x" + "}".repeat(257);
  expect(await run(`digraph { a [shape=record,label="${label}"] }`, ["-Tsvg"])).toEqual({
    exitCode: 1, stdout: "", stderr: "dot: Record nesting exceeds 256\n"
  });
});

test.each(["dot_json", "xdot_json", "json0", "json"])(
  "the pinned engine retains contained cluster edges in %s",
  async format => {
    const result = await run("digraph { subgraph cluster_s { a; b; } a -> b; }", [`-T${format}`]);
    expect(result).toMatchObject({ exitCode: 0, stderr: "" });
    expect(JSON.parse(result.stdout)).toMatchObject({
      objects: [
        { name: "cluster_s", _gvid: 0, nodes: [1, 2], edges: [0] },
        { name: "a", _gvid: 1 },
        { name: "b", _gvid: 2 }
      ],
      edges: [{ _gvid: 0, tail: 1, head: 2 }]
    });
  }
);
