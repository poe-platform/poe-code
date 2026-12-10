import { expect, test } from "vitest";
import { openFuseFile, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { objectPublicationFixture as fixture } from "./helpers/object-publication.js";
import { createPrivateSqliteStorage } from "safe-bash-sqlite-engine/storage";
import { openFileOutput } from "safe-bash-contracts/filesystem-output";

const bytes = (text: string) => new TextEncoder().encode(text);

const text = (value: Uint8Array) => new TextDecoder().decode(value);


test("native object output cannot finish successfully after unfinished cleanup discarded it", async () => {
  const { fs, namespace } = await fixture(true);
  const cleanups: Array<() => void | Promise<void>> = [];
  const output = await openFileOutput({ fs, signal: new AbortController().signal,
    registerCleanup(cleanup) { cleanups.push(cleanup); } }, "/file", { flag: "a" });
  await output.sink.write(bytes("suffix"));
  for (const cleanup of cleanups) await cleanup();
  await expect(output.finish()).rejects.toMatchObject({ code: "EBADF" });
  expect(text(await readFuseFile(namespace, "/file"))).toBe("original");
});


test("native object aborted command output discards its private suffix", async () => {
  const { fs, namespace } = await fixture(true), reason = new Error("command failed");
  const output = await openFileOutput({ fs, signal: new AbortController().signal }, "/file", { flag: "a" });
  await output.sink.write(bytes("suffix")); await output.abort(reason);
  expect(text(await readFuseFile(namespace, "/file"))).toBe("original");
});


test("native object SQLite private storage forwards discarded release", async () => {
  const { fs, events } = await fixture(true);
  const storage = await createPrivateSqliteStorage({ fs, directory: "/", signal: new AbortController().signal, maxFiles: 2 });
  const file = await openFuseFile(storage.fs, storage.directory + "/db", { flag: "wx", access: "readwrite" });
  await storage.fs.write!(file.ino, file.fh, 0n, bytes("private"));
  await storage.fs.release(file.ino, file.fh, { discard: true });
  await storage.fs.forget(file.ino, 1);
  expect(events.publications).toBe(0);
  await storage.close();
});


test("native object SQLite failed private truncation discards its image", async () => {
  const { fs } = await fixture(true), reason = new Error("private truncation failed"); let failing = false;
  const backing = { ...fs, async setattr(...args: Parameters<NonNullable<typeof fs.setattr>>) {
    const stat = await fs.setattr!(...args); if (failing) throw reason; return stat;
  } };
  const storage = await createPrivateSqliteStorage({ fs: backing, directory: "/", signal: new AbortController().signal, maxFiles: 2 });
  await writeFuseFile(storage.fs, storage.directory + "/db", bytes("saved"));
  const parent = await storage.fs.lookup(storage.fs.root, bytes(storage.directory.slice(1))); failing = true;
  await expect(storage.fs.create!(parent.ino, bytes("db"), { flag: "w", access: "write" })).rejects.toBe(reason);
  expect(text(await readFuseFile(storage.fs, storage.directory + "/db"))).toBe("saved");
  await storage.fs.forget(parent.ino, 1); await storage.close();
});
