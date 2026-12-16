import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import test from "node:test";
import { Shell, createMemoryFuseFileSystem, standardCommands } from "../../src/core.js";
import { mmdcCommands, type MmdcSettings } from "../../src/commands/mmdc/index.js";

const encoder = new TextEncoder();
const decoder = new TextDecoder();

test("mmdc is opt-in and not registered by default on Shell", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs: fs }).use(standardCommands());
  try {
    const res = await shell.exec("mmdc --version");
    assert.equal(res.exitCode, 127);
  } finally {
    await shell.dispose();
  }
});

test("Shell with mmdcCommands renders SVG and binary PNG across VFS files and pipelines with settings isolation", async () => {
  const fs = createMemoryFuseFileSystem();
  const mutableSettings: MmdcSettings = {
    theme: {
      mode: "light"
    }
  };
  const shell = new Shell({ fs: fs }).use(standardCommands()).use(mmdcCommands(mutableSettings));
  (mutableSettings as { theme: { mode: string } }).theme.mode = "dark";

  try {
    const diagram = "flowchart LR\n  Start([Start]) --> Check{Valid?}\n  Check -->|Yes| Done[Ship]\n";
    await writeFuseFile(fs, "/diagram.mmd", encoder.encode(diagram));

    const svgRes = await shell.exec("mmdc -i /diagram.mmd -o /out.svg");
    assert.equal(svgRes.exitCode, 0, svgRes.stderr);
    const svgText = decoder.decode(await readFuseFile(fs, "/out.svg"));
    assert.ok(svgText.startsWith("<svg"));
    assert.ok(svgText.includes('fill="white"'));

    const darkRes = await shell.exec("mmdc -i /diagram.mmd -o /dark.svg -t dark");
    assert.equal(darkRes.exitCode, 0, darkRes.stderr);
    const darkText = decoder.decode(await readFuseFile(fs, "/dark.svg"));
    assert.ok(darkText.includes("#1e293b"));
    assert.notEqual(svgText, darkText);

    const defaultOutput = await shell.exec("mmdc -i /diagram.mmd -t forest -I architecture");
    assert.equal(defaultOutput.exitCode, 0, defaultOutput.stderr);
    const defaultSvg = decoder.decode(await readFuseFile(fs, "/diagram.mmd.svg"));
    assert.ok(defaultSvg.includes('id="architecture"'));
    assert.ok(defaultSvg.includes("#166534"));

    const pipePng = await shell.exec(
      "printf 'flowchart LR\\n  A --> B\\n' | mmdc -i - -o - -e png -t dark -s 2 | cat > /pipe.png"
    );
    assert.equal(pipePng.exitCode, 0, pipePng.stderr);
    const pngBytes = await readFuseFile(fs, "/pipe.png");
    assert.deepEqual(Array.from(pngBytes.subarray(0, 8)), [137, 80, 78, 71, 13, 10, 26, 10]);

    // Failed render preserves existing /out.svg
    await writeFuseFile(fs, "/broken.mmd", encoder.encode("flowchart LR\n  subgraph Unclosed\n  A --> B\n"));
    const failRes = await shell.exec("mmdc -i /broken.mmd -o /out.svg");
    assert.equal(failRes.exitCode, 1);
    assert.match(failRes.stderr, /E_SYNTAX/);
    assert.equal(decoder.decode(await readFuseFile(fs, "/out.svg")), svgText);
  } finally {
    await shell.dispose();
  }
});

test("mmdc rewrites Markdown fences through the installed command plugin", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(mmdcCommands());
  const input = "# Notes\n\n```mermaid\nflowchart LR; A-->B\n```\n\n```mermaid\nsequenceDiagram\nA->>B: Hello\n```\n";
  try {
    await writeFuseFile(fs, "/notes.md", encoder.encode(input));
    const result = await shell.exec("mmdc -i /notes.md -o /rendered.md -q");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, "");
    assert.equal(decoder.decode(await readFuseFile(fs, "/rendered.md")),
      "# Notes\n\n![diagram](./rendered-1.svg)\n\n![diagram](./rendered-2.svg)\n");
    for (const index of [1, 2]) {
      assert.ok(decoder.decode(await readFuseFile(fs, `/rendered-${index}.svg`)).startsWith("<svg"));
    }
    assert.equal(decoder.decode(await readFuseFile(fs, "/notes.md")), input);
  } finally {
    await shell.dispose();
  }
});

test("the synchronous shortcut defers Markdown files to document rendering", async () => {
  const { evalSyncMmdc } = await import("../../src/commands/mmdc/registration.js");
  for (const input of ["notes.md", "notes.markdown"]) {
    let writes = 0;
    assert.equal(evalSyncMmdc(undefined, ["-i", input, "-o", "out.svg"],
      () => encoder.encode("flowchart LR; A-->B"), () => { writes++; return true; }), undefined);
    assert.equal(writes, 0);
  }
});

test("the bundled mmdc plugin renders requirement relationships", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(mmdcCommands());
  try {
    await writeFuseFile(fs, "/requirements.mmd", encoder.encode(
      'requirementDiagram\nrequirement target {\ntext: Ship reliably\n}\nelement test {\ntype: simulation\n}\ntest - satisfies -> target'
    ));
    const result = await shell.exec("mmdc -i /requirements.mmd -o /requirements.svg");
    assert.equal(result.exitCode, 0, result.stderr);
    const svg = decoder.decode(await readFuseFile(fs, "/requirements.svg"));
    assert.ok(svg.includes("Ship reliably"));
    assert.ok(svg.includes("satisfies"));
  } finally {
    await shell.dispose();
  }
});

test("mmdc generation status and quiet mode agree across shell and synchronous entry points", async () => {
  const { evalSyncMmdc } = await import("../../src/commands/mmdc/registration.js");
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(mmdcCommands());
  const source = encoder.encode("flowchart LR; A-->B");
  try {
    await writeFuseFile(fs, "/source.mmd", source);
    for (const flags of [[], ["-q"]]) {
      const argv = ["-i", "/source.mmd", "-o", "/result.svg", ...flags];
      const expected = flags.length ? "" : "Generating single mermaid chart\n";
      const result = await shell.exec("mmdc " + argv.join(" "));
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stdout, expected);
      assert.equal(result.stderr, "");
      const svg = await readFuseFile(fs, "/result.svg");
      assert.ok(decoder.decode(svg).startsWith("<svg"));
      assert.equal(evalSyncMmdc(undefined, argv, () => source, (_path, bytes) => {
        assert.deepEqual(bytes, svg);
        return true;
      }), expected);
    }
  } finally { await shell.dispose(); }
});
