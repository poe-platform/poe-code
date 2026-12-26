import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { expect, test } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments, toByteSource, type CommandDefinition } from "safe-bash-contracts";
import { createDotCommand } from "./index.js";
import { createNeatoCommand } from "safe-bash-command-neato";
import { PdfDocument } from "@poe-code/pdf-ast";
async function run(command: CommandDefinition, args: string[], input = "digraph { a -> b }") {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/in.dot", new TextEncoder().encode(input));
  const chunks: Uint8Array[] = [];
  let stderr = "";
  const result = await command.execute({
    command: command.name,
    args: createCommandArguments(args).args,
    cwd: "/",
    env: {},
    fs: fs,
    stdin: toByteSource(input),
    stdout: {
      async write(b) {
        chunks.push(b.slice());
      }
    },
    stderr: {
      async write(b) {
        stderr += new TextDecoder().decode(b);
      }
    },
    signal: new AbortController().signal
  });
  const bytes = new Uint8Array(chunks.reduce((n, b) => n + b.length, 0));
  let offset = 0;
  for (const b of chunks) {
    bytes.set(b, offset);
    offset += b.length;
  }
  return { ...result, bytes, text: new TextDecoder().decode(bytes), stderr, fs };
}
test("DOT formats and overrides work on stdin and virtual files", async () => {
  for (const format of ["svg", "json", "dot", "canon", "plain"]) {
    const r = await run(createDotCommand(), [
      "-T" + format,
      "-Grankdir=LR",
      "-Nshape=box",
      "-Ecolor=red",
      "in.dot"
    ]);
    expect(r.exitCode, r.stderr).toBe(0);
    expect(r.text.length).toBeGreaterThan(10);
  }
  const r = await run(createDotCommand(), ["-Tjson", "-Grankdir=LR"]);
  const g = JSON.parse(r.text);
  expect(Number(g.objects[1].pos.split(",")[0])).toBeGreaterThan(Number(g.objects[0].pos.split(",")[0]));
  expect((await run(createDotCommand(), ["-Tsvg", "-Nshape=box"])).text).toContain("polygon");
});
test("JSON exports HTML values from stdin and files without changing PDF labels", async () => {
  const source = 'digraph <Graph> { a [label=<<B>Hello &amp; world</B>>]; b [label="<Hello>"]; a -> b }';
  for (const format of ["json", "json0", "dot_json", "xdot_json"]) {
    for (const engine of ["dot", "neato"]) {
      for (const input of [[], ["in.dot"]]) {
        const result = await run(createDotCommand(), [`-T${format}`, `-K${engine}`, ...input], source);
        expect(result.exitCode, result.stderr).toBe(0);
        expect(JSON.parse(result.text)).toMatchObject({
          name: "Graph",
          objects: [{ name: "a", label: "<B>Hello &amp; world</B>" }, { name: "b", label: "<Hello>" }],
          edges: [{ tail: 0, head: 1 }]
        });
      }
    }
  }
  const pdf = await run(createDotCommand(), ["-Tpdf"], source);
  expect(pdf.exitCode, pdf.stderr).toBe(0);
  const text = PdfDocument.load(pdf.bytes).getPage(0).extractPage().blocks
    .flatMap(block => block.lines).map(line => line.text).join(" ");
  expect(text).toContain("Hello & world");
  expect(text).toContain("<Hello>");
});
test("raster output preserves bytes on stdout and in files", async () => {
  for (const [format, magic] of [
    ["png", [137, 80, 78, 71]],
    ["jpg", [255, 216]],
    ["jpeg", [255, 216]],
    ["webp", [82, 73, 70, 70]]
  ] as const) {
    const r = await run(createDotCommand(), ["-T" + format]);
    expect(r.exitCode, r.stderr).toBe(0);
    expect([...r.bytes.slice(0, magic.length)]).toEqual(magic);
    const f = await run(createDotCommand(), ["-T" + format, "-o", "image"]);
    expect(f.exitCode, f.stderr).toBe(0);
    expect(await readFuseFile(f.fs, "/image")).toEqual(r.bytes);
    expect(f.bytes.length).toBe(0);
  }
});
test("neato selects a deterministic distinct layout, including -K", async () => {
  const input = 'graph { node [shape=box, style=solid, color=black, fillcolor=white, fixedsize=true, width=1, height=0.5]; edge [style=solid, color=black]; a -- b; b -- c; c -- a }';
  const a = await run(createNeatoCommand(), ["-Tplain"], input),
    b = await run(createDotCommand(), ["-Tplain", "-Kneato"], input);
  expect(a.exitCode, a.stderr).toBe(0);
  expect(a.text).toBe(b.text);
  expect(a.text).not.toBe((await run(createDotCommand(), ["-Tplain"], input)).text);
});
test("help, version, invalid input, options and resource limits", async () => {
  for (const flag of ["--help", "-?", "-V"]) {
    expect((await run(createDotCommand(), [flag], "invalid")).exitCode).toBe(0);
  }
  for (const args of [["-Tnope"], ["-Knope"], ["-o"], ["-G=bad"]])
    expect((await run(createDotCommand(), args)).exitCode).not.toBe(0);
  expect((await run(createDotCommand(), [], "invalid")).exitCode).toBe(1);
  await expect(run(createDotCommand({ limits: { maxInputBytes: 4 } }), [])).rejects.toThrow(
    "input byte limit"
  );
  expect((await run(createDotCommand({ limits: { maxNodes: 1 } }), [])).exitCode).toBe(1);
  expect(
    (await run(createDotCommand({ limits: { maxOutputBytes: 4 } }), ["-Tsvg"])).bytes.length
  ).toBe(0);
});
test("dot applies size and dpi to virtual output and preserves files on pixel rejection", async () => {
  const source =
    'digraph { compound=true; size="1,1!"; subgraph cluster_a { a } a -> b [ltail=cluster_a]; }';
  const result = await run(createDotCommand(), ["-Tpng", "-Gdpi=192", "-o", "out.png"], source);
  expect(result.exitCode, result.stderr).toBe(0);
  expect(result.bytes).toHaveLength(0);
  const image = await readFuseFile(result.fs, "/out.png");
  expect(new DataView(image.buffer, image.byteOffset, image.byteLength).getUint32(20)).toBe(192);
  const rejected = await run(
    createDotCommand({ limits: { maxPixels: 1 } }),
    ["-Tpng", "-o", "in.dot"],
    source
  );
  expect(rejected.exitCode).toBe(1);
  expect(rejected.stderr).toContain("pixel limit");
  expect(rejected.bytes).toHaveLength(0);
  expect(new TextDecoder().decode(await readFuseFile(rejected.fs, "/in.dot"))).toBe(source);
});

test("dpi does not change PDF physical size", async () => {
  const { PdfDocument } = await import("@poe-code/pdf-ast");
  const source = 'digraph { size="1,1!"; a -> b }';
  const normal = await run(createDotCommand(), ["-Tpdf"], source);
  const high = await run(createDotCommand(), ["-Tpdf", "-Gdpi=192"], source);
  expect(normal.exitCode, normal.stderr).toBe(0);
  expect(high.exitCode, high.stderr).toBe(0);
  expect(PdfDocument.load(high.bytes).getPage(0).getSize()).toEqual(
    PdfDocument.load(normal.bytes).getPage(0).getSize()
  );
});
