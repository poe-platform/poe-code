import { Volume } from "memfs";
import { createMemfsFuseFileSystem } from "../src/memfs-fuse.js";
import { vi, beforeEach, onTestFinished, describe, expect, test } from "vitest";
import { type FuseFileSystem } from "@poe-code/safe-fs/core";
import { mkdirFusePath, removeFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { captureBrowserTrace } from "../src/browser-trace";
let fs: FuseFileSystem;
let volume: Volume;
beforeEach(async () => { volume = new Volume(); fs = createMemfsFuseFileSystem(volume); onTestFinished(() => fs.destroy()); await mkdirFusePath(fs, "/tmp"); });
async function fixture() {
	const directory = `/tmp/playwright-artifacts-${crypto.randomUUID()}`;
  await mkdirFusePath(fs, directory);
	await mkdirFusePath(fs, `${directory}/resources`);
	await writeFuseFile(fs, `${directory}/trace-test.trace`, new TextEncoder().encode("action\n"));
	await writeFuseFile(fs, `${directory}/trace-test.network`, new TextEncoder().encode("network\n"));
	await writeFuseFile(fs, `${directory}/resources/abc`, Uint8Array.of(0, 255));
	const state = {
		tracesDir: directory,
		traceFile: `${directory}/trace-test.trace`,
		networkFile: `${directory}/trace-test.network`,
		resourcesDir: `${directory}/resources`,
		traceSha1s: new Set(["abc"]),
		networkSha1s: new Set<string>(),
	};
	const native: {
		_state: typeof state | undefined;
		_fs: { syncAndGetError(): Promise<undefined> };
	} = {
		_state: state,
		_fs: {
			async syncAndGetError() {
				return undefined;
			},
		},
	};
	const tracing = { _connection: { toImpl: () => native } };
	const context = { tracing } as unknown as Parameters<
		// type-erasure-boundary -- This filesystem fixture supplies only the native tracing bridge consumed by the transport.
		typeof captureBrowserTrace
	>[0];
	return {
		directory,
		native,
		context,
		cleanup: () => removeFusePath(fs, directory, { recursive: true, force: true }),
	};
}

describe("native browser trace transport", () => {
	test("flushes live native files and retains their paths for final capture after stop", async () => {
		const f = await fixture();
		try {
			const options = { signal: new AbortController().signal, maxBytes: 1024 };
			await writeFuseFile(fs, `${f.directory}/resources/page@native-123.45.jpeg`, Uint8Array.of(255, 216));
			f.native._state!.traceSha1s.add("page@native-123.45.jpeg");
			const first = await captureBrowserTrace(f.context, options, fs);
			expect(first.files.map((file) => file.path).sort()).toEqual([
				"resources/abc",
				"resources/page@native-123.45.jpeg",
				"trace-test.network",
				"trace-test.trace",
			]);
			expect([
				...first.files.find((file) => file.path === "resources/abc")!.bytes,
			]).toEqual([0, 255]);
			await writeFuseFile(fs, `${f.directory}/resources/other-session`, new TextEncoder().encode("private"));
			expect(
				(await captureBrowserTrace(f.context, options, fs)).files.some((file) =>
					file.path.includes("other-session"),
				),
			).toBe(false);
			f.native._state = undefined;
			volume.appendFileSync(`${f.directory}/trace-test.trace`, "final\n");
			const final = await captureBrowserTrace(f.context, options, fs);
			expect(
				new TextDecoder().decode(
					final.files.find((file) => file.path.endsWith(".trace"))!.bytes,
				),
			).toBe("action\nfinal\n");
		} finally {
			await f.cleanup();
		}
	});

	test.each([2048, Infinity])("captures more than 1024 owned resources with byte budget %s", async (maxBytes) => {
		const f = await fixture();
		try {
			for (let index = 0; index < 1025; index++) {
				const name = `resource-${index}`;
				await writeFuseFile(fs, `${f.directory}/resources/${name}`, new TextEncoder().encode("x"));
				f.native._state!.traceSha1s.add(name);
			}
			const result = await captureBrowserTrace(f.context, {
				signal: new AbortController().signal, maxBytes,
			}, fs);
			expect(result.files).toHaveLength(1028);
			await expect(captureBrowserTrace(f.context, {
				signal: new AbortController().signal, maxBytes: 1024,
			}, fs)).rejects.toThrow("byte limit");
		} finally { await f.cleanup(); }
	});

	test("accepts owned resource names beyond the former path ceiling", async () => {
		const f = await fixture();
		try {
			const name = "a".repeat(257);
			await writeFuseFile(fs, `${f.directory}/resources/${name}`, new TextEncoder().encode("x"));
			f.native._state!.traceSha1s.add(name);
			const result = await captureBrowserTrace(f.context, {
				signal: new AbortController().signal, maxBytes: 1024,
			}, fs);
			expect(result.files.map(file => file.path)).toContain(`resources/${name}`);
		} finally { await f.cleanup(); }
	});

	test("rejects aggregate overflow, symlink resources and cancellation", async () => {
		const f = await fixture();
		try {
			const options = { signal: new AbortController().signal, maxBytes: 2 };
			await expect(captureBrowserTrace(f.context, options, fs)).rejects.toThrow(
				"byte limit",
			);
			volume.symlinkSync(`${f.directory}/trace-test.trace`, `${f.directory}/resources/escaped`);
			f.native._state!.traceSha1s.add("escaped");
			await expect(
				captureBrowserTrace(f.context, { ...options, maxBytes: 1024 }, fs),
			).rejects.toThrow("regular file");
			await expect(
				captureBrowserTrace(f.context, {
					...options,
					signal: AbortSignal.abort(new Error("cancelled")),
				}, fs),
			).rejects.toThrow("cancelled");
			f.native._state!.tracesDir = "/etc";
			await expect(captureBrowserTrace(f.context, options, fs)).rejects.toThrow(
				"Invalid native browser trace directory",
			);
		} finally {
			await f.cleanup();
		}
	});
});

test("live trace retains the admitted inode when its pathname is replaced", async () => {
  const f = await fixture(), open = fs.open.bind(fs);
  vi.spyOn(fs, "open").mockImplementationOnce(async (...args) => {
    const fh = await open(...args);
    volume.renameSync(f.native._state!.traceFile, f.native._state!.traceFile + ".old");
    await writeFuseFile(fs, f.native._state!.traceFile, new TextEncoder().encode("secret"));
    return fh;
  });
  const result = await captureBrowserTrace(f.context, { signal: new AbortController().signal, maxBytes: 1024 }, fs);
  expect(new TextDecoder().decode(result.files.find(file => file.path.endsWith(".trace"))!.bytes)).toBe("action\n");
});

test("trace read failure wins over handle cleanup failure", async () => {
  const f = await fixture();
  const failure = new Error("read failed"), cleanup = new Error("release failed");
  const release = fs.release.bind(fs);
  vi.spyOn(fs, "read").mockRejectedValue(failure);
  vi.spyOn(fs, "release").mockImplementation(async (...args) => { await release(...args); throw cleanup; });
  await expect(captureBrowserTrace(f.context, { signal: new AbortController().signal, maxBytes: 1024 }, fs)).rejects.toBe(failure);
});
