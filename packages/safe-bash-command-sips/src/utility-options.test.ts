import { expect, it } from "vitest";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, type CommandContext } from "safe-bash-contracts/command";
import { createSipsCommand, runSipsCli, runSipsCliSync } from "./index.js";

const ppm = new TextEncoder().encode("P6\n2 1\n255\nabcdef");

// The macOS manual defines --man as generating a manual and --debug as
// enabling diagnostics. Neither option requests an image mutation.
it("generates a portable roff manual without input files", async () => {
  const files = new Map([["/in.ppm", ppm]]);
  const result = await runSipsCli(["--man"], files);
  expect(result.exitCode).toBe(0);
  expect(result.stderr).toBe("");
  expect(result.stdout).toContain('.TH SIPS 1');
  for (const section of ["NAME", "SYNOPSIS", "DESCRIPTION", "OPTIONS", "LIMITATIONS"]) {
    expect(result.stdout).toContain(`.SH ${section}\n`);
  }
  for (const option of ["--debug", "--resampleWidth", "--js", "--addIcon"]) {
    expect(result.stdout).toContain(option);
  }
  expect(files).toEqual(new Map([["/in.ppm", ppm]]));
});

it("prints debugging diagnostics without changing a queried image", async () => {
  const files = new Map([["/in.ppm", ppm]]);
  const args = ["-g", "pixelWidth", "/in.ppm"];
  const normal = await runSipsCli(args, files);
  const debug = await runSipsCli(["--debug", ...args], files);
  expect(debug).toEqual({ ...normal, stderr: "sips: debug: /in.ppm: ppm 2x1; inspect\n" });
  expect(debug.exitCode).toBe(0);
  expect(files.get("/in.ppm")).toBe(ppm);
  expect(files.size).toBe(1);
});

it("keeps debug-only inspection read-only and supported mutations working", async () => {
  const files = new Map([["/in.ppm", ppm]]);
  const result = await runSipsCli(["--debug", "/in.ppm"], files);
  expect(result).toEqual({ exitCode: 0, stdout: "", stderr: "sips: debug: /in.ppm: ppm 2x1; inspect\n" });
  expect(files.get("/in.ppm")).toBe(ppm);
  const rotated = await runSipsCli(["--debug", "-r", "90", "/in.ppm", "-o", "/out.png"], files);
  expect(rotated).toEqual({ exitCode: 0, stdout: "/in.ppm\n  /out.png\n", stderr: "sips: debug: /in.ppm: ppm 2x1; modify\n" });
  expect((await runSipsCli(["-g", "pixelWidth", "-g", "pixelHeight", "/out.png"], files)).stdout)
    .toBe("/out.png\n  pixelWidth: 1\n  pixelHeight: 2\n");
  expect(files.get("/in.ppm")).toBe(ppm);
});

// Finder resource forks and Apple's JavaScript/Canvas host are unavailable in
// the portable command. Reject before decoding or applying earlier mutations.
it.each([
  ["-i", "Finder icon"], ["--addIcon", "Finder icon"],
  ["-j", "JavaScript/Canvas"], ["--js", "JavaScript/Canvas"]
])("rejects unavailable %s explicitly without side effects", async (option, feature) => {
  const script = new TextEncoder().encode('throw new Error("must not execute");');
  const files = new Map([["/in.ppm", ppm], ["/out.png", ppm], ["/draw.js", script]]);
  const before = new Map([...files].map(([path, bytes]) => [path, bytes.slice()]));
  const args = ["-r", "90", option, ...(feature === "JavaScript/Canvas" ? ["/draw.js"] : []), "/in.ppm", "-o", "/out.png"];
  expect(await runSipsCli(args, files)).toEqual({
    exitCode: 1, stdout: "", stderr: `sips: unsupported ${feature} operation: ${option}\n`
  });
  expect(files).toEqual(before);
});

it("keeps manual and diagnostic behavior consistent in the synchronous SDK", () => {
  const files = new Map([["/in.ppm", ppm]]);
  expect(runSipsCliSync(["--man"], files).exitCode).toBe(0);
  expect(runSipsCliSync(["--debug", "-g", "pixelWidth", "/in.ppm"], files)).toEqual({
    exitCode: 0, stdout: "/in.ppm\n  pixelWidth: 2\n", stderr: "sips: debug: /in.ppm: ppm 2x1; inspect\n"
  });
  expect(files.get("/in.ppm")).toBe(ppm);
});

it("preserves filesystem contents through the command's unsupported-operation path", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/in.ppm", ppm);
  let reads = 0;
  const filesystem = new Proxy(fs, { get(target, key) {
    if (key === "read") return async (...parameters: Parameters<typeof fs.read>) => { reads++; return fs.read(...parameters); };
    const value = Reflect.get(target, key, target);
    return typeof value === "function" ? value.bind(target) : value;
  } });
  const arguments_ = createCommandArguments(["--addIcon", "/in.ppm"]);
  const stdout: string[] = [], stderr: string[] = [];
  const context = {
    command: "sips", args: arguments_.args, argumentValues: arguments_, cwd: "/", env: {}, fs: filesystem,
    signal: new AbortController().signal, stdin: (async function* () {})(),
    stdout: { async write(bytes: Uint8Array) { stdout.push(new TextDecoder().decode(bytes)); } },
    stderr: { async write(bytes: Uint8Array) { stderr.push(new TextDecoder().decode(bytes)); } }
  } as CommandContext;
  expect(await createSipsCommand().execute(context)).toEqual({ exitCode: 1 });
  expect(stdout.join("")).toBe("");
  expect(stderr.join("")).toBe("sips: unsupported Finder icon operation: --addIcon\n");
  expect(reads).toBe(0);
  expect(await readFuseFile(fs, "/in.ppm")).toEqual(ppm);
  expect((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name))).toEqual(["in.ppm"]);
});

it("allows filesystem-backed property queries with debugging enabled", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/in.ppm", ppm);
  expect(await runSipsCli(["--debug", "-g", "pixelWidth", "/in.ppm"], { filesystem: fs, cwd: "/" })).toEqual({
    exitCode: 0, stdout: "/in.ppm\n  pixelWidth: 2\n", stderr: "sips: debug: /in.ppm: ppm 2x1; inspect\n"
  });
  expect(await readFuseFile(fs, "/in.ppm")).toEqual(ppm);
});
