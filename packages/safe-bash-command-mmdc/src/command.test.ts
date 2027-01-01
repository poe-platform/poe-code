import { mkdirFusePath, readFuseFile, resolveFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  createCommandArguments,
  type CommandContext
} from "safe-bash-contracts/command";
import {
  createMmdcCommand,
  createMmdcCommands,
  decodePngToRgba,
  mmdcCommands,
  MermaidError,
  parseMmdcArguments,
  renderMermaidPng,
  renderMermaidPdf,
  renderMermaidSvg,
  runMmdc,
  type MmdcSettings
} from "./index.js";

it("uses consistent viewport sizing for graphs and sequences and rejects fractional pixels", () => {
  for (const source of ["flowchart TD; A --> B", "sequenceDiagram\nA->>B: Hello"]) {
    const natural = renderMermaidSvg(source);
    const resized = renderMermaidSvg(source, { width: 320 });
    assert.equal(resized.width, 320);
    assert.equal(resized.height, Math.max(1, Math.round(320 * natural.height / natural.width)));
    for (const dimension of ["width", "height"] as const) {
      assert.throws(() => renderMermaidSvg(source, { [dimension]: 0.1 }), /positive integer/);
    }
  }
});

it("namespaces SVG definitions when embedding diagrams with different root IDs", () => {
  const source = "classDiagram\nclass Example";
  const first = renderMermaidSvg(source, { svgId: "first" }).svg;
  const second = renderMermaidSvg(source, { svgId: "second" }).svg;
  assert.ok(first.includes('id="svg-66-69-72-73-74-mmdc-shadow"'));
  assert.ok(second.includes('id="svg-73-65-63-6f-6e-64-mmdc-node-clip-0"'));
  assert.ok(second.includes('url(#svg-73-65-63-6f-6e-64-mmdc-node-clip-0)'));
  assert.ok(!second.includes('id="mmdc-shadow"'));
});

async function createTestVfs(initialFiles: Record<string, string | Uint8Array> = {}) {
  const files = createMemoryFuseFileSystem();
  await mkdirFusePath(files, "/vfs");
  for (const [path, value] of Object.entries(initialFiles)) {
    await writeFuseFile(files, path, typeof value === "string" ? new TextEncoder().encode(value) : value);
  }
  return { files, fs: files };
}

function createMockContext(
  argv: readonly string[],
  vfs: Awaited<ReturnType<typeof createTestVfs>>,
  stdinText = ""
) {
  const carrier = createCommandArguments(argv);
  const stdoutChunks: Uint8Array[] = [];
  const stderrChunks: Uint8Array[] = [];
  const context = {
    command: "mmdc",
    args: carrier.args,
    argumentValues: carrier,
    cwd: "/vfs",
    env: {},
    signal: new AbortController().signal,
    stdin: (async function* () {
      if (stdinText.length > 0) {
        yield new TextEncoder().encode(stdinText);
      }
    })(),
    stdout: {
      async write(bytes: Uint8Array) {
        stdoutChunks.push(bytes.slice());
      }
    },
    stderr: {
      async write(bytes: Uint8Array) {
        stderrChunks.push(bytes.slice());
      }
    },
    registerCleanup() {},
    fs: vfs.fs
  } as unknown as CommandContext;

  const concatBytes = (chunks: readonly Uint8Array[]) => {
    const total = chunks.reduce((acc, c) => acc + c.byteLength, 0);
    const out = new Uint8Array(total);
    let offset = 0;
    for (const c of chunks) {
      out.set(c, offset);
      offset += c.byteLength;
    }
    return out;
  };

  return {
    context,
    stdoutBytes: () => concatBytes(stdoutChunks),
    stdoutText: () => new TextDecoder().decode(concatBytes(stdoutChunks)),
    stderrText: () => new TextDecoder().decode(concatBytes(stderrChunks))
  };
}

it("injects host drawing styles once through command factories and typed or literal run options", async () => {
  const source = "flowchart LR\nA --> B";
  const plain = renderMermaidSvg(source).svg;
  const vfs = await createTestVfs();
  let calls = 0;
  const drawingStyle = Object.freeze({ styleSvg(svg: string) {
    assert.equal(svg, plain);
    calls++;
    return svg + "<!-- styled 😀 -->";
  } });
  const settings = { drawingStyle };
  const commands = [createMmdcCommand(settings), ...createMmdcCommands(settings), ...mmdcCommands(settings)];
  settings.drawingStyle = { styleSvg: () => { throw new Error("settings were not captured"); } };
  try {
    for (const execute of [
      ...commands.map(command => (context: CommandContext) => command.execute(context)),
      (context: CommandContext) => runMmdc(context, { drawingStyle, input: "-", output: "-" }),
      (context: CommandContext) => runMmdc(context, { drawingStyle, argv: ["-i", "-", "-o", "-"] })
    ]) {
      const run = createMockContext(["-i", "-", "-o", "-"], vfs, source);
      const before = calls;
      assert.equal((await execute(run.context)).exitCode, 0, run.stderrText());
      assert.equal(calls, before + 1);
      assert.equal(run.stdoutText(), plain + "<!-- styled 😀 -->");
    }
  } finally {
    await vfs.fs.destroy();
  }
});

it("rejects oversized styled SVG before publishing files or stdout", async () => {
  const source = "flowchart LR\nA --> B";
  const maxOutputBytes = new TextEncoder().encode(renderMermaidSvg(source).svg).byteLength;
  const vfs = await createTestVfs({ "/vfs/output.svg": "existing" });
  try {
    for (const output of ["output.svg", "-"]) {
      const run = createMockContext([], vfs, source);
      const result = await runMmdc(run.context, {
        input: "-", output, quiet: true, limits: { maxOutputBytes },
        drawingStyle: { styleSvg: svg => svg + "<!-- 😀 -->" }
      });
      assert.equal(result.exitCode, 1);
      assert.ok(result.error instanceof MermaidError && result.error.limit === "maxOutputBytes");
      assert.equal(run.stdoutText(), "");
      assert.equal(new TextDecoder().decode(await readFuseFile(vfs.fs, "/vfs/output.svg")), "existing");
    }
  } finally {
    await vfs.fs.destroy();
  }
});

it("does not apply SVG drawing styles to PNG or PDF output", async () => {
  const vfs = await createTestVfs();
  try {
    for (const outputFormat of ["png", "pdf"] as const) {
      const run = createMockContext([], vfs, "flowchart LR\nA --> B");
      const result = await runMmdc(run.context, {
        input: "-", output: "-", outputFormat, width: 80, height: 60,
        drawingStyle: { styleSvg: () => { throw new Error("SVG style invoked"); } }
      });
      assert.equal(result.exitCode, 0, run.stderrText());
      assert.ok(run.stdoutBytes().length > 0);
    }
  } finally {
    await vfs.fs.destroy();
  }
});

it("publishes authored node and link opacity through the mmdc command", async () => {
  const source = "flowchart LR\nA --> B\nstyle A opacity:0.25\nlinkStyle 0 opacity:0.5";
  const vfs = await createTestVfs({ "/vfs/input.mmd": source });
  const { context } = createMockContext(["-i", "input.mmd", "-o", "output.svg"], vfs);
  assert.equal((await createMmdcCommand().execute(context)).exitCode, 0);
  const svg = new TextDecoder().decode(await readFuseFile(vfs.files, "/vfs/output.svg"));
  assert.ok(svg.includes('data-id="A" opacity="0.25"'));
  assert.ok(svg.split('<g class="mmdc-edge"')[1]!.split(">")[0]!.includes('opacity="0.5"'));
});

it("publishes full viewport backgrounds through CLI arguments and SDK settings", async () => {
  const source = "flowchart TB\nA[Draft] --> B[Ready]\n";
  const vfs = await createTestVfs({ "/vfs/input.mmd": source });
  try {
    for (const size of [{ width: 420, height: 260 }, { width: 220, height: 600 }]) {
      for (const backgroundColor of ["#123456", "transparent"]) {
        const options = { ...size, backgroundColor, pdfFit: true };
        for (const [format, expected] of [
          ["svg", new TextEncoder().encode(renderMermaidSvg(source, options).svg)],
          ["pdf", renderMermaidPdf(source, options).pdf],
          ["png", renderMermaidPng(source, options).png]
        ] as const) {
          const output = `output.${format}`;
          const cli = createMockContext(["-i", "input.mmd", "-o", output, "-w", String(size.width), "-H", String(size.height), "-b", backgroundColor, "--pdfFit", "-q"], vfs);
          assert.equal((await createMmdcCommand().execute(cli.context)).exitCode, 0, cli.stderrText());
          assert.deepEqual(await readFuseFile(vfs.fs, `/vfs/${output}`), expected);
          const sdk = createMockContext([], vfs);
          assert.equal((await runMmdc(sdk.context, { ...options, input: "input.mmd", output, quiet: true })).exitCode, 0, sdk.stderrText());
          assert.deepEqual(await readFuseFile(vfs.fs, `/vfs/${output}`), expected);
        }
      }
    }
  } finally {
    await vfs.fs.destroy();
  }
});

it("preserves stroke opacity through the public mmdc command", async () => {
  const source = "flowchart LR\nA[Alpha]\nstyle A stroke-opacity:0.25";
  const vfs = await createTestVfs({ "/vfs/input.mmd": source });
  const { context } = createMockContext(["-i", "input.mmd", "-o", "output.svg"], vfs);
  assert.equal((await createMmdcCommand().execute(context)).exitCode, 0);
  const svg = new TextDecoder().decode(await readFuseFile(vfs.files, "/vfs/output.svg"));
  assert.equal(svg, renderMermaidSvg(source).svg);
  assert.ok(svg.includes('stroke-opacity="0.25"'));
});

it("renders authored font style through the public command", async () => {
  const source = "flowchart LR\nA[Alpha] -->|edge| B[Beta]\nclassDef emphasis font-style:italic\nclass A emphasis\nlinkStyle 0 font-style:italic";
  const vfs = await createTestVfs({ "/vfs/input.mmd": source });
  const { context } = createMockContext(["-i", "input.mmd", "-o", "output.svg"], vfs);
  assert.equal((await createMmdcCommand().execute(context)).exitCode, 0);
  const svg = new TextDecoder().decode(await readFuseFile(vfs.files, "/vfs/output.svg"));
  assert.equal(svg, renderMermaidSvg(source).svg);
  assert.match(svg, /<text\b[^>]*font-style="italic"[^>]*>Alpha<\/text>/);
  assert.match(svg, /<text\b[^>]*font-style="italic"[^>]*>edge<\/text>/);
});

describe("caller execution budget", () => {
  const source = "flowchart LR\nA[Start] --> B[Done]\n";

  it("propagates an entry refusal without replacing the destination", async () => {
    const vfs = await createTestVfs({ "/vfs/input.mmd": source, "/vfs/out.svg": "original" });
    const run = createMockContext(["-i", "input.mmd", "-o", "out.svg", "-w", "160", "-H", "100"], vfs);
    const stop = new Error("owner-entry-stop");
    await assert.rejects(async () => createMmdcCommand().execute({
      ...run.context,
      checkBudget() { throw stop; }
    }), error => error === stop);
    assert.equal(new TextDecoder().decode(await readFuseFile(vfs.fs, "/vfs/out.svg")), "original");
    assert.equal(run.stdoutText(), "");
    assert.equal(run.stderrText(), "");
  });

  for (const format of ["svg", "png", "pdf"]) {
    it(`checks throughout ${format} rendering and before publication`, async () => {
      const vfs = await createTestVfs({ "/vfs/input.mmd": source });
      const args = ["-i", "input.mmd", "-o", `out.${format}`, "-e", format, "-w", "160", "-H", "100", "--quiet"];
      const control = createMockContext(args, vfs);
      let checks = 0;
      assert.equal((await createMmdcCommand().execute({
        ...control.context,
        checkBudget() { checks++; }
      })).exitCode, 0, control.stderrText());
      const expected = await readFuseFile(vfs.fs, `/vfs/out.${format}`);
      assert.ok(expected.byteLength > 0);
      assert.ok(checks > 10, "substantial rendering must consult the owner repeatedly");

      for (const stopAt of [1, Math.floor(checks / 2), checks]) {
        for (const output of [`out.${format}`, `new.${format}`, "-"]) {
          await writeFuseFile(vfs.fs, `/vfs/out.${format}`, new TextEncoder().encode("original"));
          const run = createMockContext([
            "-i", "input.mmd", "-o", output, "-e", format, "-w", "160", "-H", "100", "--quiet"
          ], vfs);
          // Even errors recognized by mmdc belong to the owner and must escape unchanged.
          const stop = stopAt === 1 ? new Error("owner-stop") : new MermaidError("E_LIMIT", "owner-stop");
          let observed = 0;
          await assert.rejects(runMmdc({
            ...run.context,
            checkBudget() { if (++observed === stopAt) throw stop; }
          }), error => error === stop);
          assert.equal(observed, stopAt);
          assert.equal(new TextDecoder().decode(await readFuseFile(vfs.fs, `/vfs/out.${format}`)), "original");
          await assert.rejects(resolveFusePath(vfs.fs, `/vfs/new.${format}`), { code: "ENOENT" });
          assert.equal(run.stdoutText(), "");
          assert.equal(run.stderrText(), "");
        }
      }
    });
  }
});

describe("caller input budget", () => {
  const source = "flowchart LR\nA[Start] --> B[Done]\n";
  const config = '{"theme":"dark"}';

  it("preserves caller errors and existing SVG/PNG outputs on file or stdin rejection", async () => {
    for (const format of ["svg", "png"]) {
      for (const input of ["input.mmd", "-"]) {
        const vfs = await createTestVfs({ "/vfs/input.mmd": source, [`/vfs/out.${format}`]: "SAVED" });
        const run = createMockContext(["-i", input, "-o", `out.${format}`], vfs, source);
        const stop = new Error("owner-input-stop");
        const observed: number[] = [];
        await assert.rejects(runMmdc({
          ...run.context,
          inputBudget: { maxBytes: 33, check(bytes) { observed.push(bytes); throw stop; } }
        }), error => error === stop);
        assert.deepEqual(observed, [34]);
        assert.equal(new TextDecoder().decode(await readFuseFile(vfs.fs, `/vfs/out.${format}`)), "SAVED");
        assert.equal(run.stdoutText(), "");
      }
    }
  });

  it("charges config and diagram bytes once, cumulatively, for files and chunked stdin", async () => {
    for (const input of ["input.mmd", "-"]) {
      for (const withConfig of [false, true]) {
        const expected = new TextEncoder().encode(source + (withConfig ? config : "")).byteLength;
        for (const maxBytes of [expected - 1, expected]) {
          const vfs = await createTestVfs({ "/vfs/input.mmd": source, "/vfs/config.json": config, "/vfs/out.svg": "SAVED" });
          const run = createMockContext(["-i", input, "-o", "out.svg", ...(withConfig ? ["-c", "config.json"] : [])], vfs);
          const observed: number[] = [];
          const stop = new Error("owner-input-stop");
          const context: CommandContext = {
            ...run.context,
            stdin: (async function* () {
              yield new TextEncoder().encode(source.slice(0, 10));
              yield new TextEncoder().encode(source.slice(10));
            })(),
            inputBudget: { maxBytes, check(bytes) { observed.push(bytes); if (bytes > maxBytes) throw stop; } }
          };
          if (maxBytes < expected) {
            await assert.rejects(runMmdc(context), error => error === stop);
            assert.equal(new TextDecoder().decode(await readFuseFile(vfs.fs, "/vfs/out.svg")), "SAVED");
          } else {
            assert.equal((await runMmdc(context)).exitCode, 0, run.stderrText());
            assert.ok(new TextDecoder().decode(await readFuseFile(vfs.fs, "/vfs/out.svg")).startsWith("<svg"));
          }
          const configBytes = withConfig ? new TextEncoder().encode(config).byteLength : 0;
          assert.deepEqual(observed, [...(withConfig ? [configBytes] : []), ...(input === "-" ? [configBytes + 10] : []), expected]);
        }
      }
    }
  });
});

it("renders sequence controls through the command and preserves output on syntax errors", async () => {
  const source = "sequenceDiagram\nautonumber\npar tasks\ncreate participant B\nA->>B: hello\nand cleanup\ndestroy B\nB->>A: bye\nend";
  const vfs = await createTestVfs({ "/vfs/result.svg": "retained" });
  const success = createMockContext(["-i", "-", "-o", "/vfs/result.svg"], vfs, source);
  assert.equal((await runMmdc(success.context)).exitCode, 0, success.stderrText());
  const expected = renderMermaidSvg(source).svg;
  assert.equal(new TextDecoder().decode(await readFuseFile(vfs.fs, "/vfs/result.svg")), expected);
  assert.ok(expected.includes("1: hello") && expected.includes("2: bye"));
  assert.ok(expected.includes("B__destroy"));
  const invalid = createMockContext(["-i", "-", "-o", "/vfs/result.svg"], vfs,
    "sequenceDiagram\ncreate participant B\nB->>A: wrong");
  assert.notEqual((await runMmdc(invalid.context)).exitCode, 0);
  assert.ok(invalid.stderrText().includes("created participant"));
  assert.equal(new TextDecoder().decode(await readFuseFile(vfs.fs, "/vfs/result.svg")), expected);
});

describe("mmdc CLI grammar, VFS command execution, and SDK parity", () => {
  it("reports missing raster glyphs without creating, replacing, or streaming output", async () => {
    for (const format of ["png", "pdf"]) {
      const vfs = await createTestVfs({ "/vfs/existing": "keep this output" });
      for (const output of ["/vfs/existing", "/vfs/new", "-"]) {
        const run = createMockContext(["-o", output, "-e", format], vfs, 'flowchart LR\n A["\uE000"]');
        assert.equal((await runMmdc(run.context)).exitCode, 1);
        assert.ok(run.stderrText().includes("E_UNSUPPORTED"));
        assert.ok(run.stderrText().includes("U+E000"));
        assert.equal(run.stdoutText(), output === "-" ? "" : "Generating single mermaid chart\n");
      }
      assert.equal(new TextDecoder().decode(await readFuseFile(vfs.fs, "/vfs/existing")), "keep this output");
      await assert.rejects(readFuseFile(vfs.fs, "/vfs/new"), { code: "ENOENT" });
      const svg = createMockContext(["-o", "-"], vfs, 'flowchart LR\n A["😀"]');
      assert.equal((await runMmdc(svg.context)).exitCode, 0);
      assert.ok(svg.stdoutText().includes("😀"));
      assert.equal(svg.stderrText(), "");
    }
  });

  it("uses standard stdin, output filename, format override, and scale defaults", () => {
    const stdin = parseMmdcArguments([]);
    assert.equal(stdin.input, "-");
    assert.equal(stdin.output, "out.svg");
    assert.equal(renderMermaidPng("flowchart LR\n A --> B").scale, 1);
    assert.deepEqual(Array.from(decodePngToRgba(renderMermaidPng("flowchart LR\n A --> B").png).rgba.slice(0, 4)), [255, 255, 255, 255]);
    assert.equal(parseMmdcArguments(["-i", "architecture.mmd"]).output, "architecture.mmd.svg");
    assert.equal(parseMmdcArguments(["-i", "-", "-e", "png"]).output, "out.png");
    assert.equal(parseMmdcArguments(["-o", "/dev/stdout"]).output, "-");
    assert.equal(parseMmdcArguments(["-o", "diagram.svg", "-e", "png"]).outputFormat, "png");
  });

  it("accepts standard theme names through both CLI and SDK", () => {
    const source = "flowchart LR\n A --> B";
    for (const theme of ["default", "neutral", "forest", "base", "dark"] as const) {
      assert.equal(parseMmdcArguments(["-t", theme]).theme, theme);
      assert.ok(renderMermaidSvg(source, { theme }).svg.startsWith("<svg"));
    }
  });

  it("honors config scale when no CLI scale is supplied and exposes SVG IDs through typed SDK options", async () => {
    const source = "flowchart LR\n A --> B";
    const vfs = await createTestVfs({ "/vfs/config.json": JSON.stringify({ scale: 0.5 }), "/vfs/source.mmd": source });
    const context = createMockContext(["-i", "/vfs/source.mmd", "-o", "-", "-e", "png", "-c", "/vfs/config.json"], vfs);
    assert.equal((await runMmdc(context.context)).exitCode, 0);
    assert.deepEqual(context.stdoutBytes(), renderMermaidPng(source, { scale: 0.5 }).png);
    const typed = createMockContext([], vfs, source);
    assert.equal((await runMmdc(typed.context, { input: "-", output: "-", svgId: "architecture" })).exitCode, 0);
    assert.ok(typed.stdoutText().includes('id="architecture"'));
    assert.ok(renderMermaidSvg(source, { svgId: 'a"b' }).svg.includes('id="a&quot;b"'));
  });

  it("accepts standard Mermaid flowchart configuration and theme variables", async () => {
    const source = "flowchart TD\n A[Start] --> B[End]";
    const config = { theme: "forest", flowchart: { nodeSpacing: 48, rankSpacing: 96, wrappingWidth: 160 },
      themeVariables: { primaryColor: "#dcfce7", primaryTextColor: "#14532d", lineColor: "#166534" } };
    const vfs = await createTestVfs({ "/vfs/config.json": JSON.stringify(config) });
    const run = createMockContext(["-i", "-", "-o", "-", "-c", "/vfs/config.json"], vfs, source);
    assert.equal((await runMmdc(run.context)).exitCode, 0, run.stderrText());
    assert.ok(run.stdoutText().includes("#166534"));
    const sdk = renderMermaidSvg(source, { mermaidConfig: config });
    assert.equal(run.stdoutText(), sdk.svg);
    const override = createMockContext(["-i", "-", "-o", "-", "-t", "dark", "-c", "/vfs/config.json"], vfs, source);
    assert.equal((await runMmdc(override.context)).exitCode, 0);
    assert.equal(override.stdoutText(), sdk.svg);
    const typed = createMockContext([], vfs, source);
    assert.equal((await runMmdc(typed.context, { input: "-", output: "-", mermaidConfig: config })).exitCode, 0);
    assert.equal(typed.stdoutText(), sdk.svg);
  });

  it("rejects malformed nested configuration instead of silently ignoring it", () => {
    for (const mermaidConfig of [{ theme: { light: true } }, { theme: { dark: [] } }]) {
      assert.throws(() => renderMermaidSvg("flowchart LR\n A --> B", { mermaidConfig }),
        (error: unknown) => (error as { code?: string }).code === "E_CONFIG");
    }
  });

  it("uses explicit format before the output extension and rejects unsupported formats", () => {
    assert.equal(parseMmdcArguments(["-i", "in.mmd", "-o", "out.svg"]).outputFormat, "svg");
    assert.equal(parseMmdcArguments(["-i", "in.mmd", "-o", "out.png"]).outputFormat, "png");
    assert.equal(parseMmdcArguments(["-i", "-", "-o", "-"]).outputFormat, "svg");
    assert.equal(parseMmdcArguments(["-i", "-", "-o", "-", "-e", "png"]).outputFormat, "png");
    assert.equal(parseMmdcArguments(["-i", "in.mmd", "-o", "out.png"]).scale, undefined);

    assert.equal(parseMmdcArguments(["-i", "in.mmd", "-o", "out.svg", "-e", "png"]).outputFormat, "png");
    assert.equal(parseMmdcArguments(["-i", "in.mmd", "-o", "out.pdf"]).outputFormat, "pdf");
    assert.throws(
      () => parseMmdcArguments(["-i", "in.mmd", "-o", "out.svg", "-t", "unknown"]),
      (err: unknown) => (err as { exitCode?: number }).exitCode === 2
    );
    assert.throws(
      () => parseMmdcArguments(["-i", "in.mmd", "-o", "out.svg", "--cssFile", "inject.css"]),
      (err: unknown) => (err as { exitCode?: number }).exitCode === 2
    );
  });

  it("executes with VFS files, pipes, light/dark themes, settings immutability, and preserves output on failure", async () => {
    const source = "flowchart LR\n  A([Start]) --> B{Check}\n  B -->|OK| C[End]\n";
    const vfs = await createTestVfs({
      "/vfs/diagram.mmd": source,
      "/vfs/invalid.mmd": "flowchart LR\n  subgraph Unclosed\n  A --> B\n"
    });

    const mutableSettings: { theme: { mode: "light" | "dark"; light: { accent: string } } } = {
      theme: {
        mode: "light",
        light: { accent: "#2563eb" }
      }
    };
    const cmd = createMmdcCommand(mutableSettings as MmdcSettings);
    const plugin = mmdcCommands(mutableSettings as MmdcSettings);
    assert.equal(plugin.length, 1);
    // Mutate caller settings after command creation to prove snapshot isolation
    mutableSettings.theme.mode = "dark";

    // Render light SVG (using snapshotted 'light' default from settings)
    const runLight = createMockContext(["-i", "/vfs/diagram.mmd", "-o", "/vfs/light.svg"], vfs);
    const resLight = await cmd.execute(runLight.context);
    assert.equal(resLight.exitCode, 0);
    const lightSvgText = new TextDecoder().decode((await readFuseFile(vfs.files, "/vfs/light.svg")));
    assert.ok(lightSvgText.includes('fill="white"'));

    // Render dark SVG
    const runDark = createMockContext(
      ["-i", "/vfs/diagram.mmd", "-o", "/vfs/dark.svg", "-t", "dark"],
      vfs
    );
    const resDark = await cmd.execute(runDark.context);
    assert.equal(resDark.exitCode, 0);
    const darkSvgText = new TextDecoder().decode((await readFuseFile(vfs.files, "/vfs/dark.svg")));
    assert.ok(darkSvgText.includes("#1e293b"));
    assert.notEqual(lightSvgText, darkSvgText);

    // Render PNG at scale 2
    const runPng = createMockContext(
      ["-i", "/vfs/diagram.mmd", "-o", "/vfs/out.png", "-t", "dark", "-s", "2"],
      vfs
    );
    const resPng = await cmd.execute(runPng.context);
    assert.equal(resPng.exitCode, 0);
    const pngBytes = (await readFuseFile(vfs.files, "/vfs/out.png"));
    assert.deepEqual(Array.from(pngBytes.subarray(0, 8)), [137, 80, 78, 71, 13, 10, 26, 10]);

    // Piped stdin -> stdout SVG
    const runPipeSvg = createMockContext(["-i", "-", "-o", "-", "-t", "light"], vfs, source);
    const resPipeSvg = await cmd.execute(runPipeSvg.context);
    assert.equal(resPipeSvg.exitCode, 0);
    assert.equal(runPipeSvg.stdoutText(), lightSvgText);
    assert.equal(runPipeSvg.stderrText(), "");

    // Piped stdin -> stdout PNG
    const runPipePng = createMockContext(
      ["-i", "-", "-o", "-", "-e", "png", "-t", "dark", "-s", "2"],
      vfs,
      source
    );
    const resPipePng = await cmd.execute(runPipePng.context);
    assert.equal(resPipePng.exitCode, 0);
    assert.deepEqual(runPipePng.stdoutBytes(), pngBytes);

    // Invalid source must exit 1, emit source location on stderr, and preserve existing /vfs/light.svg
    const runInvalid = createMockContext(
      ["-i", "/vfs/invalid.mmd", "-o", "/vfs/light.svg"],
      vfs
    );
    const resInvalid = await cmd.execute(runInvalid.context);
    assert.equal(resInvalid.exitCode, 1);
    assert.ok(runInvalid.stderrText().includes("E_SYNTAX"));
    assert.equal(new TextDecoder().decode((await readFuseFile(vfs.files, "/vfs/light.svg"))), lightSvgText);

    // Input/output alias rejected with exit 1
    const runAlias = createMockContext(
      ["-i", "/vfs/light.svg", "-o", "/vfs/light.svg"],
      vfs
    );
    const resAlias = await cmd.execute(runAlias.context);
    assert.equal(resAlias.exitCode, 1);

    // PDF output is supported
    const runPdf = createMockContext(["-i", "/vfs/diagram.mmd", "-o", "/vfs/diagram.pdf"], vfs);
    const resPdf = await cmd.execute(runPdf.context);
    assert.equal(resPdf.exitCode, 0);
    assert.equal(new TextDecoder().decode((await readFuseFile(vfs.files, "/vfs/diagram.pdf")).subarray(0, 8)), "%PDF-1.7");

    // SDK parity
    const sdkSvg = renderMermaidSvg(source, { theme: "light" });
    assert.equal(sdkSvg.svg, lightSvgText);

    const sdkPng = renderMermaidPng(source, { theme: "dark", scale: 2 });
    assert.deepEqual(sdkPng.png, pngBytes);

    // Typed runMmdc parity
    const typedRun = createMockContext([], vfs, source);
    const resTyped = await runMmdc(typedRun.context, {
      input: "-",
      output: "-",
      outputFormat: "svg",
      themeMode: "light"
    });
    assert.equal(resTyped.exitCode, 0);
    assert.equal(typedRun.stdoutText(), lightSvgText);
  });
});

it("accepts attached values for every supported short value option", () => {
  const pairs = [["-i", "diagram.mmd"], ["-o", "out.png"], ["-e", "png"],
    ["-t", "dark"], ["-w", "120"], ["-H", "80"], ["-s", "2"],
    ["-b", "#abcdef"], ["-c", "config.json"], ["-I", "diagram"]];
  assert.deepEqual(parseMmdcArguments(pairs.map(pair => pair.join(""))),
    parseMmdcArguments(pairs.flat()));
});

it("normalizes /dev/stdin before deriving the default output", () => {
  assert.deepEqual(parseMmdcArguments(["-i", "/dev/stdin"]), parseMmdcArguments(["-i", "-"]));
});

it("uses Letter paper by default through the command and typed SDK", async () => {
  const { PdfDocument } = await import("@poe-code/pdf-ast");
  for (const typed of [false, true]) {
    const run = createMockContext(typed ? [] : ["-o", "-", "-e", "pdf", "-w", "120", "-H", "80"], await createTestVfs(), "graph TD; A[Hello]-->B");
    const result = await runMmdc(run.context, typed ? { input: "-", output: "-", outputFormat: "pdf", width: 120, height: 80 } : undefined);
    assert.equal(result.exitCode, 0, run.stderrText());
    const page = PdfDocument.load(run.stdoutBytes()).getPage(0);
    assert.deepEqual(page.getSize(), { width: 612, height: 792 });
    assert.ok(page.extractText().includes("Hello"));
    assert.equal(run.stderrText(), "");
  }
});

it("renders fitted PDF pages from stdin with both fit flags and attached options", async () => {
  const { PdfDocument } = await import("@poe-code/pdf-ast");
  for (const flag of ["-f", "--pdfFit"]) {
    const run = createMockContext(["-i/dev/stdin", "-o/dev/stdout", "-epdf", "-w120", "-H80", flag], await createTestVfs(), "graph TD; A-->B");
    assert.equal((await runMmdc(run.context)).exitCode, 0, run.stderrText());
    const page = PdfDocument.load(run.stdoutBytes()).getPages()[0]!;
    assert.equal(page.width, 90);
    assert.equal(page.height, 60);
  }
});

it("supports typed PDF fit options and rejects mixing them with argv", async () => {
  const run = createMockContext([], await createTestVfs(), "graph TD; A-->B");
  assert.equal((await runMmdc(run.context, { input: "/dev/stdin", output: "-", outputFormat: "pdf", pdfFit: true })).exitCode, 0, run.stderrText());
  assert.ok(run.stdoutText().startsWith("%PDF-"));
  const mixed = createMockContext([], await createTestVfs());
  assert.equal((await runMmdc(mixed.context, { argv: [], pdfFit: false })).exitCode, 2);
});

it('standard command collection renders each core family through CLI and SDK', async () => {
  const { createMmdcCommands } = await import('./index.js');
  const options: import('./index.js').MmdcCommandsOptions = {};
  const commands = createMmdcCommands(options);
  assert.equal(commands.length, 1);
  for (const source of ['mindmap\nRoot\n  Child', 'gantt\nTask: 2026-01-01, 2d', 'timeline\n2026: Launch', 'journey\nTask: 4: Me', 'gitGraph\ncommit']) {
    const run = createMockContext(['-o', '-', '-e', 'svg'], await createTestVfs(), source);
    assert.equal((await commands[0]!.execute(run.context)).exitCode, 0, run.stderrText());
    assert.equal(run.stdoutText(), renderMermaidSvg(source).svg);
  }
});

// Filename and Markdown replacement contract from mermaid-cli src/index.js,
// revision 1423a0d7967d275a9d360ba0617f569550827c8b (run and markdownImage).
it("renders Markdown fences into numbered images and preserves surrounding text", async () => {
  const source = "# Notes\n\n```mermaid\nflowchart LR\n A --> B\n```\n\nBetween\n\n:::mermaid\nsequenceDiagram\n A->>B: Hello\n:::\n";
  const vfs = await createTestVfs({ "/vfs/notes.md": source });
  const run = createMockContext(["-i", "notes.md", "-o", "rendered.md"], vfs);
  const result = await runMmdc(run.context);
  assert.equal(result.exitCode, 0, run.stderrText());
  assert.equal(new TextDecoder().decode(await readFuseFile(vfs.fs, "/vfs/rendered.md")),
    "# Notes\n\n![diagram](./rendered-1.svg)\n\nBetween\n\n![diagram](./rendered-2.svg)\n");
  for (const number of [1, 2]) {
    assert.ok(new TextDecoder().decode(await readFuseFile(vfs.fs, `/vfs/rendered-${number}.svg`)).startsWith("<svg"));
  }
  assert.equal(run.stdoutText(), "Found 2 mermaid charts in Markdown input\n ✅ ./rendered-1.svg\n ✅ ./rendered-2.svg\n ✅ rendered.md\n");
  assert.equal(result.accounting.sourceBytes, new TextEncoder().encode(source).byteLength);
  assert.equal(new TextDecoder().decode(await readFuseFile(vfs.fs, "/vfs/notes.md")), source);
});

const containerDiagram = "flowchart LR\nA[Start] --> B[Finish]\n";
const containerFence = "```mermaid\n" + containerDiagram + "```";
const containerImage = "![diagram](./output-1.svg)";
// Recorded CommonMark 0.31.2 block classifications: four columns (including
// a tab) introduce literal code; fenced blocks allow at most three spaces.
// https://spec.commonmark.org/0.31.2/#indented-code-blocks
for (const [name, literal] of [
  ["four spaces", "    ```mermaid\n    flowchart LR\n    A[Draft] --> B[Review]\n    ```\n"],
  ["eight spaces", "        ```mermaid\n        flowchart LR\n        A[Draft] --> B[Review]\n        ```\n"],
  ["tab", "\t```mermaid\n\tflowchart LR\n\tA[Draft] --> B[Review]\n\t```\n"],
  ["invalid syntax", "    ```mermaid\n    flowchart BAD\n    ```\n"],
  ["indented backtick closer", "````text\n    ````\n```mermaid\nflowchart BAD\n```\n````\n"],
  ["indented tilde closer", "~~~~text\n\t~~~~\n~~~mermaid\nflowchart BAD\n~~~\n~~~~\n"]
] as const) {
  for (const realDiagram of [false, true]) {
    it(`preserves literal Markdown code: ${name}, real diagram: ${realDiagram}`, async () => {
      const prefix = `Example:\n\n${literal}\n`;
      const source = prefix + (realDiagram ? `${containerFence}\n` : "");
      const vfs = await createTestVfs({ "/vfs/notes.md": source });
      const run = createMockContext(["-i", "notes.md", "-o", "output.md", "-q"], vfs);
      const result = await createMmdcCommand().execute(run.context);
      assert.equal(result.exitCode, 0, run.stderrText());
      assert.equal(run.stderrText(), "");
      assert.equal(run.stdoutText(), "");
      assert.equal(new TextDecoder().decode(await readFuseFile(vfs.fs, "/vfs/output.md")),
        prefix + (realDiagram ? `${containerImage}\n` : ""));
      assert.equal(new TextDecoder().decode(await readFuseFile(vfs.fs, "/vfs/notes.md")), source);
      if (realDiagram) {
        const svg = new TextDecoder().decode(await readFuseFile(vfs.fs, "/vfs/output-1.svg"));
        assert.ok(svg.startsWith("<svg"));
        assert.ok(svg.includes("Start"));
        assert.ok(!svg.includes("Draft"));
      }
      await assert.rejects(readFuseFile(vfs.fs, `/vfs/output-${realDiagram ? 2 : 1}.svg`));
    });
  }
}

for (const [name, source, expected, diagrams] of [
  ["one-space fence (CommonMark)", ` ${containerFence.replaceAll("\n", "\n ")}\n`, `${containerImage}\n`, 1],
  ["three-space fence (CommonMark)", `   ${containerFence.replaceAll("\n", "\n   ")}\n`, `${containerImage}\n`, 1],
  ["note", `:::note\n\n${containerFence}\n\n:::\n`, `:::note\n\n${containerImage}\n\n:::\n`, 1],
  ["titled tip", `:::tip[Diagram]\nBefore\n${containerFence}\nAfter\n:::\n`, `:::tip[Diagram]\nBefore\n${containerImage}\nAfter\n:::\n`, 1],
  ["nested containers", `::::note\n:::tip\n${containerFence}\n:::\n::::\n`, `::::note\n:::tip\n${containerImage}\n:::\n::::\n`, 1],
  ["inside and outside", `:::note\n${containerFence}\n:::\n\n\`\`\`mermaid\nflowchart LR\nC[Outside] --> D[Done]\n\`\`\`\n`, `:::note\n${containerImage}\n:::\n\n![diagram](./output-2.svg)\n`, 2],
  ["plain fence", `${containerFence}\n`, `${containerImage}\n`, 1],
  ["prose", `Before\n\n${containerFence}\n\nAfter\n`, `Before\n\n${containerImage}\n\nAfter\n`, 1],
  ["colon Mermaid", `:::mermaid\n${containerDiagram}:::\n`, `${containerImage}\n`, 1],
  ["tilde Mermaid", `~~~mermaid\n${containerDiagram}~~~\n`, `${containerImage}\n`, 1],
  ["backtick example", `\`\`\`\`text\n:::note\n${containerFence}\n:::\n\`\`\`\`\n`, `\`\`\`\`text\n:::note\n${containerFence}\n:::\n\`\`\`\`\n`, 0],
  ["tilde example", `~~~~text\n~~~mermaid\n${containerDiagram}~~~\n${containerFence}\n~~~~\n`, `~~~~text\n~~~mermaid\n${containerDiagram}~~~\n${containerFence}\n~~~~\n`, 0],
  ["no diagrams", ":::note\nJust text\n:::\n", ":::note\nJust text\n:::\n", 0],
  ["empty note", `:::note\n:::\n\n${containerFence}\n`, `:::note\n:::\n\n${containerImage}\n`, 1]
] as const) {
  it(`renders Markdown containers and fences: ${name}`, async () => {
    const vfs = await createTestVfs({ "/vfs/notes.md": source });
    const run = createMockContext(["-i", "notes.md", "-o", "output.md", "-q"], vfs);
    assert.equal((await createMmdcCommand().execute(run.context)).exitCode, 0, run.stderrText());
    assert.equal(run.stderrText(), "");
    assert.equal(run.stdoutText(), "");
    assert.equal(new TextDecoder().decode(await readFuseFile(vfs.fs, "/vfs/output.md")), expected);
    assert.equal(new TextDecoder().decode(await readFuseFile(vfs.fs, "/vfs/notes.md")), source);
    for (let number = 1; number <= diagrams; number++) {
      const svg = new TextDecoder().decode(await readFuseFile(vfs.fs, `/vfs/output-${number}.svg`));
      assert.ok(svg.startsWith("<svg"));
      assert.ok(svg.includes(number === 1 ? "Start" : "Outside"));
    }
    await assert.rejects(readFuseFile(vfs.fs, `/vfs/output-${diagrams + 1}.svg`));
  });
}

it("supports artefact directories, image formats, accessibility text, and typed SDK options", async () => {
  const source = '```mermaid\nflowchart LR\n accTitle: A "title"\n accDescr: A [diagram]\n A --> B\n```\n';
  const vfs = await createTestVfs({ "/vfs/notes.markdown": source });
  await mkdirFusePath(vfs.fs, "/vfs/images");
  await mkdirFusePath(vfs.fs, "/vfs/docs");
  const cli = createMockContext(["-i", "notes.markdown", "-o", "docs/out.markdown", "-aimages", "-e", "png", "-s", "0.1", "-q"], vfs);
  assert.equal((await runMmdc(cli.context)).exitCode, 0, cli.stderrText());
  assert.equal(new TextDecoder().decode(await readFuseFile(vfs.fs, "/vfs/docs/out.markdown")),
    '![A \\[diagram\\]](./../images/out-1.png "A \\"title\\"")\n');
  assert.deepEqual(Array.from((await readFuseFile(vfs.fs, "/vfs/images/out-1.png")).slice(0, 8)), [137, 80, 78, 71, 13, 10, 26, 10]);
  assert.equal(cli.stdoutText(), "");
  const sdk = createMockContext([], vfs);
  assert.equal((await runMmdc(sdk.context, { input: "notes.markdown", output: "docs/out.markdown", artefacts: "images", outputFormat: "png", scale: 0.1, quiet: true })).exitCode, 0, sdk.stderrText());
  assert.equal(parseMmdcArguments(["--artefacts=images"]).artefacts, "images");
});

for (const format of ["svg", "png", "pdf"]) {
  it(`links two ${format} images with punctuation in filenames and artefact directories`, async () => {
    const fence = '```mermaid\nflowchart LR\n accTitle: A "title"\n accDescr: A [diagram]\n A --> B\n```';
    const source = `# Notes\n\n${fence}\n\nBetween\n\n${fence}\n`;
    const vfs = await createTestVfs({ "/vfs/input.md": source });
    await mkdirFusePath(vfs.fs, "/vfs/docs");
    await mkdirFusePath(vfs.fs, "/vfs/images #%)");
    const run = createMockContext([
      "-i", "input.md", "-o", "docs/report #%) café.md", "--artefacts", "images #%)",
      "-e", format, "-s", "0.1", "-q"
    ], vfs);
    assert.equal((await runMmdc(run.context)).exitCode, 0, run.stderrText());
    const links = [1, 2].map(number =>
      `![A \\[diagram\\]](./../images%20%23%25%29/report%20%23%25%29%20caf%C3%A9-${number}.${format} "A \\"title\\"")`);
    const markdown = new TextDecoder().decode(await readFuseFile(vfs.fs, "/vfs/docs/report #%) café.md"));
    assert.equal(markdown, `# Notes\n\n${links[0]}\n\nBetween\n\n${links[1]}\n`);
    const destinations = [...markdown.matchAll(/\]\((\S+) "/g)];
    assert.equal(destinations.length, 2);
    for (const [index, match] of destinations.entries()) {
      const url = new URL(match[1]!, "https://example.test/vfs/docs/report.md");
      assert.equal(url.hash, "");
      assert.equal(url.search, "");
      const path = decodeURIComponent(url.pathname);
      assert.equal(path, `/vfs/images #%)/report #%) café-${index + 1}.${format}`);
      assert.ok((await readFuseFile(vfs.fs, path)).byteLength > 0);
    }
    assert.equal(new TextDecoder().decode(await readFuseFile(vfs.fs, "/vfs/input.md")), source);
  });
}

it("uses image templates and default output names without writing the template itself", async () => {
  const vfs = await createTestVfs({ "/vfs/notes.md": "```mermaid\nflowchart LR; A-->B\n```\n" });
  for (const argv of [["-i", "notes.md"], ["-i", "notes.md", "-o", "picture.png", "-e", "svg"]]) {
    const run = createMockContext(argv, vfs);
    assert.equal((await runMmdc(run.context)).exitCode, 0, run.stderrText());
  }
  for (const path of ["notes.md-1.svg", "picture-1.png"]) {
    assert.ok(new TextDecoder().decode(await readFuseFile(vfs.fs, `/vfs/${path}`)).startsWith("<svg"));
  }
  for (const path of ["notes.md.svg", "picture.png"]) await assert.rejects(readFuseFile(vfs.fs, `/vfs/${path}`));
});

it("copies Markdown with no diagrams and ignores other code fences", async () => {
  const source = "# No charts\r\n\r\n````text\r\n```mermaid\r\nnot a diagram\r\n```\r\n````\r\n";
  const vfs = await createTestVfs({ "/vfs/notes.md": source });
  const run = createMockContext(["-i", "notes.md", "-o", "copy.md"], vfs);
  const result = await runMmdc(run.context);
  assert.equal(result.exitCode, 0, run.stderrText());
  assert.equal(new TextDecoder().decode(await readFuseFile(vfs.fs, "/vfs/copy.md")), source);
  assert.equal(result.accounting.sourceBytes, new TextEncoder().encode(source).byteLength);
});

it("rejects Markdown stdout and generated output aliases without changing the input", async () => {
  const source = "```mermaid\nflowchart LR; A-->B\n```\n";
  const vfs = await createTestVfs({ "/vfs/notes.md": source, "/vfs/out-1.svg": source });
  await vfs.fs.link!((await resolveFusePath(vfs.fs, "/vfs/notes.md")).ino,
    (await resolveFusePath(vfs.fs, "/vfs")).ino, new TextEncoder().encode("alias-1.svg"));
  for (const output of ["-", "notes.md", "alias.svg"]) {
    const run = createMockContext(["-i", "notes.md", "-o", output], vfs);
    assert.notEqual((await runMmdc(run.context)).exitCode, 0);
    assert.equal(run.stdoutText(), "");
    assert.equal(new TextDecoder().decode(await readFuseFile(vfs.fs, "/vfs/notes.md")), source);
  }
});

it("shares rendering limits across Markdown diagrams and preserves the document on failure", async () => {
  const source = "```mermaid\nflowchart LR; A-->B\n```\n".repeat(2);
  const vfs = await createTestVfs({ "/vfs/notes.md": source, "/vfs/out.md": "original" });
  const run = createMockContext(["-i", "notes.md", "-o", "out.md"], vfs);
  const result = await runMmdc(run.context, { limits: { maxNodes: 3 } });
  assert.equal(result.exitCode, 1);
  assert.equal((result.error as { limit?: string }).limit, "maxNodes");
  assert.equal(new TextDecoder().decode(await readFuseFile(vfs.fs, "/vfs/out.md")), "original");
  await assert.rejects(readFuseFile(vfs.fs, "/vfs/out-2.svg"));
});

it("enforces Markdown source and rewritten output limits even without diagrams", async () => {
  const source = "# Notes\n".repeat(8);
  const vfs = await createTestVfs({ "/vfs/notes.md": source, "/vfs/out.md": "original" });
  for (const limits of [{ maxSourceBytes: 8 }, { maxOutputBytes: 8 }, { maxWork: 8 }, { maxMemoryBytes: 8 }]) {
    const run = createMockContext(["-i", "notes.md", "-o", "out.md", "-q"], vfs);
    assert.notEqual((await runMmdc(run.context, { limits })).exitCode, 0);
    assert.equal(new TextDecoder().decode(await readFuseFile(vfs.fs, "/vfs/out.md")), "original");
  }
});

it("cancels while scanning Markdown prose before publishing files", async () => {
  const { registerYieldCheckpoint } = await import("safe-bash-contracts/yield");
  const source = "# Notes\n".repeat(100);
  const vfs = await createTestVfs({ "/vfs/notes.md": source, "/vfs/out.md": "original" });
  const run = createMockContext(["-i", "notes.md", "-o", "out.md"], vfs);
  const controller = new AbortController();
  let checkpoints = 0;
  registerYieldCheckpoint(controller.signal, () => {
    if (++checkpoints === 5) controller.abort(new Error("cancel Markdown"));
  });
  await assert.rejects(runMmdc({ ...run.context, signal: controller.signal }), /cancel Markdown/);
  assert.equal(new TextDecoder().decode(await readFuseFile(vfs.fs, "/vfs/out.md")), "original");
});

it("renders added diagram families through the VFS command and leaves no output on syntax failure", async () => {
  for (const source of [
    'requirementDiagram\nrequirement r {\ntext: Required\n}',
    'C4Context\nPerson(user, "User")',
    'quadrantChart\nPoint: [0.2, 0.3]',
    'xychart-beta\nbar [1, 2]',
    'sankey-beta\nSource,Target,10',
    'block-beta\ncolumns 2\na b'
  ]) {
    const vfs = await createTestVfs({ "/vfs/input.mmd": source });
    const mock = createMockContext(["-i", "input.mmd", "-o", "output.svg"], vfs);
    assert.equal((await runMmdc(mock.context)).exitCode, 0);
    assert.equal(mock.stderrText(), "");
    assert.ok(new TextDecoder().decode(await readFuseFile(vfs.fs, "/vfs/output.svg")).startsWith("<svg"));
  }
  const vfs = await createTestVfs({ "/vfs/input.mmd": "xychart-beta\nbar [invalid]" });
  const mock = createMockContext(["-i", "input.mmd", "-o", "output.svg"], vfs);
  assert.equal((await runMmdc(mock.context)).exitCode, 1);
  assert.ok(mock.stderrText().includes("finite"));
  await assert.rejects(readFuseFile(vfs.fs, "/vfs/output.svg"));
});

// Recorded Mermaid CLI 11.12.0 behavior: status goes to stdout; -o - implies quiet.
it("reports single-diagram generation and suppresses status for quiet and piped output", async () => {
  const source = "flowchart LR; A --> B";
  const expected = renderMermaidSvg(source).svg;
  const vfs = await createTestVfs({ "/vfs/input.mmd": source });
  for (const flags of [[], ["-q"], ["--quiet"]]) {
    const run = createMockContext(["-i", "input.mmd", "-o", "output.svg", ...flags], vfs);
    const result = await runMmdc(run.context);
    assert.equal(result.exitCode, 0, run.stderrText());
    assert.equal(run.stdoutText(), flags.length ? "" : "Generating single mermaid chart\n");
    assert.equal(run.stderrText(), "");
    assert.equal(new TextDecoder().decode(await readFuseFile(vfs.fs, "/vfs/output.svg")), expected);
    assert.equal(result.accounting.outputBytes, new TextEncoder().encode(expected + run.stdoutText()).byteLength);
  }
  for (const output of ["-", "/dev/stdout"]) {
    const run = createMockContext(["-i", "input.mmd", "-o", output], vfs);
    assert.equal((await runMmdc(run.context)).exitCode, 0, run.stderrText());
    assert.equal(run.stdoutText(), expected);
    assert.equal(run.stderrText(), "");
  }
  for (const quiet of [false, true]) {
    const run = createMockContext([], vfs, source);
    assert.equal((await runMmdc(run.context, { output: "output.svg", quiet })).exitCode, 0);
    assert.equal(run.stdoutText(), quiet ? "" : "Generating single mermaid chart\n");
    assert.equal(run.stderrText(), "");
    assert.equal(new TextDecoder().decode(await readFuseFile(vfs.fs, "/vfs/output.svg")), expected);
  }
});

it("keeps quiet-mode errors visible and preserves existing output", async () => {
  const vfs = await createTestVfs({ "/vfs/output.svg": "keep" });
  const run = createMockContext(["-q", "-o", "output.svg"], vfs, "not a diagram");
  assert.equal((await runMmdc(run.context)).exitCode, 1);
  assert.equal(run.stdoutText(), "");
  assert.ok(run.stderrText().includes("mmdc:"));
  assert.equal(new TextDecoder().decode(await readFuseFile(vfs.fs, "/vfs/output.svg")), "keep");
});

it("preserves PDF destinations and stdout when vector rendering exceeds its budget", async () => {
  const source = 'flowchart LR; A[Start]-->B[Finish]';
  for (const limits of [{ maxWork: 100 }, { maxMemoryBytes: 1024 }, { maxOutputBytes: 1024 }]) {
    const vfs = await createTestVfs({ "/vfs/diagram.pdf": "original" });
    for (const output of ["diagram.pdf", "new.pdf", "-"]) {
      const run = createMockContext(["-o", output, "-e", "pdf", "-q"], vfs, source);
      const result = await runMmdc(run.context, { limits });
      assert.equal(result.exitCode, 1);
      assert.equal((result.error as { code?: string }).code, "E_LIMIT");
      assert.equal(run.stdoutBytes().length, 0);
    }
    assert.equal(new TextDecoder().decode(await readFuseFile(vfs.fs, "/vfs/diagram.pdf")), "original");
    await assert.rejects(readFuseFile(vfs.fs, "/vfs/new.pdf"), { code: "ENOENT" });
  }
});


it("renders modern flowchart shapes through mmdc and preserves output after invalid metadata", async () => {
  const source = 'flowchart LR\nsubgraph s\ndirection TB\nA@{ shape: doc, label: "Report" } --> B@{ shape: database }\nend';
  const vfs = await createTestVfs({ "/vfs/diagram.svg": "previous output" });
  const run = createMockContext(["-i", "-", "-o", "/vfs/diagram.svg"], vfs, source);
  assert.equal((await runMmdc(run.context)).exitCode, 0, run.stderrText());
  assert.equal(run.stdoutText(), "Generating single mermaid chart\n");
  assert.equal(run.stderrText(), "");
  const output = new TextDecoder().decode(await readFuseFile(vfs.fs, "/vfs/diagram.svg"));
  assert.equal(output, renderMermaidSvg(source).svg);
  const invalid = createMockContext(["-o", "/vfs/diagram.svg"], vfs, 'flowchart LR\nA@{ shape: missing }');
  assert.equal((await runMmdc(invalid.context)).exitCode, 1);
  assert.ok(invalid.stderrText().includes("Unknown flowchart shape"));
  assert.equal(new TextDecoder().decode(await readFuseFile(vfs.fs, "/vfs/diagram.svg")), output);
});

it("publishes authored node and link dash patterns through the mmdc command", async () => {
  const source = "flowchart LR\nA --> B\nstyle A stroke-dasharray:8 4\nlinkStyle 0 stroke-dasharray:3 2";
  const vfs = await createTestVfs({ "/vfs/input.mmd": source });
  const { context } = createMockContext(["-i", "input.mmd", "-o", "output.svg"], vfs);
  assert.equal((await createMmdcCommand().execute(context)).exitCode, 0);
  const svg = new TextDecoder().decode(await readFuseFile(vfs.files, "/vfs/output.svg"));
  assert.ok(svg.includes('stroke-dasharray="8 4"'));
  assert.ok(svg.includes('stroke-dasharray="3 2"'));
});


it("preserves fill opacity through the public mmdc command", async () => {
  const source = "flowchart LR\nA[Alpha]\nstyle A fill-opacity:0.25";
  const vfs = await createTestVfs({ "/vfs/input.mmd": source });
  const { context } = createMockContext(["-i", "input.mmd", "-o", "output.svg"], vfs);
  assert.equal((await createMmdcCommand().execute(context)).exitCode, 0);
  const svg = new TextDecoder().decode(await readFuseFile(vfs.files, "/vfs/output.svg"));
  assert.equal(svg, renderMermaidSvg(source).svg);
  assert.ok(svg.includes('fill-opacity="0.25"'));
});

it("publishes authored node and link font sizes through the mmdc command", async () => {
  const source = "flowchart LR\nA[Alpha] -->|Link| B\nstyle A font-size:30px\nlinkStyle 0 font-size:24px";
  const vfs = await createTestVfs({ "/vfs/input.mmd": source });
  const { context } = createMockContext(["-i", "input.mmd", "-o", "output.svg"], vfs);
  assert.equal((await createMmdcCommand().execute(context)).exitCode, 0);
  const svg = new TextDecoder().decode(await readFuseFile(vfs.files, "/vfs/output.svg"));
  assert.equal(svg, renderMermaidSvg(source).svg);
  assert.ok(svg.includes('font-size="30"'));
  assert.ok(svg.includes('font-size="24"'));
});

it("renders authored font weights through the public mmdc command", async () => {
  const source = "flowchart LR\nA[Alpha] -->|Heavy| B\nstyle A font-weight:900\nlinkStyle 0 font-weight:bold";
  const vfs = await createTestVfs({ "/vfs/input.mmd": source });
  const { context } = createMockContext(["-i", "input.mmd", "-o", "output.svg"], vfs);
  assert.equal((await createMmdcCommand().execute(context)).exitCode, 0);
  const svg = new TextDecoder().decode(await readFuseFile(vfs.fs, "/vfs/output.svg"));
  assert.ok(svg.includes('font-weight="900"'));
  assert.ok(svg.includes('font-weight="700"'));
});
