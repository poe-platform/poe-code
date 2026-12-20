import { afterEach, expect, it, vi } from "vitest";
import { createMemoryFuseFileSystem, mkdirFusePath, writeFuseFile } from "@poe-code/safe-fs/core";
import { MediaBudgetTracker } from "@poe-code/mp4-ast";
import { imageGlobPaths } from "./image-glob.js";

afterEach(() => vi.restoreAllMocks());

it.each([
  ["album?/shot[12].png", ["album1/shot1.png", "album1/shot2.png", "album2/shot1.png"]],
  ["./album1/shot?.png", ["./album1/shot*.png", "./album1/shot1.png", "./album1/shot2.png"]],
  ["/album1/shot[!2].png", ["/album1/shot*.png", "/album1/shot1.png"]],
  ["album1/shot[[:digit:]].png", ["album1/shot1.png", "album1/shot2.png"]],
  ["album1/shot\\*.png", ["album1/shot*.png"]],
  ["album1/.*.png", ["album1/.hidden.png"]],
  ["missing/*.png", []]
] as const)("selects nested glob %s", async (pattern, expected) => {
  const fs = createMemoryFuseFileSystem();
  for (const dir of ["album2", "album1"]) await mkdirFusePath(fs, `/${dir}`);
  for (const name of ["album2/shot1.png", "album1/shot2.png", "album1/shot1.png", "album1/shot*.png", "album1/.hidden.png"])
    await writeFuseFile(fs, `/${name}`, new Uint8Array());
  const actual: string[] = [];
  for await (const path of imageGlobPaths({ fs, cwd: "/", signal: new AbortController().signal }, pattern, new MediaBudgetTracker())) actual.push(path);
  expect(actual).toEqual(expected);
});

it("sorts filenames by UTF-8 bytes and retains a leading BOM", async () => {
  const fs = createMemoryFuseFileSystem(), actual: string[] = [];
  for (const name of ["\u{10000}", "\ufeff", "\ue000", "a"])
    await writeFuseFile(fs, `/${name}.png`, new Uint8Array());
  for await (const path of imageGlobPaths({ fs, cwd: "/", signal: new AbortController().signal }, "*.png", new MediaBudgetTracker())) actual.push(path);
  expect(actual).toEqual(["a.png", "\ue000.png", "\ufeff.png", "\u{10000}.png"]);
});

it.each(["cpu", "abort"])("checks %s after an empty directory scan", async stop => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController();
  let now = 0;
  vi.spyOn(Date, "now").mockImplementation(() => now);
  const budget = new MediaBudgetTracker({ maxCpuMs: 1 });
  const readdir = fs.readdir.bind(fs);
  vi.spyOn(fs, "readdir").mockImplementation(async (...args) => {
    const result = await readdir(...args);
    if (stop === "cpu") now = 2;
    else controller.abort(new Error("cancel glob"));
    return result;
  });
  await expect(imageGlobPaths({ fs, cwd: "/", signal: controller.signal }, "*.png", budget).next())
    .rejects.toThrow(stop === "cpu" ? "maxCpuMs" : "cancel glob");
});

it("bounds matching filenames and releases their storage on early return", async () => {
  const fs = createMemoryFuseFileSystem();
  for (const name of ["b", "a"]) await writeFuseFile(fs, `/${name}.png`, new Uint8Array());
  const context = { fs, cwd: "/", signal: new AbortController().signal };
  await expect(imageGlobPaths(context, "*.png", new MediaBudgetTracker({ maxSamplesPerTrack: 1 })).next()).rejects.toThrow("maxSamplesPerTrack");
  const limited = new MediaBudgetTracker({ maxMemoryBytes: 1 });
  await expect(imageGlobPaths(context, "*.png", limited).next()).rejects.toThrow("maxMemoryBytes");
  expect(limited.getStats().currentMemoryBytes).toBe(0);
  const budget = new MediaBudgetTracker();
  const paths = imageGlobPaths(context, "*.png", budget);
  expect((await paths.next()).value).toBe("a.png");
  expect(budget.getStats().currentMemoryBytes).toBeGreaterThan(0);
  await paths.return(undefined);
  expect(budget.getStats().currentMemoryBytes).toBe(0);
});
