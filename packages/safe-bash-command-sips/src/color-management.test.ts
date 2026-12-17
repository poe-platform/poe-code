import { expect, it } from "vitest";
import sharp from "@poe-code/image-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, type CommandContext } from "safe-bash-contracts/command";
import { createSipsCommand, runSipsCli, runSipsCliSync } from "./index.js";

// The portable sips contract rejects ICC operations it cannot perform. A
// successful return must never stand in for profile validation or conversion.
it.each([
  ["-m", "/missing.icc"], ["--matchTo", "/missing.icc"],
  ["-M", "/missing.icc", "perceptual"], ["--matchToWithIntent", "/missing.icc", "perceptual"],
  ["-e", "/missing.icc"], ["--embedProfile", "/missing.icc"],
  ["-E", "/missing.icc"], ["--embedProfileIfNone", "/missing.icc"],
  ["-x", "/out.icc"], ["--extractProfile", "/out.icc"],
  ["-X", "desc", "/out.icc"], ["--extractTag", "desc", "/out.icc"],
  ["--deleteTag", "desc"], ["--copyTag", "desc", "cprt"], ["--loadTag", "desc", "/missing.icc"],
  ["--verify"], ["--repair"], ["--deleteColorManagementProperties"], ["--optimizeColorForSharing"],
  ["-s", "profile", "sRGB"], ["--setProperty", "profile", "sRGB"],
  ["-d", "profile"], ["--deleteProperty", "profile"]
])("rejects unsupported color management: %s", async (...options) => {
  const png = await sharp({ create: { width: 3, height: 2, channels: 3, background: "red" } }).png().toBuffer();
  const files = new Map([["/in.png", png], ["/out.png", png], ["/out.icc", new Uint8Array([1, 2, 3])]]);
  const before = new Map([...files].map(([path, bytes]) => [path, bytes.slice()]));
  // Even when a supported mutation comes first, rejection must precede writes.
  const args = ["-r", "90", ...options, "/in.png", "-o", "/out.png"];
  const result = await runSipsCli(args, files);
  expect(result).toEqual({ exitCode: 1, stdout: "", stderr: `sips: unsupported color-management operation: ${options[0]}${options[1] === "profile" ? " profile" : ""}\n` });
  expect(files).toEqual(before);
});

it.each([["--verify", "/profile.icc"], ["-e", "/profile.icc", "/in.png", "-o", "/out.png"]])("rejects %s through the command without decoding or publishing files", async (...args) => {
  const fs = createMemoryFuseFileSystem();
  const profile = new Uint8Array(132);
  profile.set(new TextEncoder().encode("acsp"), 36);
  await writeFuseFile(fs, "/profile.icc", profile);
  const png = await sharp({ create: { width: 3, height: 2, channels: 3, background: "red" } }).png().toBuffer();
  await writeFuseFile(fs, "/in.png", png);
  await writeFuseFile(fs, "/out.png", png);
  let reads = 0;
  const filesystem = new Proxy(fs, { get(target, key) {
    if (key === "read") return async (...parameters: Parameters<typeof fs.read>) => { reads++; return fs.read(...parameters); };
    const value = Reflect.get(target, key, target);
    return typeof value === "function" ? value.bind(target) : value;
  } });
  const arguments_ = createCommandArguments(args);
  const stdout: string[] = [], stderr: string[] = [];
  const context = {
    command: "sips", args: arguments_.args, argumentValues: arguments_, cwd: "/", env: {}, fs: filesystem,
    signal: new AbortController().signal, stdin: (async function* () {})(),
    stdout: { async write(bytes: Uint8Array) { stdout.push(new TextDecoder().decode(bytes)); } },
    stderr: { async write(bytes: Uint8Array) { stderr.push(new TextDecoder().decode(bytes)); } }
  } as CommandContext;
  expect(await createSipsCommand().execute(context)).toEqual({ exitCode: 1 });
  expect(stdout.join("")).toBe("");
  expect(stderr.join("")).toBe(`sips: unsupported color-management operation: ${args[0]}\n`);
  expect(reads).toBe(0);
  expect(await readFuseFile(fs, "/in.png")).toEqual(png);
  expect(await readFuseFile(fs, "/out.png")).toEqual(png);
  expect(await readFuseFile(fs, "/profile.icc")).toEqual(profile);
  expect((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort()).toEqual(["in.png", "out.png", "profile.icc"]);
});

it("keeps supported rotations working through retained input", async () => {
  const fs = createMemoryFuseFileSystem();
  const png = await sharp({ create: { width: 3, height: 2, channels: 3, background: "red" } }).png().toBuffer();
  await writeFuseFile(fs, "/in.png", png);
  expect(await runSipsCli(["-r", "90", "/in.png", "-o", "/out.png"], { filesystem: fs, cwd: "/" }))
    .toEqual({ exitCode: 0, stdout: "/in.png\n  /out.png\n", stderr: "" });
  expect(await sharp(await readFuseFile(fs, "/out.png")).metadata()).toMatchObject({ width: 2, height: 3 });
  expect(await readFuseFile(fs, "/in.png")).toEqual(png);
});

it("rejects color conversion through the synchronous SDK", () => {
  const files = new Map([["/in.png", new Uint8Array([1, 2, 3])]]);
  const before = new Map(files);
  expect(runSipsCliSync(["-m", "/missing.icc", "/in.png"], files)).toEqual({
    exitCode: 1, stdout: "", stderr: "sips: unsupported color-management operation: -m\n"
  });
  expect(files).toEqual(before);
});
