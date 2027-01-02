import { expect, test } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import {
  bindFileOutputBudget, commandRuntimeIdentity, createCommandArguments, readFuseFile, toByteSource, writeFuseFile,
  type CommandContext, type PluginHost
} from "safe-bash-contracts";
import { createVegaCommand, createVegaCommands, vegaCommands, type VegaCommandsOptions } from "./index.js";

const encoder = new TextEncoder(), decoder = new TextDecoder();
const spec = JSON.stringify({ width: 120, height: 80, padding: 0, marks: [{ type: "rect", encode: { enter: { x: { value: 10 }, y: { value: 10 }, width: { value: 30 }, height: { value: 20 }, fill: { value: "#ff0000" } } } }] });

async function run(args: string[] = [], options: VegaCommandsOptions = {}, settings: {
  name?: string; source?: string; files?: Record<string, string>; context?: Partial<CommandContext>;
} = {}) {
  const fs = createMemoryFuseFileSystem(), stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
  for (const [path, text] of Object.entries(settings.files ?? {})) await writeFuseFile(fs, path, encoder.encode(text));
  const name = settings.name ?? "vega";
  const command = createVegaCommands(options).find(command => command.name === name)!;
  const context: CommandContext = {
    command: name, args: createCommandArguments(args).args, cwd: "/", env: {}, fs,
    signal: new AbortController().signal, stdin: toByteSource(settings.source ?? spec),
    stdout: { async write(bytes) { stdout.push(bytes.slice()); } },
    stderr: { async write(bytes) { stderr.push(bytes.slice()); } }, ...settings.context
  };
  const result = await command.execute(context);
  return { ...result, fs, stdout: new Uint8Array(stdout.flatMap(bytes => [...bytes])), stderr: decoder.decode(new Uint8Array(stderr.flatMap(bytes => [...bytes]))) };
}

test("renders stdin to SVG stdout with native dimensions and marks", async () => {
  const result = await run();
  expect(result.exitCode, result.stderr).toBe(0);
  expect(result.stderr).toBe("");
  const svg = decoder.decode(result.stdout);
  expect(svg).toContain("<svg");
  expect(svg).toContain('width="120"');
  expect(svg).toContain('height="80"');
  expect(svg).toContain("#ff0000");
});

test.each(["vg2svg", "vg2png", "vg2pdf"])("renders the %s alias to its fixed format", async name => {
  const result = await run([], {}, { name });
  expect(result.exitCode, result.stderr).toBe(0);
  if (name === "vg2svg") expect(decoder.decode(result.stdout)).toContain("<svg");
  if (name === "vg2png") expect([...result.stdout.subarray(0, 8)]).toEqual([137, 80, 78, 71, 13, 10, 26, 10]);
  if (name === "vg2pdf") expect(decoder.decode(result.stdout.subarray(0, 5))).toBe("%PDF-");
});

test("writes SVG, PNG, PDF and offline HTML files inferred from extension", async () => {
  for (const extension of ["svg", "png", "pdf", "html"]) {
    const result = await run(["input.json", `out.${extension}`], {}, { files: { "/input.json": spec } });
    expect(result.exitCode, result.stderr).toBe(0);
    expect(result.stdout).toHaveLength(0);
    const bytes = await readFuseFile(result.fs, `/out.${extension}`);
    expect(bytes.length).toBeGreaterThan(20);
    if (extension === "html") {
      expect(decoder.decode(bytes).toLowerCase()).toContain("<!doctype html>");
      expect(decoder.decode(bytes)).toContain("<svg");
      expect(decoder.decode(bytes)).not.toContain("<script src=");
    }
    expect(decoder.decode(await readFuseFile(result.fs, "/input.json"))).toBe(spec);
  }
});

test("SVG header is opt-in and supports a combined scale option", async () => {
  const result = await run(["-hs=2"], {}, { name: "vg2svg" });
  expect(result.exitCode, result.stderr).toBe(0);
  expect(decoder.decode(result.stdout)).toContain('<?xml version="1.0" encoding="utf-8"?>\n<!DOCTYPE svg PUBLIC "-//W3C//DTD SVG 1.1//EN" "http://www.w3.org/Graphics/SVG/1.1/DTD/svg11.dtd">\n<svg');
  expect(decoder.decode(result.stdout)).toContain('width="240"');
  expect(decoder.decode(result.stdout)).toContain('height="160"');
});

test("loglevel filters genuine engine warnings without changing rendered output", async () => {
  const source = JSON.stringify({ width: 20, height: 10, padding: 0, data: [{ name: "t", values: [] }], scales: [{ name: "x", domain: { data: "t", field: "x" }, range: "width" }] });
  const quiet = await run(["--loglevel", "error"], {}, { name: "vg2svg", source });
  expect(quiet.exitCode, quiet.stderr).toBe(0);
  expect(quiet.stderr).toBe("");
  const warned = await run(["--loglevel", "warn"], {}, { name: "vg2svg", source });
  expect(warned.exitCode, warned.stderr).toBe(0);
  expect(warned.stdout).toEqual(quiet.stdout);
  expect(warned.stderr).toBe('WARN Infinite extent for field "x": [Infinity, -Infinity]\n');
  const bounded = await run(["-o", "out.svg"], { limits: { maxOutputBytes: quiet.stdout.length } }, { source, files: { "/out.svg": "original" } });
  expect(bounded.exitCode).toBe(1);
  expect(bounded.stderr).toContain("output byte limit");
  expect(decoder.decode(await readFuseFile(bounded.fs, "/out.svg"))).toBe("original");
});

test("scale and PNG PPI change image dimensions", async () => {
  const result = await run(["--scale", "2", "--ppi", "144"], {}, { name: "vg2png" });
  expect(result.exitCode, result.stderr).toBe(0);
  const view = new DataView(result.stdout.buffer, result.stdout.byteOffset, result.stdout.byteLength);
  expect([view.getUint32(16), view.getUint32(20)]).toEqual([480, 320]);
});

test("reads config and number/time locales from SafeFS", async () => {
  const source = JSON.stringify({ width: 200, height: 40, padding: 0, marks: [{ type: "text", encode: { enter: {
    text: { signal: "format(1234.5, ',.1f') + ' ' + utcFormat(utc(2020,0,1), '%B')" }, x: { value: 0 }, y: { value: 20 }
  } } }] });
  const result = await run(["-c", "config.json", "-f", "number.json", "--timeFormat", "time.json"], {}, {
    source, files: {
      "/config.json": '{"background":"#abcdef"}',
      "/number.json": '{"decimal":",","thousands":".","grouping":[3],"currency":["€",""]}',
      "/time.json": JSON.stringify({ dateTime: "%x %X", date: "%d/%m/%Y", time: "%H:%M:%S", periods: ["AM", "PM"], days: ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"], shortDays: ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"], months: ["Januar", "Februar", "März", "April", "Mai", "Juni", "Juli", "August", "September", "Oktober", "November", "Dezember"], shortMonths: ["Jan", "Feb", "Mär", "Apr", "Mai", "Jun", "Jul", "Aug", "Sep", "Okt", "Nov", "Dez"] })
    }
  });
  expect(result.exitCode, result.stderr).toBe(0);
  expect(decoder.decode(result.stdout)).toContain("1.234,5 Januar");
  expect(decoder.decode(result.stdout)).toContain("#abcdef");
});

test("resolves data relative to the input directory and explicit file URL bases", async () => {
  const source = JSON.stringify({ width: 100, height: 40, data: [{ name: "table", url: "values.json" }], marks: [{ type: "text", from: { data: "table" }, encode: { enter: { text: { field: "label" }, y: { value: 20 } } } }] });
  for (const args of [["chart.json"], ["-b", "file:///data/", "chart.json"], ["-b", "/data", "chart.json"]]) {
    const fs = createMemoryFuseFileSystem();
    await fs.mkdir!(fs.root, encoder.encode("data"), 0o755);
    await writeFuseFile(fs, "/data/chart.json", encoder.encode(source));
    await writeFuseFile(fs, "/data/values.json", encoder.encode('[{"label":"Local data"}]'));
    const result = await run(args, {}, { context: { fs, cwd: "/data" } });
    expect(result.exitCode, result.stderr).toBe(0);
    expect(decoder.decode(result.stdout)).toContain("Local data");
  }
});

test("seeded renders are deterministic without affecting the next invocation", async () => {
  const source = JSON.stringify({ width: 100, height: 30, marks: [{ type: "text", encode: { enter: { text: { signal: "random()" }, y: { value: 15 } } } }] });
  const first = await run(["--seed", "17"], {}, { source });
  const other = await run(["--seed", "19"], {}, { source });
  const repeated = await run(["--seed", "17"], {}, { source });
  expect(first.exitCode, first.stderr).toBe(0);
  expect(repeated.stdout).toEqual(first.stdout);
  expect(other.stdout).not.toEqual(first.stdout);
});

test.each([
  { source: "{broken", args: [], error: "JSON" },
  { source: "[]", args: [], error: "object" },
  { source: spec, args: ["-c", "config.json"], files: { "/config.json": "null" }, error: "object" },
  { source: spec, args: ["-c", "config.js"], files: { "/config.js": "export default {}" }, error: "JSON" },
  { source: spec, args: ["--bad-option"], error: "unknown option" },
  { source: JSON.stringify({ data: [{ name: "table", url: "https://example.com/data.json" }] }), args: [], error: "" }
])("does not overwrite outputs on invalid input: $error", async ({ source, args, files, error }) => {
  const result = await run([...args, "-o", "out.svg"], {}, { source, files: { ...files, "/out.svg": "original" } });
  expect(result.exitCode).toBe(1);
  expect(result.stdout).toHaveLength(0);
  expect(result.stderr).toContain(error);
  expect(decoder.decode(await readFuseFile(result.fs, "/out.svg"))).toBe("original");
});

test.each([
  { maxInputBytes: 10 }, { maxOutputBytes: 10 }, { maxPixels: 1 }, { maxOperations: 0 }, { maxItems: 0 }
])("refuses resource exhaustion before output publication: %j", async limits => {
  const result = await run(["-o", "out.png"], { limits }, { files: { "/out.png": "original" } });
  expect(result.exitCode).toBe(1);
  expect(result.stdout).toHaveLength(0);
  expect(result.stderr.length).toBeGreaterThan(0);
  expect(decoder.decode(await readFuseFile(result.fs, "/out.png"))).toBe("original");
});

test("counts configuration and input bytes together", async () => {
  const result = await run(["-c", "config.json"], { limits: { maxInputBytes: encoder.encode(spec).length + 1 } }, { files: { "/config.json": "{}" } });
  expect(result.exitCode).toBe(1);
  expect(result.stdout).toHaveLength(0);
});

test("counts every distinct input file", async () => {
  const result = await run(["chart.json", "-c", "config.json"], { limits: { maxFiles: 1 } }, { files: { "/chart.json": spec, "/config.json": "{}" } });
  expect(result.exitCode).toBe(1);
  expect(result.stderr).toContain("file limit");
  expect(result.stdout).toHaveLength(0);
});

test("propagates cancellation, host execution and input budget failures unchanged", async () => {
  const reason = new Error("host refused");
  const controller = new AbortController(); controller.abort(reason);
  await expect(run([], {}, { context: { signal: controller.signal } })).rejects.toBe(reason);
  await expect(run([], {}, { context: { checkBudget() { throw reason; } } })).rejects.toBe(reason);
  await expect(run([], {}, { context: { inputBudget: { maxBytes: 100_000, check() { throw reason; } } } })).rejects.toBe(reason);
});

test("propagates a failed stdout sink without converting it into a chart error", async () => {
  const reason = new Error("consumer closed"); let errors = 0;
  await expect(run([], {}, { context: { stdout: { async write() { throw reason; } }, stderr: { async write() { errors++; } } } })).rejects.toBe(reason);
  expect(errors).toBe(0);
});

test("checks the shell output budget before opening an existing destination", async () => {
  const fs = createMemoryFuseFileSystem(), reason = new Error("shell output limit");
  await writeFuseFile(fs, "/out.svg", encoder.encode("original"));
  const context = { registerCleanup() {} };
  bindFileOutputBudget(context, () => ({ async write() { throw reason; } }));
  await expect(run(["-o", "out.svg"], {}, { context: { ...context, fs } })).rejects.toBe(reason);
  expect(decoder.decode(await readFuseFile(fs, "/out.svg"))).toBe("original");
});

test("help requires no input reads and describes upstream flags", async () => {
  const result = await run(["--help"], {}, { source: "invalid" });
  expect(result.exitCode).toBe(0);
  expect(decoder.decode(result.stdout)).toContain("-f, --format");
  expect(decoder.decode(result.stdout)).toContain("--output-format");
});

test("exports one command and a four-command plugin with runtime ownership", () => {
  expect(createVegaCommand().name).toBe("vega");
  expect(createVegaCommands().map(command => command.name)).toEqual(["vega", "vg2svg", "vg2png", "vg2pdf"]);
  const registered: string[] = [];
  const host = { commands: { register(command: { name: string }, options: { replace?: boolean }) { expect(options.replace).toBe(true); registered.push(command.name); } } };
  vegaCommands({ replace: true }).setup(host as PluginHost);
  expect(registered).toEqual(["vega", "vg2svg", "vg2png", "vg2pdf"]);
  for (const command of createVegaCommands()) expect(command.runtimeIdentity).toBe(commandRuntimeIdentity);
});

test.each([-1, NaN, Infinity, 1.5])("rejects invalid limits at construction: %s", maxFiles => {
  expect(() => createVegaCommand({ limits: { maxFiles } })).toThrow("nonnegative safe integer");
});

test("failed data callbacks retain the CLI read failure latch before publication", async () => {
  const source = JSON.stringify({ data: [{ name: "t", url: "missing.json" }] });
  const result = await run(["-o", "out.svg"], {}, { source, files: { "/out.svg": "original" } });
  expect(result.exitCode).toBe(1);
  expect(result.stdout).toHaveLength(0);
  expect(result.stderr).toContain("WARN Loading failed missing.json");
  expect(result.stderr).toContain("vega:");
  expect(decoder.decode(await readFuseFile(result.fs, "/out.svg"))).toBe("original");
});

test("invalid loaded JSON warns and publishes an empty dataset while inline JSON remains hard", async () => {
  for (const loaded of [true, false]) {
    const source = JSON.stringify({ data: [{ name: "t", ...(loaded ? { url: "rows.json" } : { values: "{bad" }) }] });
    const result = await run(["-o", "out.svg"], {}, { source, files: { "/rows.json": "{bad", "/out.svg": "original" } });
    expect(result.stdout).toHaveLength(0);
    const output = decoder.decode(await readFuseFile(result.fs, "/out.svg"));
    if (loaded) {
      expect(result.exitCode, result.stderr).toBe(0);
      expect(result.stderr).toContain("WARN Data ingestion failed rows.json");
      expect(output).toContain("<svg");
    } else {
      expect(result.exitCode).toBe(1);
      expect(output).toBe("original");
    }
  }
});
