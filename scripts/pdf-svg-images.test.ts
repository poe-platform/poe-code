import { findPackageJSON } from "node:module";
import { dirname, join } from "node:path";
import { expect, it, vi } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { PdfDocument, PdfMemoryBudget, decodePng } from "../packages/pdf-ast/src/index.js";
import { trackAnonymousFiles } from "../packages/pdf-ast/testing/fuse.js";

// Exercise the current producer through both factories before advancing the published consumer pin.
const commandSource = new URL("../packages/safe-bash-command-pdftoppm/src/index.ts", import.meta.url);
const dependency = findPackageJSON("@poe-code/pdf-ast", commandSource)!;
vi.doMock(join(dirname(dependency), "dist/index.js"), () => import("../packages/pdf-ast/src/index.js"));
const { createPdftocairoCommand, createPdftoppmCommands, runPdftoppmCli, runPdftoppmCliSync, runPdftocairoCli, runPdftocairoCliSync } = await import("../packages/safe-bash-command-pdftoppm/src/index.js");
const { createCommandArguments }: typeof import("safe-bash-contracts/command") = await import(
  join(dirname(findPackageJSON("safe-bash-contracts", commandSource)!), "dist/command.js"));

function imagePdf(width: number, height: number, vector = false) {
  const document = PdfDocument.create(), page = document.addPage([width, height]);
  const rgb = Uint8Array.from({ length: width * height * 3 }, (_, i) => (i * 31 + Math.floor(i / (width * 3)) * 17) % 256);
  if (vector) page.drawRect({ x: 0, y: 0, width, height, fill: { r: 1, g: 0, b: 0 } });
  else page.drawImage(document.embedRgbImage(width, height, rgb), { x: 0, y: 0, width, height });
  return { input: document.save(), rgb, width, height, vector };
}

function checkSvg(bytes: Uint8Array, fixture: ReturnType<typeof imagePdf>, cairo: boolean) {
  const svg = new TextDecoder().decode(bytes), { width, height, rgb, vector } = fixture;
  expect(svg).toContain(`width="${width}${cairo ? "pt" : ""}" height="${height}${cairo ? "pt" : ""}" viewBox="0 0 ${width} ${height}"`);
  expect(svg.endsWith("</svg>\n")).toBe(true);
  expect(svg.split("<image ").length - 1).toBe(vector ? 0 : 1);
  if (vector) { expect(svg).toContain("<path "); return; }
  expect(svg).toContain(`transform="matrix(${width} 0 0 ${height} 0 0)"`);
  const payload = svg.split('href="data:image/png;base64,')[1]!.split('"')[0]!;
  const decoded = decodePng(Buffer.from(payload, "base64"));
  expect([decoded.width, decoded.height]).toEqual([width, height]);
  const rgba = Uint8Array.from({ length: width * height * 4 }, (_, i) => i % 4 === 3 ? 255 : rgb[Math.floor(i / 4) * 3 + i % 4]!);
  expect(Buffer.compare(decoded.data, rgba)).toBe(0);
}

function argumentsFor(cairo: boolean, stdin: boolean) {
  return ["-svg", ...(cairo ? [] : ["-singlefile"]), "-r", "72", stdin ? "-" : "input.pdf", cairo ? "out.svg" : "out"];
}

async function retained(fixture: ReturnType<typeof imagePdf>, cairo: boolean, stdin: boolean, failure?: "cancel" | "publication") {
  const fs = createMemoryFuseFileSystem(), anonymous = trackAnonymousFiles(fs), memoryBudget = new PdfMemoryBudget(32 * 1024 * 1024);
  const reservation = vi.spyOn(memoryBudget, "reserve"), controller = new AbortController();
  const sentinel = new TextEncoder().encode("KEEP"), stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
  await writeFuseFile(fs, "/input.pdf", fixture.input); await writeFuseFile(fs, "/out.svg", sentinel);
  const reason = Object.assign(new Error("SVG output interrupted"), { code: "EIO" });
  let interrupted = false;
  if (failure) {
    const publish = fs.publish!.bind(fs);
    fs.publish = async (...args) => {
      const source = args[2];
      args[2] = (async function* () {
        for await (const bytes of source) {
          yield bytes;
          if (new TextDecoder().decode(bytes).includes("iVBORw0KGgo")) {
            expect(memoryBudget.liveBytes).toBeGreaterThan(0);
            interrupted = true;
            if (failure === "cancel") controller.abort(reason);
            throw reason;
          }
        }
      })();
      return publish(...args);
    };
  }
  try {
    const command = createPdftoppmCommands().find(command => command.name === (cairo ? "pdftocairo" : "pdftoppm"))!;
    const carrier = createCommandArguments(argumentsFor(cairo, stdin));
    const work = command.execute({ command: command.name, args: carrier.args, argumentValues: carrier, fs, cwd: "/", env: { TMPDIR: "/scratch" }, memoryBudget,
      signal: controller.signal,
      stdin: (async function* () { if (stdin) for (let at = 0; at < fixture.input.length; at += 17) yield fixture.input.subarray(at, at + 17); })(),
      stdout: { async write(bytes) { stdout.push(bytes.slice()); } }, stderr: { async write(bytes) { stderr.push(bytes.slice()); } } });
    if (failure === "cancel") await expect(work).rejects.toBe(reason);
    else expect((await work).exitCode, Buffer.concat(stderr).toString()).toBe(failure ? (cairo ? 2 : 1) : 0);
    const output = await readFuseFile(fs, "/out.svg");
    if (failure) { expect(interrupted).toBe(true); expect(output).toEqual(sentinel); }
    else { checkSvg(output, fixture, cairo); expect(stderr).toEqual([]); }
    expect(stdout).toEqual([]);
    expect(await readFuseFile(fs, "/input.pdf")).toEqual(fixture.input);
    expect(reservation).toHaveBeenCalled();
    expect(memoryBudget.liveBytes).toBe(0);
    expect(anonymous.size).toBe(0);
    expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
  } finally { reservation.mockRestore(); await fs.destroy(); }
}

for (const cairo of [false, true]) {
  it.each([[64, 64], [65, 64], [256, 256]])(`exports stored %i x %i SVG pixels through file and stdin (Cairo=${cairo})`, async (width, height) => {
    const fixture = imagePdf(width, height);
    for (const stdin of [false, true]) await retained(fixture, cairo, stdin);
  });

  it.each([[1, 1, false], [2, 2, false], [65, 64, true]] as const)(`preserves %i x %i SVG controls, vector=%s (Cairo=${cairo})`, async (width, height, vector) => {
    await retained(imagePdf(width, height, vector), cairo, false);
  });

  it.each([[65, 64], [256, 256]])(`preserves buffered %i x %i SVG pixels (Cairo=${cairo})`, async (width, height) => {
    const fixture = imagePdf(width, height);
    for (const run of cairo ? [runPdftocairoCli, runPdftocairoCliSync] : [runPdftoppmCli, runPdftoppmCliSync]) {
      const files = new Map([["input.pdf", fixture.input]]);
      const result = await run(argumentsFor(cairo, false), files);
      expect(result.exitCode, result.stderr).toBe(0);
      checkSvg(files.get("out.svg")!, fixture, cairo);
    }
  });

  it.each(["cancel", "publication"] as const)(`keeps SVG output atomic and releases memory after %s (Cairo=${cairo})`, async failure => {
    await retained(imagePdf(256, 256), cairo, true, failure);
  });
}

it.each([0, 90, 270] as const)("Cairo preserves painted coordinates with explicit unequal targets at rotation %i", async rotation => {
  const doc = PdfDocument.create(), page = doc.addPage([120, 80]);
  page.setRotation(rotation);
  page.drawRect({ x: 10, y: 10, width: 20, height: 10, fill: { r: 1, g: 0, b: 0 } });
  const input = doc.save(), width = rotation === 0 ? 80 : 240, height = rotation === 0 ? 240 : 80;
  const args = ["-png", "-singlefile", "-scale-to-x", String(width), "-scale-to-y", String(height), "in.pdf", "out"];
  const check = (bytes: Uint8Array) => {
    const image = decodePng(bytes), bounds = [Infinity, Infinity, 0, 0];
    expect([image.width, image.height]).toEqual([width, height]);
    for (let i = 0; i < image.data.length; i += 4) if (image.data[i]! > 200 && image.data[i + 1]! < 30 && image.data[i + 2]! < 30) {
      const x = i / 4 % width, y = Math.floor(i / 4 / width);
      bounds[0] = Math.min(bounds[0]!, x); bounds[1] = Math.min(bounds[1]!, y);
      bounds[2] = Math.max(bounds[2]!, x + 1); bounds[3] = Math.max(bounds[3]!, y + 1);
    }
    expect(bounds).toEqual(rotation === 90 ? [30, 7, 60, 20] : rotation === 270 ? [180, 60, 210, 73] : [7, 180, 20, 210]);
  };
  const files = new Map([["in.pdf", input]]);
  expect((await runPdftocairoCli(args, files)).exitCode).toBe(0); check(files.get("out.png")!);
  expect(runPdftocairoCliSync(args, files).exitCode).toBe(0); check(files.get("out.png")!);
  const fs = createMemoryFuseFileSystem(); await writeFuseFile(fs, "/in.pdf", input);
  const carrier = createCommandArguments(args);
  const result = await createPdftocairoCommand().execute({
    command: "pdftocairo", args: carrier.args, argumentValues: carrier, cwd: "/", env: { TMPDIR: "/scratch" }, fs,
    signal: new AbortController().signal, stdin: (async function* () {})(),
    stdout: { async write() {} }, stderr: { async write() {} }
  });
  expect(result.exitCode).toBe(0); check(await readFuseFile(fs, "/out.png"));
  expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
});
