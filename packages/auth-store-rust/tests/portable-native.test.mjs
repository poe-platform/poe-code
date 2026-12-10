import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/fs/memory";
import { readFuseFile, writeFuseFile, statFusePath, removeFusePath, symlinkFusePath, readFuseDirectory } from "@poe-code/safe-fs/runtime-core";
process.env.TSX_DISABLE_CACHE = "1";
const { tsImport } = await import("tsx/esm/api");
const reference = await tsImport("../../auth-store/src/index.browser.ts", import.meta.url);
const own = await import("auth-store-rust/portable");

function memory(t) {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  return fs;
}
const key = await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);

test("portable entry has the browser namespace and reads interoperable encrypted documents", async (t) => {
  assert.deepEqual(Object.keys(own), Object.keys(reference));
  for (const factory of [own, reference]) {
    const fs = memory(t);
    const store = new factory.SafeFsSecretStore({ fs, filePath: "/vault/../vault/secret", key });
    assert.equal(await store.get(), null);
    for (const value of ["", "secret 🔑", "\ud800", "a\0b"]) {
      await store.set(value);
      assert.equal(await new own.SafeFsSecretStore({ fs, filePath: "/vault/secret", key }).get(), value.toWellFormed());
      assert.equal(await new reference.SafeFsSecretStore({ fs, filePath: "/vault/secret", key }).get(), value.toWellFormed());
      assert.equal((await statFusePath(fs, "/vault/secret", { followFinal: false })).mode & 0o777, 0o600);
    }
    await store.delete(); await store.delete(); assert.equal(await store.get(), null);
  }
});

test("portable construction preserves path errors, key validation and public descriptors", (t) => {
  for (const filePath of ["relative", "/", "/a/../", "/a\0b", "/a//./b/../c", "/\ud800/x"]) {
    const outcomes = [reference, own].map(factory => {
      try { const store = new factory.SafeFsSecretStore({ fs: memory(t), filePath, key }); return { path: store.filePath, fields: Object.keys(store), methods: Object.getOwnPropertyNames(factory.SafeFsSecretStore.prototype) }; }
      catch (error) { return { name: error.name, message: error.message, code: error.code, syscall: error.syscall, errno: error.errno }; }
    });
    assert.deepEqual(outcomes[1], outcomes[0]);
  }
  for (const invalid of [null, {}, { type: "public" }, { type: "secret", algorithm: { name: "AES-GCM", length: 128 }, usages: ["encrypt", "decrypt"] }]) {
    const outcomes = [reference, own].map(factory => { try { new factory.SafeFsSecretStore({ fs: memory(t), filePath: "/s", key: invalid }); return "accepted"; } catch (error) { return [error.name, error.message]; } });
    assert.deepEqual(outcomes[1], outcomes[0]);
  }
});

test("portable publication preserves staging ownership and failure identities", async (t) => {
  for (const scenario of ["write-collision", "write-partial", "rename", "cleanup", "symlink"]) {
    const outcomes = [];
    for (const factory of [reference, own]) {
      const fs = memory(t), trace = [], failure = { failure: "publication" }, cleanup = { failure: "cleanup" };
      const store = new factory.SafeFsSecretStore({ fs, filePath: "/vault/secret", key });
      await store.set("previous");
      const create = fs.create.bind(fs), write = fs.write.bind(fs), remove = fs.unlink.bind(fs);
      fs.create = async (...args) => {
        trace.push("create");
        const entry = await create(...args);
        if (scenario === "write-collision") {
          await fs.release(entry.ino, entry.fh);
          await entry.cleanup?.close();
          await fs.forget(entry.ino, 1);
          throw Object.assign(new Error("collision"), { code: "EEXIST" });
        }
        return entry;
      };
      fs.write = async (...args) => {
        trace.push("write");
        const count = await write(...args);
        if (scenario === "write-partial") throw failure;
        return count;
      };
      fs.rename = async () => { trace.push("rename"); throw failure; };
      fs.unlink = async (...args) => { trace.push("cleanup"); if (scenario === "cleanup") throw cleanup; return remove(...args); };
      if (scenario === "symlink") { await removeFusePath(fs, "/vault/secret"); await symlinkFusePath(fs, "/other", "/vault/secret"); }
      let outcome;
      try { await store.set("next"); } catch (error) { outcome = error === failure ? "publication" : error instanceof AggregateError ? [error.message, error.errors[0] === failure, error.errors[1] === cleanup] : error.message; }
      outcomes.push({ outcome, trace, files: (await readFuseDirectory(fs, "/vault")).map(entry => new TextDecoder().decode(entry.name)).map(name => name.endsWith(".tmp") ? "staging" : name).sort() });
    }
    assert.deepEqual(outcomes[1], outcomes[0], scenario);
  }
});

test("portable validation preserves getter ordering and rejection short circuits", (t) => {
  for (let failure = 0; failure <= 5; failure++) {
    const outcomes = [reference, own].map(factory => {
      const trace = [];
      const values = ["secret", "AES-GCM", 256, true, true];
      const read = index => { trace.push(index); return index === failure ? null : values[index]; };
      const key = { get type() { return read(0); }, get algorithm() { trace.push("algorithm"); return { get name() { return read(1); }, get length() { return read(2); } }; }, get usages() { trace.push("usages"); return { includes(name) { return read(name === "encrypt" ? 3 : 4); } }; } };
      let outcome = "accepted";
      try { new factory.SafeFsSecretStore({ fs: memory(t), filePath: "/s", key }); } catch (error) { outcome = error.message; }
      return { trace, outcome };
    });
    assert.deepEqual(outcomes[1], outcomes[0]);
  }
});

test("portable reads reject malformed documents without modifying storage", async (t) => {
  const valid = { version: 1, iv: btoa("x".repeat(12)), authTag: btoa("x".repeat(16)), ciphertext: "" };
  for (const document of ["{", "null", "[]", "{}", JSON.stringify(valid), ...["version", "iv", "authTag", "ciphertext"].flatMap(field => [JSON.stringify({ ...valid, [field]: null }), JSON.stringify({ ...valid, [field]: "!" })])]) {
    for (const factory of [reference, own]) {
      const fs = memory(t); await writeFuseFile(fs, "/secret", new TextEncoder().encode(document));
      const store = new factory.SafeFsSecretStore({ fs, filePath: "/secret", key });
      await assert.rejects(store.get(), { message: "Invalid encrypted credential document; reset the store explicitly to recover" });
      assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/secret")), document);
    }
  }
});
