import { expect, test } from "vitest";
import { readFuseFile, writeFuseFile, createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { PdfDocument } from "@poe-code/pdf-ast";
import { dotCommands } from "safe-bash-command-dot";

test("Graphviz family registers all commands and works in shell pipelines", async () => {
  const shellSource: string = "../src/shell/shell.js";
  const pluginSource: string = "../src/commands/graphviz/index.js";
  const { Shell } = await import(shellSource);
  const { graphvizCommands, parseDot } = await import(pluginSource);
  expect(parseDot("digraph { a }").directed).toBe(true);
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/graph.dot", new TextEncoder().encode("digraph { a -> b }"));
  const shell = new Shell({ fs: fs, cwd: "/" }).use(graphvizCommands());
  try {
    expect(await shell.exec("dot -Tsvg graph.dot | svgo - -o graph.svg --multipass --quiet")).toMatchObject(
      { exitCode: 0, stdout: "", stderr: "" }
    );
    expect(new TextDecoder().decode(await readFuseFile(fs, "/graph.svg"))).toContain("<svg");
    expect(await shell.exec('dot -Tpng -Gsize="1,1!" -Gdpi=192 graph.dot -o scaled.png')).toMatchObject({
      exitCode: 0, stdout: "", stderr: ""
    });
    const scaled = await readFuseFile(fs, "/scaled.png");
    expect(new DataView(scaled.buffer, scaled.byteOffset, scaled.byteLength).getUint32(20)).toBe(192);

    expect(await shell.exec("neato -Twebp graph.dot -o graph.webp")).toMatchObject({
      exitCode: 0,
      stdout: "",
      stderr: ""
    });
    expect(new TextDecoder().decode((await readFuseFile(fs, "/graph.webp")).slice(0, 4))).toBe("RIFF");
  } finally {
    await shell.dispose();
  }
});

test("pipes DOT through SVG conversion from a virtual shell script", async () => {
  const shellSource: string = "../src/shell/shell.js";
  const { Shell } = await import(shellSource);
  const converterSource: string = "safe-bash-command-rsvg-convert";
  const { rsvgConvertCommands } = await import(converterSource);
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/graph.dot", new TextEncoder().encode("digraph { a -> b }"));
  await writeFuseFile(fs, "/render.sh", new TextEncoder().encode("dot -Tsvg graph.dot | rsvg-convert -f pdf -o graph.pdf\n"));
  const shell = new Shell({ fs: fs, cwd: "/" }).use(dotCommands()).use(rsvgConvertCommands());
  try {
    const result = await shell.exec("sh /render.sh");
    expect(result).toMatchObject({ exitCode: 0, stdout: "", stderr: "" });
    expect(PdfDocument.load(await readFuseFile(fs, "/graph.pdf")).pageCount).toBe(1);
  } finally { await shell.dispose(); }
});

test("the bundled dot command processes consecutive graphs from stdin and a virtual file", async () => {
  const shellSource: string = "../src/shell/shell.js";
  const { Shell } = await import(shellSource);
  const fs = createMemoryFuseFileSystem();
  const source = "digraph first { a -> b } graph second { c -- d }";
  await writeFuseFile(fs, "/graphs.dot", new TextEncoder().encode(source));
  const shell = new Shell({ fs, cwd: "/" }).use(dotCommands());
  const expected = 'digraph "first" {\n"a" -> "b";\n}\ngraph "second" {\n"c" -- "d";\n}\n';
  try {
    expect(await shell.exec("dot -Tcanon", { stdin: source })).toMatchObject({ exitCode: 0, stdout: expected, stderr: "" });
    expect(await shell.exec("dot -Tcanon graphs.dot -o graphs.canon")).toMatchObject({ exitCode: 0, stdout: "", stderr: "" });
    expect(new TextDecoder().decode(await readFuseFile(fs, "/graphs.canon"))).toBe(expected);
  } finally { await shell.dispose(); }
});

test("bundled dot defaults to layout DOT and names each selected output", async () => {
  const shellSource: string = "../src/shell/shell.js";
  const { Shell } = await import(shellSource);
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/graph.dot", new TextEncoder().encode("digraph { a -> b }"));
  const shell = new Shell({ fs, cwd: "/" }).use(dotCommands());
  try {
    const result = await shell.exec("dot graph.dot");
    expect(result).toMatchObject({ exitCode: 0, stderr: "" });
    expect(result.stdout).toContain('"pos"=');
    expect(await shell.exec("dot -O -Tsvg:svg:core -Tplain graph.dot")).toMatchObject({ exitCode: 0, stdout: "", stderr: "" });
    expect(new TextDecoder().decode(await readFuseFile(fs, "/graph.dot.core.svg.svg"))).toContain("<svg");
    expect(new TextDecoder().decode(await readFuseFile(fs, "/graph.dot.plain"))).toContain("graph 1 ");
  } finally { await shell.dispose(); }
});

test("bundled DOT rendering preserves rich content with selected SVG optimizations", async () => {
  const shellSource: string = "../src/shell/shell.js";
  const pluginSource: string = "../src/commands/graphviz/index.js";
  const { Shell } = await import(shellSource);
  const { graphvizCommands } = await import(pluginSource);
  const fs = createMemoryFuseFileSystem();
  const source = 'digraph { a [shape=hexagon,URL="/node",label=<<TABLE><TR><TD><B>Bold</B></TD><TD HREF="/cell">Cell</TD></TR></TABLE>>]; a -> b [arrowhead=diamond] }';
  const shell = new Shell({ fs, cwd: "/" }).use(graphvizCommands());
  try {
    await writeFuseFile(fs, "/rich.mjs", new TextEncoder().encode(
      'export default {plugins: [{name: "preset-default", params: {overrides: {removeUnknownsAndDefaults: false, convertShapeToPath: false}}}]};'
    ));
    expect(await shell.exec("dot -Tsvg | svgo - -o rich.svg --quiet --config rich.mjs", { stdin: source })).toMatchObject({
      exitCode: 0, stdout: "", stderr: ""
    });
    const svg = new TextDecoder().decode(await readFuseFile(fs, "/rich.svg"));
    expect(svg).toContain('font-weight="bold"');
    expect(svg).toContain('href="/node"');
    expect(svg).toContain('href="/cell"');
    expect(svg.split('points="').slice(1).map(points => points.split('"')[0]!.split(' ').length)).toEqual([4, 6]);
  } finally {
    await shell.dispose();
  }
});

test("bundled dot writes xdot drawings and extended plain ports", async () => {
  const shellSource: string = "../src/shell/shell.js";
  const { Shell } = await import(shellSource);
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(dotCommands());
  const source = 'digraph { a [shape=record,label="<out> café"]; b [shape=record,label="<in> In"]; a:out:e -> b:in:w }';
  try {
    expect(await shell.exec("dot -Txdot -Tplain-ext -o graph.xdot -o ports.txt", { stdin: source })).toMatchObject({
      exitCode: 0, stdout: "", stderr: ""
    });
    const xdot = new TextDecoder().decode(await readFuseFile(fs, "/graph.xdot"));
    expect(xdot).toContain('"xdotversion"="1.7"');
    expect(xdot).toContain('"_draw_"=');
    expect(xdot).toContain("5 -café");
    expect(new TextDecoder().decode(await readFuseFile(fs, "/ports.txt"))).toContain('edge "a:out:e" "b:in:w" ');
  } finally {
    await shell.dispose();
  }
});

test("bundled neato exports Graphviz JSON and DOT edge geometry", async () => {
  const shellSource: string = "../src/shell/shell.js";
  const pluginSource: string = "../src/commands/graphviz/index.js";
  const { Shell } = await import(shellSource);
  const { graphvizCommands, parseDot } = await import(pluginSource);
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(graphvizCommands());
  try {
    const json = await shell.exec("neato -Tjson", { stdin: "digraph { a -> b }" });
    expect(json).toMatchObject({ exitCode: 0, stderr: "" });
    const graph = JSON.parse(json.stdout);
    expect(graph.objects).toMatchObject([{ _gvid: 0, name: "a" }, { _gvid: 1, name: "b" }]);
    expect(graph.edges).toMatchObject([{ tail: 0, head: 1, _draw_: expect.any(Array) }]);
    expect(await shell.exec("neato -Tdot -o graph.dot", { stdin: "digraph { a -> b }" })).toMatchObject({
      exitCode: 0, stdout: "", stderr: ""
    });
    const dot = parseDot(new TextDecoder().decode(await readFuseFile(fs, "/graph.dot")));
    expect(dot.statements.filter(statement => statement.kind === "edge")).toMatchObject([
      { attributes: { pos: expect.any(String) } }
    ]);
  } finally {
    await shell.dispose();
  }
});

test("bundled neato preserves pinned placement and honors preferred edge lengths", async () => {
  const shellSource: string = "../src/shell/shell.js";
  const pluginSource: string = "../src/commands/graphviz/index.js";
  const { Shell } = await import(shellSource);
  const { graphvizCommands } = await import(pluginSource);
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(graphvizCommands());
  try {
    for (const [source, expected] of [
      ['graph { a [pos="0,0!"]; b [pos="4,0!"]; a -- b }', 288],
      ['graph { inputscale=2; a [pos="2,3!"]; b [pos="7,5!"]; a -- b }', Math.hypot(180, 72)],
      ['graph { a -- b [len=5] }', 360]
    ] as const) {
      const result = await shell.exec("neato -Tjson", { stdin: source });
      expect(result).toMatchObject({ exitCode: 0, stderr: "" });
      const [a, b] = JSON.parse(result.stdout).objects.map((node: { pos: string }) => node.pos.split(",").map(Number));
      expect(Math.hypot(a[0] - b[0], a[1] - b[1])).toBeCloseTo(expected, 1);
    }
  } finally { await shell.dispose(); }
});

test("bundled dot rejects reserved IDs while accepting quoted keywords", async () => {
  const shellSource: string = "../src/shell/shell.js";
  const { Shell } = await import(shellSource);
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(dotCommands());
  try {
    expect(await shell.exec("dot -Tcanon", { stdin: "digraph { NoDe }" })).toMatchObject({
      exitCode: 1, stdout: "", stderr: expect.stringContaining("Expected ID")
    });
    expect(await shell.exec("dot -Tcanon", { stdin: 'digraph { "NoDe" }' })).toMatchObject({
      exitCode: 0, stdout: 'digraph {\n"NoDe";\n}\n', stderr: ""
    });
  } finally { await shell.dispose(); }
});

test("bundled Graphviz maps preserve explicit and generated region IDs", async () => {
  const shellSource: string = "../src/shell/shell.js";
  const pluginSource: string = "../src/commands/graphviz/index.js";
  const { Shell } = await import(shellSource);
  const { graphvizCommands } = await import(pluginSource);
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(graphvizCommands());
  try {
    const result = await shell.exec("neato -Tcmapx", {
      stdin: 'digraph Places { graph[URL="/home"]; a[id="first",URL="/a"]; a->b[label="Route",labelURL="/label"] }'
    });
    expect(result).toMatchObject({ exitCode: 0, stderr: "" });
    expect(result.stdout).toContain('<map id="Places" name="Places">');
    for (const [href, id] of [["/a", "first"], ["/label", "edge1-label"], ["/home", "graph0"]]) {
      const region = result.stdout.split("\n").find((line: string) => line.includes(`href="${href}"`));
      expect(region).toContain(`id="${id}"`);
    }
  } finally {
    await shell.dispose();
  }
});

test("bundled neato decodes image-map tooltip escapes independently of URLs", async () => {
  const shellSource: string = "../src/shell/shell.js";
  const pluginSource: string = "../src/commands/graphviz/index.js";
  const { Shell } = await import(shellSource);
  const { graphvizCommands } = await import(pluginSource);
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(graphvizCommands());
  try {
    const result = await shell.exec("neato -Tcmapx", {
      stdin: String.raw`digraph Places { a [URL="/\G/\N",tooltip="Look at \N in \G"] }`
    });
    expect(result).toMatchObject({ exitCode: 0, stderr: "" });
    expect(result.stdout).toContain('href="/Places/a"');
    expect(result.stdout).toContain('title="Look at N in G"');
  } finally {
    await shell.dispose();
  }
});
