import { finishCleanup } from "../contracts/cleanup.js";
import { FsError } from "../contracts/errors.js";
import type { FuseFileSystem } from "../contracts/fuse.js";
import { openFuseFile, readFuseFile, writeFuseFile } from "../fs/fuse-runtime.js";
import { createObjectPublicationFuseFileSystem } from "../fs/object-publication/fuse.js";
import type { ObjectPublicationOptions, ObjectPublicationStore } from "../fs/object-publication/fuse.js";
export { ObjectIoMetrics, delayObjectIoBackend, createObjectIoReadbackStream, measureObjectIoStore } from "./object-io-metrics.js";

export interface ObjectFilePublicationConformanceFixture {
  readonly store: ObjectPublicationStore;
  readonly options?: ObjectPublicationOptions;
  dispose(): void | Promise<void>;
}
export interface ObjectFilePublicationConformanceOptions {
  readonly createFixture: () => ObjectFilePublicationConformanceFixture | Promise<ObjectFilePublicationConformanceFixture>;
  readonly requireStaging?: boolean;
  readonly options?: ObjectPublicationOptions;
}
export interface ObjectFilePublicationConformanceCase {
  readonly name: string;
  run(): Promise<void>;
}
interface Context {
  fs: FuseFileSystem;
  store: ObjectPublicationStore;
  track(cleanup: () => Promise<void>): void;
}
function check(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}
function bytes(actual: Uint8Array, expected: Uint8Array): void {
  check(actual instanceof Uint8Array && actual.length === expected.length
    && actual.every((value, index) => value === expected[index]), "object publication returned incorrect bytes");
}
function conflict(reason: unknown): void {
  check(typeof reason === "object" && reason !== null && "code" in reason
    && (reason.code === "EAGAIN" || reason.code === "EEXIST"), "conditional publication must report a version/create conflict");
}
export function createObjectFilePublicationConformanceCases(options: ObjectFilePublicationConformanceOptions): ObjectFilePublicationConformanceCase[] {
  const cases: Array<{ name: string; run(context: Context): Promise<void> }> = [
    {
      name: "object publication: immutable reads survive replacement",
      async run({ fs, track }) {
        await writeFuseFile(fs, "/pinned", Uint8Array.of(1, 2, 3, 4));
        const reader = await openFuseFile(fs, "/pinned", { flag: "r" }); track(reader.release);
        const before = await fs.getattr(reader.ino, reader.fh);
        await writeFuseFile(fs, "/pinned", Uint8Array.of(5, 6, 7));
        check((await fs.getattr(reader.ino)).revision !== before.revision, "publication must advance the generation");
        bytes(await fs.read(reader.ino, reader.fh, 1n, 2), Uint8Array.of(2, 3));
        const mutable = await fs.read(reader.ino, reader.fh, 0n, 4); mutable.fill(0);
        bytes(await fs.read(reader.ino, reader.fh, 0n, 4), Uint8Array.of(1, 2, 3, 4));
        bytes(await readFuseFile(fs, "/pinned"), Uint8Array.of(5, 6, 7));
      },
    },
    {
      name: "object publication: exclusive create has exactly one winner",
      async run({ fs }) {
        const results = await Promise.allSettled([
          writeFuseFile(fs, "/exclusive", Uint8Array.of(1), { flag: "wx" }),
          writeFuseFile(fs, "/exclusive", Uint8Array.of(2), { flag: "wx" }),
        ]);
        const failures = results.filter(result => result.status === "rejected");
        check(results.filter(result => result.status === "fulfilled").length === 1 && failures.length === 1,
          "atomic creation must admit exactly one concurrent writer");
        conflict(failures[0]!.reason);
        bytes(await readFuseFile(fs, "/exclusive"), Uint8Array.of(results[0]!.status === "fulfilled" ? 1 : 2));
      },
    },
    {
      name: "object publication: stale updates cannot replace an acknowledged generation",
      async run({ fs, track }) {
        await writeFuseFile(fs, "/conditional", Uint8Array.of(0));
        const first = await openFuseFile(fs, "/conditional", { flag: "r", access: "readwrite" });
        const second = await openFuseFile(fs, "/conditional", { flag: "r", access: "readwrite" });
        for (const file of [first, second]) track(async () => {
          try { await fs.release(file.ino, file.fh, { discard: true }); } finally { await fs.forget(file.ino, 1); }
        });
        await fs.write!(first.ino, first.fh, 0n, Uint8Array.of(1));
        await fs.write!(second.ino, second.fh, 0n, Uint8Array.of(2));
        const results = await Promise.allSettled([fs.flush!(first.ino, first.fh), fs.flush!(second.ino, second.fh)]);
        const failures = results.filter(result => result.status === "rejected");
        check(results.filter(result => result.status === "fulfilled").length === 1 && failures.length === 1,
          "conditional publication admitted conflicting revisions");
        conflict(failures[0]!.reason);
        bytes(await readFuseFile(fs, "/conditional"), Uint8Array.of(results[0]!.status === "fulfilled" ? 1 : 2));
      },
    },
    {
      name: "object publication: cancelled creation does not publish",
      async run({ fs }) {
        const controller = new AbortController(), reason = new Error("conformance cancellation");
        controller.abort(reason); let rejected = false;
        try { await writeFuseFile(fs, "/cancelled", Uint8Array.of(1), { signal: controller.signal }); }
        catch (error) { check(error === reason, "publication must preserve cancellation identity"); rejected = true; }
        check(rejected, "cancelled publication succeeded");
        try {
          const entry = await fs.lookup(fs.root, new TextEncoder().encode("cancelled")); await fs.forget(entry.ino, 1);
          throw new Error("cancelled creation left a published entry");
        } catch (error) { check(error instanceof FsError && error.code === "ENOENT", "cancelled creation left a published entry"); }
      },
    },
    {
      name: "object publication: native handle updates flush conditionally",
      async run({ fs, store, track }) {
        await writeFuseFile(fs, "/descriptor", Uint8Array.of(1, 2, 3, 4));
        const file = await openFuseFile(fs, "/descriptor", { flag: "r", access: "readwrite" }); track(file.release);
        check((await fs.fileInfo!(file.ino, file.fh)).publication === "conditional", "publication profile was lost");
        await fs.write!(file.ino, file.fh, 1n, Uint8Array.of(7));
        bytes(await readFuseFile(store, "/descriptor"), Uint8Array.of(1, 2, 3, 4));
        await fs.flush!(file.ino, file.fh);
        bytes(await readFuseFile(store, "/descriptor"), Uint8Array.of(1, 7, 3, 4));
        await fs.setattr!(file.ino, { size: 2n }, file.fh); await fs.setattr!(file.ino, { size: 4n }, file.fh);
        await fs.flush!(file.ino, file.fh);
        bytes(await readFuseFile(store, "/descriptor"), Uint8Array.of(1, 7, 0, 0));
      },
    },
  ];
  if (options.requireStaging) cases.push(
    {
      name: "object staging: private pages have owned reads and truncation semantics",
      async run({ store, track }) {
        const file = await store.create!(store.root, new TextEncoder().encode("staged"), { flag: "wx", access: "readwrite" });
        track(async () => { await store.release(file.ino, file.fh, { discard: true }); await store.forget(file.ino, 1); });
        const staging = await store.createStaging!(file.ino, file.fh, { chunkBytes: 4, maxFileBytes: 16 }); track(() => staging.close());
        const sibling = await store.createStaging!(file.ino, file.fh, { chunkBytes: 4, maxFileBytes: 16 }); track(() => sibling.close());
        check(await staging.readPage(0n) === undefined, "new staging contains an unowned page");
        const input = Uint8Array.of(1, 2, 3, 4); await staging.writePage(0n, input); input.fill(0);
        const retained = await staging.readPage(0n); check(retained !== undefined, "staging lost acknowledged page");
        bytes(retained, Uint8Array.of(1, 2, 3, 4)); retained.fill(0);
        bytes((await staging.readPage(0n))!, Uint8Array.of(1, 2, 3, 4));
        check(await sibling.readPage(0n) === undefined, "staging leaked across handles");
        await staging.writePage(2n, Uint8Array.of(5, 6, 7, 8)); await staging.truncate(2n);
        bytes((await staging.readPage(0n))!, Uint8Array.of(1, 2, 0, 0));
        check(await staging.readPage(2n) === undefined, "truncate retained removed page");
        check((await store.getattr(file.ino)).size === 0n, "private staging published bytes");
      },
    },
    {
      name: "object staging: cancelled writes preserve acknowledged pages",
      async run({ store, track }) {
        const file = await store.create!(store.root, new TextEncoder().encode("stage-cancelled"), { flag: "wx", access: "readwrite" });
        track(async () => { await store.release(file.ino, file.fh, { discard: true }); await store.forget(file.ino, 1); });
        const staging = await store.createStaging!(file.ino, file.fh, { chunkBytes: 4, maxFileBytes: 16 }); track(() => staging.close());
        await staging.writePage(0n, Uint8Array.of(1, 2, 3, 4));
        const controller = new AbortController(), reason = new Error("staging cancellation"); controller.abort(reason);
        let rejected = false;
        try { await staging.writePage(0n, new Uint8Array(4), { signal: controller.signal }); }
        catch (error) { check(error === reason, "staging must preserve cancellation identity"); rejected = true; }
        check(rejected, "cancelled staging write succeeded");
        bytes((await staging.readPage(0n))!, Uint8Array.of(1, 2, 3, 4));
      },
    },
    {
      name: "object staging: writes larger than memory stay private until conditional sync",
      async run({ fs, store, track }) {
        await writeFuseFile(fs, "/stage-descriptor", Uint8Array.of(1, 2, 3, 4));
        const file = await openFuseFile(fs, "/stage-descriptor", { flag: "r", access: "readwrite" }); track(file.release);
        const content = Uint8Array.of(5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16);
        await fs.write!(file.ino, file.fh, 0n, content);
        bytes(await readFuseFile(store, "/stage-descriptor"), Uint8Array.of(1, 2, 3, 4));
        bytes(await fs.read(file.ino, file.fh, 0n, content.length), content);
        await fs.flush!(file.ino, file.fh); bytes(await readFuseFile(store, "/stage-descriptor"), content);
      },
    },
  );
  return cases.map(entry => ({ name: entry.name, async run() {
    const fixture = await options.createFixture(), resources: Array<() => Promise<void>> = [];
    let fs: FuseFileSystem | undefined, failed = false;
    try {
      if (options.requireStaging) check(typeof fixture.store.createStaging === "function", "conformance requires private object staging");
      check(typeof fixture.store.publishVersion === "function", "conformance requires authoritative conditional publication");
      fs = createObjectPublicationFuseFileSystem(fixture.store, {
        chunkBytes: 4, maxStagedBytes: options.requireStaging ? 4 : 16, maxStagedPages: options.requireStaging ? 1 : 4,
        maxFileBytes: 16, ...options.options, ...fixture.options,
      });
      await entry.run({ fs, store: fixture.store, track(cleanup) { resources.push(cleanup); } });
    } catch (error) { failed = true; throw error; }
    finally {
      await finishCleanup(async () => {
        let failure: { reason: unknown } | undefined;
        for (const cleanup of resources.reverse()) try { await cleanup(); } catch (reason) { failure ??= { reason }; }
        try { await (fs ? fs.destroy() : fixture.store.destroy()); } catch (reason) { failure ??= { reason }; }
        await finishCleanup(() => fixture.dispose(), failure !== undefined);
        if (failure) throw failure.reason;
      }, failed);
    }
  } }));
}
