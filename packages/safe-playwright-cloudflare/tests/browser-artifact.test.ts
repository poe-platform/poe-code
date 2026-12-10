import { vi, beforeEach, onTestFinished, expect, test } from "vitest";
import { createMemoryFuseFileSystem, type FuseFileSystem } from "@poe-code/safe-fs/core";
import { mkdirFusePath, writeFuseFile, statFusePath, renameFusePath, symlinkFusePath } from "@poe-code/safe-fs/runtime-core";
import { captureBrowserArtifact } from "../src/browser-artifact";
let fs: FuseFileSystem;
beforeEach(async () => {
  fs = createMemoryFuseFileSystem(); onTestFinished(() => fs.destroy());
  await mkdirFusePath(fs, "/tmp");
});

test("native browser artifact bytes are copied and their private file is removed", async () => {
	let path = "";
	const bytes = new Uint8Array([0, 255, 80, 75]);
	const result = await captureBrowserArtifact(
		async (file) => {
			path = file;
			await writeFuseFile(fs, file, bytes);
		},
		{ signal: new AbortController().signal, maxBytes: 4, extension: "zip" }, fs
	);
	expect(result).toEqual(bytes);
	await expect(statFusePath(fs, path)).rejects.toThrow();
});

test("oversized and failed artifact producers retire their temporary files", async () => {
	let path = "";
	await expect(
		captureBrowserArtifact(
			async (file) => {
				path = file;
				await writeFuseFile(fs, file, new Uint8Array(5));
			},
			{ signal: new AbortController().signal, maxBytes: 4, extension: "zip" }, fs
		),
	).rejects.toThrow("limit");
	await expect(statFusePath(fs, path)).rejects.toThrow();
	await expect(
		captureBrowserArtifact(
			async (file) => {
				path = file;
				await writeFuseFile(fs, file, new TextEncoder().encode("partial"));
				throw new Error("producer failed");
			},
			{ signal: new AbortController().signal, maxBytes: 20, extension: "zip" }, fs
		),
	).rejects.toThrow("producer failed");
	await expect(statFusePath(fs, path)).rejects.toThrow();
});

test("cancelled captures wait for the admitted producer before deleting its output", async () => {
	const admitted = Promise.withResolvers<string>();
	const release = Promise.withResolvers<void>();
	const controller = new AbortController();
	const capture = captureBrowserArtifact(
		async (file) => {
			admitted.resolve(file);
			await release.promise;
			await writeFuseFile(fs, file, new TextEncoder().encode("late"));
		},
		{ signal: controller.signal, maxBytes: 20, extension: "zip" }, fs
	);
	const path = await admitted.promise;
	controller.abort(new Error("cancelled"));
	const result = capture.then(
		() => "unexpected success",
		(error: Error) => error.message,
	);
	release.resolve();
	expect(await result).toBe("cancelled");
	await expect(statFusePath(fs, path)).rejects.toThrow();
});

 test("explicit Infinity permits artifact capture", async () => {
 const bytes = Uint8Array.of(1, 2, 3);
 expect(await captureBrowserArtifact(file => writeFuseFile(fs, file, bytes), {
 signal: new AbortController().signal, maxBytes: Infinity, extension: "bin"
 }, fs)).toEqual(bytes);
 });


test("artifact capture reads the retained file after its name is replaced", async () => {
  let path = "";
  const open = fs.open.bind(fs);
  vi.spyOn(fs, "open").mockImplementationOnce(async (...args) => {
    const handle = await open(...args);
    await renameFusePath(fs, path, `${path}.old`);
    await writeFuseFile(fs, path, Uint8Array.of(9));
    return handle;
  });
  const result = await captureBrowserArtifact(async file => {
    path = file; await writeFuseFile(fs, file, Uint8Array.of(1, 2));
  }, { signal: new AbortController().signal, maxBytes: 2, extension: "bin" }, fs);
  expect(result).toEqual(Uint8Array.of(1, 2));
  await expect(statFusePath(fs, path)).rejects.toMatchObject({ code: "ENOENT" });
  await expect(statFusePath(fs, `${path}.old`)).rejects.toMatchObject({ code: "ENOENT" });
});

test("artifact capture refuses symlink output without touching its target", async () => {
  await writeFuseFile(fs, "/secret", Uint8Array.of(7));
  await expect(captureBrowserArtifact(file => symlinkFusePath(fs, "/secret", file), {
    signal: new AbortController().signal, maxBytes: 2, extension: "bin"
  }, fs)).rejects.toThrow("regular file");
  expect((await statFusePath(fs, "/secret")).size).toBe(1n);
});

for (const primary of [true, false]) test(`artifact preserves producer failure over cleanup failure, primary=${primary}`, async () => {
  const failure = new Error("producer failed"), cleanup = new Error("remove failed");
  const rmdir = fs.rmdir!.bind(fs);
  vi.spyOn(fs, "rmdir").mockImplementation(async (...args) => { await rmdir(...args); throw cleanup; });
  await expect(captureBrowserArtifact(async path => {
    if (primary) throw failure;
    await writeFuseFile(fs, path, Uint8Array.of(1));
  }, { signal: new AbortController().signal, maxBytes: 1, extension: "bin" }, fs)).rejects.toBe(primary ? failure : cleanup);
});
