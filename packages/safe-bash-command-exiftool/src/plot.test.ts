import assert from "node:assert/strict";
import { test } from "node:test";
import { SaxesParser } from "saxes";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/fs/memory";
import { readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import type { CommandContext } from "safe-bash-contracts/command";
import { createExiftoolCommand, evalSyncExiftool, type ExiftoolCommandOptions } from "./command.js";
import { createExiftoolArguments } from "./sdk.js";
import { inspectJpeg } from "./jpeg.js";
import { Plot } from "./plot.js";
import { Resources } from "./resources.js";
import recorded from "./fixtures/plot.json" with { type: "json" };

async function invoke(args: readonly string[], options?: ExiftoolCommandOptions,
  hooks: { signal?: AbortSignal; memoryBudget?: CommandContext["memoryBudget"]; read?: () => void; existing?: Record<string, string> } = {}) {
  const fs = createMemoryFuseFileSystem();
  let stdout = "", stderr = "", exitCode: number | undefined, error: unknown;
  try {
    for (const [name, hex] of Object.entries(recorded.files)) await writeFuseFile(fs, "/" + name, Buffer.from(hex, "hex"));
    for (const [name, text] of Object.entries(hooks.existing ?? {})) await writeFuseFile(fs, "/" + name, Buffer.from(text));
    const read = fs.read.bind(fs);
    fs.read = async (...args) => { const result = await read(...args); hooks.read?.(); return result; };
    try {
      ({ exitCode } = await createExiftoolCommand(options).execute({ command: "exiftool", args, fs, cwd: "/", env: {},
        signal: hooks.signal ?? new AbortController().signal, ...(hooks.memoryBudget ? { memoryBudget: hooks.memoryBudget } : {}),
        stdin: (async function* () {})(),
        stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      }));
    } catch (reason) { error = reason; }
    fs.read = read;
    for (const [name, hex] of Object.entries(recorded.files)) assert.equal(Buffer.from(await readFuseFile(fs, "/" + name)).toString("hex"), hex);
    const outputs: Record<string, string> = {};
    for (const entry of await readFuseDirectory(fs, "/")) {
      const name = new TextDecoder().decode(entry.name);
      if (!Object.hasOwn(recorded.files, name)) outputs[name] = new TextDecoder().decode(await readFuseFile(fs, "/" + name));
    }
    return { exitCode, stdout, stderr, outputs, error };
  } finally { await fs.destroy(); }
}

function chart(svg: string) {
  const nodes: { name: string; attributes: Record<string, string>; text: string }[] = [];
  const parser = new SaxesParser();
  parser.on("opentag", tag => nodes.push({ name: tag.name, attributes: tag.attributes, text: "" }));
  parser.on("text", text => { if (text.trim()) nodes.at(-1)!.text += text; });
  parser.write(svg).close();
  return nodes;
}

for (const row of recorded.cases) test(`plot matches recorded ${recorded.reference}: ${row.name}`, async () => {
  const result = await invoke(row.args);
  assert.equal(result.error, undefined);
  assert.equal(result.exitCode, row.exitCode, result.stderr);
  assert.equal(result.stderr, row.stderr);
  assert.deepEqual(chart(row.output ? result.outputs[row.output]! : result.stdout), chart(recorded.svg));
  if (row.output) assert.equal(result.stdout, "");
  assert.deepEqual(Object.keys(result.outputs), row.output ? [row.output] : []);
});

test("plot SDK uses the same aggregate renderer and VFS execution path", async () => {
  const { args } = createExiftoolArguments({ files: ["image.jpg", "other.jpg"], tags: ["ISO", "Artist"], plot: true, textOut: "chart.svg" }, { signal: new AbortController().signal });
  const result = await invoke(args);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(chart(result.outputs["chart.svg"]!), chart(recorded.svg));
  assert.equal(evalSyncExiftool(undefined, args), undefined);
});

test("plot reads samples in operand order and ignores nonnumeric tags", async () => {
  const result = await invoke(["-plot", "-ISO", "-Artist", "other.jpg", "image.jpg", "other.jpg"]);
  assert.equal(result.exitCode, 0, result.stderr);
  const paths = chart(result.stdout).filter(node => node.name === "path" && node.attributes.stroke === "red");
  assert.equal(paths.length, 1);
  assert.equal(paths[0]!.attributes.d, "M 80 40.2 432.5 544.8 785 40.2");
});

test("plot output admission includes the SVG once and diagnostics", async () => {
  for (const row of recorded.cases) {
    const normal = await invoke(row.args);
    assert.equal(normal.exitCode, 0, normal.stderr);
    const bytes = Buffer.byteLength(normal.stdout + normal.stderr + Object.values(normal.outputs).join(""));
    assert.equal((await invoke(row.args, { limits: { maxOutputBytes: bytes } })).error, undefined);
    const refused = await invoke(["-q", ...row.args], { limits: { maxOutputBytes: Buffer.byteLength(row.output ? normal.outputs[row.output]! : normal.stdout) - 1 } });
    assert.match(String(refused.error), /output budget exceeded/);
    assert.equal(refused.stdout, "");
    assert.deepEqual(refused.outputs, {});
  }
});

test("plot honors work, storage and input limits without publishing", async () => {
  for (const key of ["maxWork", "maxRetainedBytes", "maxInputBytes"] as const) {
    const result = await invoke(recorded.cases[1]!.args, { limits: { [key]: 1 } });
    assert.match(String(result.error), /budget exceeded/);
    assert.equal(result.stdout, "");
    assert.deepEqual(result.outputs, {});
  }
});

test("plot rendering admits cumulative work and storage and releases owner reservations", async () => {
  const signal = new AbortController().signal;
  const resources = new Resources({ signal });
  const tags = inspectJpeg(Buffer.from(recorded.files["image.jpg"], "hex"), resources, true).tags.filter(tag => tag.name === "ISO");
  const baseline = new Resources({ signal });
  const plot = new Plot(baseline);
  plot.add(tags);
  plot.render();
  for (const [kind, limit] of [["work", "maxWork"], ["retained", "maxRetainedBytes"]] as const) {
    const bounded = new Plot(new Resources({ signal, [limit]: baseline.usage[kind] - 1 }));
    bounded.add(tags);
    assert.throws(() => bounded.render(), /budget exceeded/);
  }
  let retained = 0, peak = 0;
  const memoryBudget = { reserve(bytes: number) {
    retained += bytes; peak = Math.max(peak, retained);
    return () => { retained -= bytes; };
  } };
  const args = ["-q", ...recorded.cases[1]!.args];
  assert.equal((await invoke(args, undefined, { memoryBudget })).error, undefined);
  assert.equal(retained, 0);
  const reason = new Error("plot memory refused");
  const refused = await invoke(args, undefined, { memoryBudget: { reserve(bytes) {
    if (retained + bytes > peak - 1) throw reason;
    return memoryBudget.reserve(bytes);
  } } });
  assert.equal(refused.error, reason);
  assert.deepEqual(refused.outputs, {});
  assert.equal(retained, 0);
});

test("plots handle constant samples and reject selections without numeric data", async () => {
  const constant = await invoke(["-plot", "-ISO", "image.jpg", "image.jpg"]);
  assert.equal(constant.exitCode, 0, constant.stderr);
  assert.equal(chart(constant.stdout).find(node => node.attributes.stroke === "red")!.attributes.d, "M 80 292.5 785 292.5");
  const empty = await invoke(["-plot", "-w", "chart.svg", "-Artist", "image.jpg", "other.jpg"]);
  assert.equal(empty.exitCode, 1);
  assert.match(empty.stderr, /No numerical data to plot/);
  assert.equal(empty.stdout, "");
  assert.deepEqual(empty.outputs, {});
});

test("plot cancellation between files prevents any chart publication", async () => {
  const controller = new AbortController();
  const reason = new Error("stop collecting plot samples");
  let reads = 0;
  const result = await invoke(recorded.cases[1]!.args, undefined, { signal: controller.signal, read() { reads++; controller.abort(reason); } });
  assert.equal(result.error, reason);
  assert.equal(reads, 1);
  assert.equal(result.stdout, "");
  assert.deepEqual(result.outputs, {});
});

test("plot preserves existing charts and rejects conflicting modes", async () => {
  const result = await invoke(recorded.cases[1]!.args, undefined, { existing: { "chart.svg": "keep" } });
  assert.equal(result.exitCode, 1);
  assert.deepEqual(result.outputs, { "chart.svg": "keep" });
  for (const flags of [["-j"], ["-ISO=300"], ["-htmlDump"], ["-v"], ["-W", "%t.txt"]]) {
    const refused = await invoke(["-plot", ...flags, "image.jpg"]);
    assert.equal(refused.exitCode, 1);
    assert.equal(refused.stdout, "");
    assert.deepEqual(refused.outputs, {});
  }
});
