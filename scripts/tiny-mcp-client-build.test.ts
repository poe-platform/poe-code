import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { createFsFromVolume, Volume } from "memfs";
import { beforeEach, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  fs: undefined as unknown as ReturnType<typeof createFsFromVolume>["promises"],
  compile: vi.fn(),
  bundle: vi.fn(),
}));
vi.mock("node:fs/promises", () => Object.fromEntries(
  ["cp", "mkdir", "mkdtemp", "rm", "lstat", "realpath"].map(name => [name, (...args: unknown[]) =>
    Reflect.apply(state.fs[name as keyof typeof state.fs] as (...args: unknown[]) => unknown, state.fs, args)])
));
vi.mock("node:child_process", () => ({ execFileSync: state.compile }));
vi.mock("esbuild", () => ({ build: state.bundle }));
vi.mock("rollup-plugin-dts", () => ({ dts: () => ({ name: "declarations" }) }));
vi.mock("rollup", () => ({ rollup: async ({ input }: { input: string }) => ({
  write: async ({ file }: { file: string }) => state.fs.copyFile(input, file),
  close: async () => {},
}) }));

const root = fileURLToPath(new URL("../packages/tiny-mcp-client/", import.meta.url));
beforeEach(() => {
  vi.resetModules();
  vi.clearAllMocks();
  state.fs = createFsFromVolume(Volume.fromJSON({ [path.join(root, "package.json")]: "{}" })).promises;
  state.compile.mockImplementation((command: string, args: string[], options: { cwd: string }) => {
    expect(command).toBe(process.execPath);
    expect(args[0]).toBe(path.join(path.dirname(createRequire(import.meta.url).resolve("@typescript/native/package.json")), "bin/tsc"));
    expect(args.slice(1)).toEqual(["--emitDeclarationOnly"]);
    expect(options.cwd).toBe(root.slice(0, -1));
  });
});

it("stops the build when native declaration checking fails", async () => {
  const compile = state.compile.getMockImplementation()!;
  state.compile.mockImplementation((...args) => {
    compile(...args);
    throw new Error("TypeScript rejected the source");
  });
  await expect(import("../packages/tiny-mcp-client/scripts/build.mjs"))
    .rejects.toThrow("TypeScript rejected the source");
  expect(state.compile).toHaveBeenCalledOnce();
  expect(state.bundle).not.toHaveBeenCalled();
  expect(await state.fs.readdir(path.join(root, "out"))).toEqual([]);
});
