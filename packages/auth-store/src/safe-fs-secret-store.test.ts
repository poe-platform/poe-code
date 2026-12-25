import { createCipheriv, scryptSync } from "node:crypto";
import { createMemoryFuseFileSystem } from "@poe-platform/safe-fs/fs/memory";
import { readFuseFile, writeFuseFile, mkdirFusePath, statFusePath, symlinkFusePath, readFuseDirectory } from "@poe-platform/safe-fs/runtime-core";
import { describe, expect, it, vi, onTestFinished } from "vitest";
import { SafeFsSecretStore } from "./safe-fs-secret-store.js";

async function setup() {
  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  const key = await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
  const store = new SafeFsSecretStore({ fs, filePath: "/credentials/secret.enc", key });
  return { fs, key, store };
}

describe("portable encrypted secrets", () => {
  it("round trips Unicode using encrypted bytes, private permissions and fresh IVs", async () => {
    const { fs, store } = await setup();
    expect(await store.get()).toBeNull();
    await store.set("secret 🔑");
    const first = await readFuseFile(fs, "/credentials/secret.enc");
    expect(new TextDecoder().decode(first)).not.toContain("secret");
    expect((await statFusePath(fs, "/credentials/secret.enc")).mode & 0o777).toBe(0o600);
    expect(await store.get()).toBe("secret 🔑");
    await store.set("secret 🔑");
    expect(await readFuseFile(fs, "/credentials/secret.enc")).not.toEqual(first);
    await store.delete();
    await store.delete();
    expect(await store.get()).toBeNull();
  });

  it.each(["\uFEFF", "\uFEFFfirst", "\uFEFF\uFEFFfirst"])("preserves leading U+FEFF in a portable round trip: %j", async (value) => {
    const { store } = await setup();
    await store.set(value);
    expect(await store.get()).toBe(value);
  });

  it.each(["desktop secret", "\uFEFFdesktop secret"])("reads the desktop AES-GCM document format with a host-imported key: %j", async (value) => {
    const { fs } = await setup();
    const bytes = scryptSync("host:user", "application", 32);
    const key = await crypto.subtle.importKey("raw", bytes, "AES-GCM", false, ["encrypt", "decrypt"]);
    const iv = new Uint8Array(12).fill(7);
    const cipher = createCipheriv("aes-256-gcm", bytes, iv);
    const ciphertext = Buffer.concat([cipher.update(value, "utf8"), cipher.final()]);
    await mkdirFusePath(fs, "/credentials");
    await writeFuseFile(fs, "/credentials/secret.enc", new TextEncoder().encode(JSON.stringify({
      version: 1, iv: Buffer.from(iv).toString("base64"),
      authTag: cipher.getAuthTag().toString("base64"), ciphertext: ciphertext.toString("base64"),
    })));
    expect(await new SafeFsSecretStore({ fs, filePath: "/credentials/secret.enc", key }).get()).toBe(value);
  });

  it("fails closed on tampered documents and wrong keys without modifying the file", async () => {
    const { fs, key, store } = await setup();
    await store.set("secret");
    const other = await setup();
    await expect(new SafeFsSecretStore({ fs, filePath: "/credentials/secret.enc", key: other.key }).get()).rejects.toThrow("Invalid encrypted credential document");
    const bytes = new TextEncoder().encode('{"version":1,"iv":"invalid"}');
    await writeFuseFile(fs, "/credentials/secret.enc", bytes);
    await expect(store.get()).rejects.toThrow("Invalid encrypted credential document");
    expect(await readFuseFile(fs, "/credentials/secret.enc")).toEqual(bytes);
    expect(key.extractable).toBe(false);
  });

  it("preserves the previous document and cleans owned staging when publication fails", async () => {
    const { fs, store } = await setup();
    await store.set("old");
    vi.spyOn(fs, "rename").mockRejectedValueOnce(new Error("publication failed"));
    await expect(store.set("new")).rejects.toThrow("publication failed");
    expect(await store.get()).toBe("old");
    expect((await readFuseDirectory(fs, "/credentials")).map(entry => new TextDecoder().decode(entry.name))).toEqual(["secret.enc"]);
  });

  it("rejects symbolic links in credential ancestry", async () => {
    const { fs, store } = await setup();
    await mkdirFusePath(fs, "/other");
    await symlinkFusePath(fs, "/other", "/credentials");
    await expect(store.set("secret")).rejects.toThrow("symbolic link");
    await expect(store.get()).rejects.toThrow("symbolic link");
    await expect(store.delete()).rejects.toThrow("symbolic link");
  });
});

it("removes incomplete encrypted staging after a native write failure", async () => {
  const {fs,store}=await setup();
  await store.set("original");
  const write=fs.write!;
  const failure=new Error("partial encrypted write");
  vi.spyOn(fs,"write").mockImplementation(async (...args)=>{await write(...args);throw failure;});
  await expect(store.set("replacement")).rejects.toBe(failure);
  expect(await store.get()).toBe("original");
  expect((await readFuseDirectory(fs,"/credentials")).map(entry=>new TextDecoder().decode(entry.name))).toEqual(["secret.enc"]);
});
