import { expect, test } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { layoutCommand } from "./index.js";

async function run(
  format: string,
  source = 'digraph G { a [URL="/a",tooltip="A & B"]; a -> b [URL="/edge"]; }',
  maxOutputBytes?: number
) {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/out", new TextEncoder().encode("keep"));
  let stdout = "",
    stderr = "";
  const result = await layoutCommand("neato", {
    limits: { ...(maxOutputBytes === undefined ? {} : { maxOutputBytes }) }
  }).execute({
    command: "neato",
    args: createCommandArguments([`-T${format}`, "-o", "/out"]).args,
    cwd: "/",
    env: {},
    fs,
    signal: new AbortController().signal,
    stdin: toByteSource(source),
    stdout: {
      async write(bytes) {
        stdout += new TextDecoder().decode(bytes);
      }
    },
    stderr: {
      async write(bytes) {
        stderr += new TextDecoder().decode(bytes);
      }
    }
  });
  return {
    ...result,
    stdout,
    stderr,
    output: new TextDecoder().decode(await readFuseFile(fs, "/out"))
  };
}

test.each(["xdot1.2", "xdot1.2:dot:core"])("%s selects the xdot 1.2 device", async (format) => {
  const result = await run(format);
  expect(result).toMatchObject({ exitCode: 0, stderr: "", stdout: "" });
  expect(result.output).toContain('"xdotversion"="1.2"');
});

test.each(["xdot1.2:", "xdot1.2:svg:core"])(
  "%s reports the available xdot 1.2 selector",
  async (format) => {
    expect(await run(format)).toMatchObject({
      exitCode: 1,
      output: "keep",
      stdout: "",
      stderr: expect.stringContaining("use xdot1.2:dot:core")
    });
  }
);

test("xdot1.2 checks the serialized UTF-8 output boundary without replacing existing output", async () => {
  const input = 'digraph { a [label="café 東京"]; a -> b }';
  const baseline = await run("xdot1.2", input);
  expect(baseline.exitCode).toBe(0);
  const size = new TextEncoder().encode(baseline.output).length;
  expect(await run("xdot1.2", input, size)).toMatchObject({ exitCode: 0, output: baseline.output });
  expect(await run("xdot1.2", input, size - 1)).toMatchObject({
    exitCode: 1,
    output: "keep",
    stdout: "",
    stderr: expect.stringContaining("output byte limit")
  });
});

test.each(["fig", "fig:fig:core"])("%s selects the FIG device", async (format) => {
  const result = await run(format);
  expect(result).toMatchObject({ exitCode: 0, stderr: "", stdout: "" });
  expect(result.output.startsWith("#FIG 3.2\n")).toBe(true);
});

test.each(["fig:", "fig:svg:core"])("%s reports the available FIG selector", async (format) => {
  expect(await run(format)).toMatchObject({
    exitCode: 1,
    output: "keep",
    stdout: "",
    stderr: expect.stringContaining("use fig:fig:core")
  });
});

// https://graphviz.org/docs/outputs/json/: json0 adds layout, *_json keeps input only.
test("json0 retains JSON geometry and identity without generated drawing operations", async () => {
  const result = await run("json0:json:core");
  expect(result).toMatchObject({ exitCode: 0, stderr: "", stdout: "" });
  const graph = JSON.parse(result.output);
  expect(graph).toMatchObject({
    name: "G",
    bb: expect.any(String),
    objects: [
      { _gvid: 0, name: "a", pos: expect.any(String) },
      { _gvid: 1, name: "b" }
    ],
    edges: [{ tail: 0, head: 1, pos: expect.any(String) }]
  });
  expect(result.output).not.toContain('"_draw_"');
  expect(graph).not.toHaveProperty("xdotversion");
  const neighbor = await run("json");
  expect(neighbor.exitCode).toBe(0);
  expect(JSON.parse(neighbor.output).objects[0]).toHaveProperty("_draw_");
});

test.each(["dot_json", "xdot_json"])(
  "%s matches the documented unlaid-out example",
  async (format) => {
    const result = await run(format, "digraph { a -> b }");
    expect(result).toMatchObject({ exitCode: 0, stderr: "", stdout: "" });
    expect(JSON.parse(result.output)).toEqual({
      name: "%3",
      directed: true,
      strict: false,
      _subgraph_cnt: 0,
      objects: [
        { _gvid: 0, name: "a", label: "\\N" },
        { _gvid: 1, name: "b", label: "\\N" }
      ],
      edges: [{ _gvid: 0, tail: 0, head: 1 }]
    });
  }
);

test("input JSON retains nested membership, defaults, positions and supplied xdot", async () => {
  const source =
    'strict digraph G { node [color=red]; subgraph cluster_c { a [pos="7,8",_draw_="c 3 -red e 7 8 3 4",_ldraw_="F 12 5 -Times T 7 8 0 20 5 -café"]; a -> b; } a -> b [label=once]; }';
  const result = await run("xdot_json", source);
  expect(result.exitCode, result.stderr).toBe(0);
  const graph = JSON.parse(result.output);
  expect(graph).not.toHaveProperty("bb");
  expect(graph.objects[0]).toMatchObject({ name: "cluster_c", nodes: [1, 2], edges: [0] });
  expect(graph.objects[1]).toMatchObject({
    name: "a",
    color: "red",
    pos: "7,8",
    _draw_: [
      { op: "c", grad: "none", color: "red" },
      { op: "e", rect: [7, 8, 3, 4] }
    ],
    _ldraw_: [
      { op: "F", size: 12, face: "Times" },
      { op: "T", pt: [7, 8], align: "c", width: 20, text: "café" }
    ]
  });
  expect(graph.objects[1]).not.toHaveProperty("width");
  expect(graph.edges).toEqual([{ _gvid: 0, tail: 1, head: 2, label: "once" }]);
});

// Graphviz 16.1.3 uses opposite Bézier fill letters in xdot strings and JSON.
test.each([
  ["a", "objects", "_draw_"],
  ["a", "objects", "_ldraw_"],
  ["a -> b", "edges", "_hdraw_"],
  ["a -> b", "edges", "_tdraw_"]
])("retained %s %s %s preserves fill semantics", async (statement, collection, attribute) => {
  const drawing =
    "B 4 0 1 2 3 4 5 6 7 b 4 8 9 10 11 12 13 14 15 P 3 0 1 2 3 4 5 p 3 6 7 8 9 10 11 E 1 2 3 4 e 5 6 7 8";
  const source = `digraph G { ${statement} [${attribute}="${drawing}"]; }`;
  const decoded = await run("xdot_json", source);
  expect(decoded).toMatchObject({ exitCode: 0, stderr: "", stdout: "" });
  expect(JSON.parse(decoded.output)[collection!][0][attribute!]).toEqual([
    {
      op: "b",
      points: [
        [0, 1],
        [2, 3],
        [4, 5],
        [6, 7]
      ]
    },
    {
      op: "B",
      points: [
        [8, 9],
        [10, 11],
        [12, 13],
        [14, 15]
      ]
    },
    {
      op: "P",
      points: [
        [0, 1],
        [2, 3],
        [4, 5]
      ]
    },
    {
      op: "p",
      points: [
        [6, 7],
        [8, 9],
        [10, 11]
      ]
    },
    { op: "E", rect: [1, 2, 3, 4] },
    { op: "e", rect: [5, 6, 7, 8] }
  ]);
  const retained = await run("dot_json", source);
  expect(retained).toMatchObject({ exitCode: 0, stderr: "", stdout: "" });
  expect(JSON.parse(retained.output)[collection!][0][attribute!]).toBe(drawing);
});

// Recorded Graphviz 16.1.3 (@viz-js/viz 3.32.0) gradient geometry and stop order.
test.each([
  ["a", "objects", "_draw_"],
  ["a", "objects", "_ldraw_"],
  ["a -> b", "edges", "_hdraw_"],
  ["a -> b", "edges", "_tdraw_"]
])("retained %s %s %s decodes gradient colors", async (statement, collection, attribute) => {
  const drawing =
    "C 40 -[0 18 54 18 2 0 7 -#ff0000 1 7 -#0000ff] " +
    "c 52 -(27 18 8.11 27 18 32.45 2 0 7 -#ff0000 1 7 -#0000ff) " +
    "c 40 -[0 18 54 18 2 0 7 -#ff0000 1 7 -#0000ff] " +
    "C 52 -(27 18 8.11 27 18 32.45 2 0 7 -#ff0000 1 7 -#0000ff) " +
    "C 3 -red c 7 -#0000ff E 27 18 27 18";
  const source = `digraph G { ${statement} [${attribute}="${drawing}"]; }`;
  const stops = [
    { frac: 0, color: "#ff0000" },
    { frac: 1, color: "#0000ff" }
  ];
  const decoded = await run("xdot_json", source);
  expect(decoded).toMatchObject({ exitCode: 0, stderr: "", stdout: "" });
  expect(JSON.parse(decoded.output)[collection!][0][attribute!]).toEqual([
    { op: "C", grad: "linear", p0: [0, 18], p1: [54, 18], stops },
    { op: "c", grad: "radial", p0: [27, 18, 8.11], p1: [27, 18, 32.45], stops },
    { op: "c", grad: "linear", p0: [0, 18], p1: [54, 18], stops },
    { op: "C", grad: "radial", p0: [27, 18, 8.11], p1: [27, 18, 32.45], stops },
    { op: "C", grad: "none", color: "red" },
    { op: "c", grad: "none", color: "#0000ff" },
    { op: "E", rect: [27, 18, 27, 18] }
  ]);
  const retained = await run("dot_json", source);
  expect(retained).toMatchObject({ exitCode: 0, stderr: "", stdout: "" });
  expect(JSON.parse(retained.output)[collection!][0][attribute!]).toBe(drawing);
});

// https://graphviz.org/docs/outputs/ps/ and /eps/: vector PostScript, bounded page.
test.each(["ps", "ps2", "eps"])("%s emits escaped vector paths and text", async (format) => {
  const result = await run(
    format,
    'digraph { a [shape=box,style=filled,fillcolor=red,label="a (b)"]; a -> b; }'
  );
  expect(result).toMatchObject({ exitCode: 0, stderr: "", stdout: "" });
  expect(result.output).toContain(format === "eps" ? "%!PS-Adobe-3.0 EPSF-3.0" : "%!PS-Adobe-3.0");
  expect(result.output).toContain("%%BoundingBox: 0 0 ");
  expect(result.output).toContain("curveto");
  expect(result.output).toContain("1 0 0 setrgbcolor");
  expect(result.output).toContain("(a \\(b\\))");
  expect(result.output).toContain("showpage\n%%EOF\n");
});

// https://graphviz.org/docs/outputs/imap/: client/server maps share rendered geometry.
test.each(["cmap", "cmapx", "cmapx_np", "imap", "imap_np", "ismap"])(
  "%s writes linked regions",
  async (format) => {
    const result = await run(format);
    expect(result).toMatchObject({ exitCode: 0, stderr: "", stdout: "" });
    expect(result.output).toContain("/a");
    expect(result.output).toContain("/edge");
    if (format.startsWith("cmap")) {
      expect(result.output).toContain('title="A &amp; B"');
      expect(result.output).toContain('coords="');
      expect(result.output.includes('<map id="G" name="G">')).toBe(format !== "cmap");
      expect(result.output.includes('shape="poly"')).toBe(!format.endsWith("_np"));
    } else expect(result.output).toContain(format === "ismap" ? "rectangle " : "rect ");
  }
);

test.each(["json0", "dot_json", "xdot_json", "ps", "pic", "cmapx", "imap"])(
  "%s preserves destinations on output limit failure",
  async (format) => {
    const result = await run(format, undefined, 1);
    expect(result).toMatchObject({
      exitCode: 1,
      stdout: "",
      output: "keep",
      stderr: expect.stringContaining("output byte limit")
    });
  }
);

// Graphviz 16.1.3 (@viz-js/viz 3.32.0) records circle maps as cx,cy,r
// in both client maps and imap, including the outer ring of doublecircle.
test.each(["cmap", "cmapx", "imap"])(
  "%s uses native circle regions and keeps noncircular ellipses as polygons",
  async (format) => {
    for (const [shape, radius] of [["circle", 36], ["doublecircle", 40], ["ellipse", 36], ["oval", 36]] as const) {
      const source = `digraph Places { dpi=72; a [shape=${shape},fixedsize=true,width=1,height=1,URL="/a"] }`;
      const result = await run(format, source);
      expect(result).toMatchObject({ exitCode: 0, stderr: "", stdout: "" });
      const rectangle = await run("cmapx_np", source);
      const [left, top, right, bottom] = rectangle.output
        .split('coords="')[1]!
        .split('"')[0]!
        .split(",")
        .map(Number);
      const coords = `${(left! + right!) / 2},${(top! + bottom!) / 2},${radius}`;
      if (format === "imap") expect(result.output).toBe(`base referer\ncircle /a ${coords}\n`);
      else {
        expect(result.output).toContain('shape="circle"');
        expect(result.output).toContain(`coords="${coords}"`);
      }
    }
    for (const shape of ["ellipse", "oval"]) {
      const result = await run(
        format,
        `graph { a [shape=${shape},width=1,height=0.5,fixedsize=true,URL="/a"] }`
      );
      expect(result.exitCode, result.stderr).toBe(0);
      expect(result.output).toContain(format === "imap" ? "poly /a " : 'shape="poly"');
    }
  }
);

test.each(["cmapx_np", "imap_np", "ismap"])("%s keeps circles rectangular", async (format) => {
  const result = await run(format, 'graph { a [shape=doublecircle,URL="/a"] }');
  expect(result).toMatchObject({ exitCode: 0, stderr: "" });
  expect(result.output).toContain(
    format === "cmapx_np" ? 'shape="rect"' : format === "ismap" ? "rectangle " : "rect "
  );
  expect(result.output).not.toContain("circle");
});

test("circle centers and outer radii follow DPI and size scaling", async () => {
  const coords = (text: string) => text.split('coords="')[1]!.split('"')[0]!.split(",").map(Number);
  const source =
    'graph { dpi=72; a [shape=doublecircle,fixedsize=true,width=1,height=1,URL="/a"] }';
  const normal = coords((await run("cmapx", source)).output);
  expect(normal).toHaveLength(3);
  for (const attributes of ["dpi=144", 'dpi=72; size="4,4!"', 'dpi=72; size="0.5,0.5"']) {
    const scaledSource = source.replace("dpi=72", attributes);
    const scaled = coords((await run("cmapx", scaledSource)).output);
    const [left, top, right, bottom] = coords((await run("cmapx_np", scaledSource)).output);
    expect(scaled).toHaveLength(3);
    const expected = [(left! + right!) / 2, (top! + bottom!) / 2, (right! - left!) / 2];
    scaled.forEach((value, i) => expect(Math.abs(value - expected[i]!)).toBeLessThanOrEqual(1));
    if (attributes === "dpi=144")
      scaled.forEach((value, i) => expect(Math.abs(value - normal[i]! * 2)).toBeLessThanOrEqual(1));
  }
});

test("unknown output formats still fail without touching destinations", async () => {
  expect(await run("unknown")).toMatchObject({
    exitCode: 1,
    stdout: "",
    output: "keep",
    stderr: expect.stringContaining("unknown format")
  });
});

test("maps preserve defaults, endpoint and label links, substitutions and scale", async () => {
  const source =
    'digraph G { dpi=144; URL="/graph"; a [label="Label",URL="/node/\\N",target="_blank"]; a -> b [URL="/edge",headURL="/head",tailURL="/tail",label="Link",labelURL="/label"]; c [tooltip="only tooltip"]; d [URL="/hidden",style=invis]; }';
  const result = await run("cmapx_np", source);
  expect(result).toMatchObject({ exitCode: 0, stderr: "" });
  for (const href of ["/graph", "/node/a", "/edge", "/head", "/tail", "/label"])
    expect(result.output).toContain(`href="${href}"`);
  expect(result.output).toContain('target="_blank"');
  expect(result.output).toContain('title="only tooltip"');
  expect(result.output).not.toContain("/hidden");
  const normal = await run("cmapx_np", source.replace("dpi=144", "dpi=72"));
  const coords = (text: string) => text.split('coords="')[1]!.split('"')[0]!.split(",").map(Number);
  coords(result.output).forEach((value, i) =>
    expect(Math.abs(value - 2 * coords(normal.output)[i]!)).toBeLessThanOrEqual(1)
  );
});

test.each(["T 1 2 0 10 999999999 -x", "T 1 2 0 10 1 -é"])(
  "malformed retained xdot fails before replacing output: %s",
  async (drawing) => {
    const result = await run("xdot_json", `graph { a [_draw_="${drawing}"] }`);
    expect(result).toMatchObject({
      exitCode: 1,
      output: "keep",
      stdout: "",
      stderr: expect.stringContaining("xdot")
    });
  }
);

test("PostScript accepts CSS named colors used by SVG", async () => {
  const result = await run(
    "ps",
    "graph { a [style=filled,fillcolor=lightblue,color=darkslategray] }"
  );
  expect(result).toMatchObject({ exitCode: 0, stderr: "" });
  expect(result.output).toContain("0.678 0.847 0.902 setrgbcolor");
  expect(result.output).toContain("0.184 0.31 0.31 setrgbcolor");
});

// Recorded Graphviz 16.1.3 PIC device selection; neighboring PostScript stays valid.
test("pic selects its own renderer and emits troff/PIC grammar", async () => {
  const source = 'graph G { a [shape=ellipse,fixedsize=true,width=1,height=.5,label=""] }';
  const result = await run("pic:pic:core", source);
  expect(result).toMatchObject({ exitCode: 0, stdout: "", stderr: "" });
  expect(result.output).toContain(".PS ");
  expect(result.output).toContain("ellipse attrs0 wid ");
  expect(result.output).toContain("\n.PE\n");
  expect(result.output).not.toContain("<svg");
  expect(await run("pic", source)).toEqual(result);
  expect(await run("pic:", source)).toMatchObject({
    exitCode: 1,
    output: "keep",
    stderr: expect.stringContaining("pic:pic:core")
  });
  expect((await run("ps", source)).output).toContain("%!PS-Adobe-3.0");
});

test.each(["pov", "pov:pov:core"])("%s selects the POV-Ray device", async (format) => {
  const result = await run(format);
  expect(result).toMatchObject({ exitCode: 0, stderr: "", stdout: "" });
  expect(result.output.startsWith("#version 3.6;\n")).toBe(true);
});
test.each(["pov:", "pov:svg:core"])("%s reports the available POV selector", async (format) => {
  expect(await run(format)).toMatchObject({ exitCode: 1, output: "keep", stdout: "", stderr: expect.stringContaining("use pov:pov:core") });
});
