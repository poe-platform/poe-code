import { readFuseDirectory, readFuseFile, writeFuseFile, statFusePath, mkdirFusePath, symlinkFusePath } from "@poe-platform/safe-fs/runtime-core";
vi.mock("node:crypto", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:crypto")>();
  return {
    ...actual,
    scrypt(password: string, salt: string, keyLength: number, callback: (error: Error | null, key: Buffer) => void) {
      const key = actual.createHash("shake256", { outputLength: keyLength }).update(password).update(salt).digest();
      queueMicrotask(() => callback(null, key));
    }
  };
});

import { afterEach, describe, expect, it, vi } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-platform/safe-fs/fs/memory";
import type { FuseFileSystem } from "@poe-platform/safe-fs/contracts";
import { onTestFinished } from "vitest";
import path from "node:path";
import { createSecretStore } from "./index.js";
import {
  EncryptedFileStore,
} from "./encrypted-file-store.js";
import { KeychainStore } from "./keychain-store.js";

// --- createSecretStore ---

function createMemFs(): FuseFileSystem { const fs = createMemoryFuseFileSystem(); onTestFinished(() => fs.destroy()); return fs; }

function createKeychainCommandRunner() {
  return vi.fn(async (_command: string, args: string[]) => {
    if (args[0] === "find-generic-password") {
      return {
        stdout: "keychain-secret\n",
        stderr: "",
        exitCode: 0
      };
    }

    return {
      stdout: "",
      stderr: "",
      exitCode: 0
    };
  });
}

afterEach(() => {
  vi.unstubAllEnvs();
});

async function withObjectPrototypeProperties<T>(
  properties: Record<string, unknown>,
  callback: () => Promise<T> | T
): Promise<T> {
  const originals = new Map<string, PropertyDescriptor | undefined>();
  for (const [key, value] of Object.entries(properties)) {
    originals.set(key, Object.getOwnPropertyDescriptor(Object.prototype, key));
    Object.defineProperty(Object.prototype, key, {
      configurable: true,
      value,
      writable: true
    });
  }

  try {
    return await callback();
  } finally {
    for (const [key, descriptor] of originals) {
      if (descriptor === undefined) {
        delete (Object.prototype as Record<string, unknown>)[key];
      } else {
        Object.defineProperty(Object.prototype, key, descriptor);
      }
    }
  }
}

describe("createSecretStore", () => {
  it("creates file backend store by default", async () => {
    const filePath = "/home/test/.app/credentials.enc";
    const fs = createMemFs();
    const result = createSecretStore({
      fileStore: {
        fs,
        filePath,
        salt: "test-app:store:v1",
        getMachineIdentity: () => ({ hostname: "host-a", username: "user-a" })
      }
    });

    expect(result.backend).toBe("file");
    expect(await result.store.get()).toBeNull();

    await result.store.set("test-secret");
    expect(await result.store.get()).toBe("test-secret");
    expect(await readFuseFile(fs, filePath).then(bytes => new TextDecoder().decode(bytes))).not.toContain("test-secret");

    await result.store.delete();
    expect(await result.store.get()).toBeNull();
  });

  it("uses file backend when env var is set to file", async () => {
    const filePath = "/home/test/.app/credentials.enc";
    const fs = createMemFs();
    const result = createSecretStore({
      backendEnvVar: "MY_AUTH_BACKEND",
      env: { MY_AUTH_BACKEND: "file" },
      platform: "linux",
      fileStore: {
        fs,
        filePath,
        salt: "test-app:store:v1",
        getMachineIdentity: () => ({ hostname: "host-a", username: "user-a" })
      }
    });

    expect(result.backend).toBe("file");
    await result.store.set("test-secret");
    expect(await result.store.get()).toBe("test-secret");
  });

  it("trims backend environment values before selecting a store", async () => {
    const fs = createMemFs();
    const fileResult = createSecretStore({
      backendEnvVar: "MY_AUTH_BACKEND",
      env: { MY_AUTH_BACKEND: " file " },
      platform: "linux",
      fileStore: {
        fs,
        filePath: "/home/test/.app/credentials.enc",
        salt: "test-app:store:v1",
        getMachineIdentity: () => ({ hostname: "host-a", username: "user-a" })
      }
    });

    expect(fileResult.backend).toBe("file");

    const runCommand = createKeychainCommandRunner();
    const keychainResult = createSecretStore({
      backendEnvVar: "MY_AUTH_BACKEND",
      env: { MY_AUTH_BACKEND: " keychain " },
      platform: "darwin",
      keychainStore: {
        runCommand,
        service: "my-app",
        account: "secret"
      }
    });

    expect(keychainResult.backend).toBe("keychain");
  });

  it("uses keychain backend when env var is set to keychain on macOS", async () => {
    const runCommand = createKeychainCommandRunner();

    const result = createSecretStore({
      backendEnvVar: "MY_AUTH_BACKEND",
      env: { MY_AUTH_BACKEND: "keychain" },
      platform: "darwin",
      keychainStore: {
        runCommand,
        service: "my-app",
        account: "secret"
      }
    });

    expect(result.backend).toBe("keychain");
    await result.store.set("keychain-secret");
    expect(await result.store.get()).toBe("keychain-secret");

    expect(runCommand).toHaveBeenCalledWith("security", [
      "add-generic-password",
      "-s",
      "my-app",
      "-a",
      "secret",
      "-U",
      "-w",
      "keychain-secret"
    ]);
  });

  it("ignores inherited backend environment values", async () => {
    const filePath = "/home/test/.app/credentials.enc";
    const fs = createMemFs();

    await withObjectPrototypeProperties({ INHERITED_AUTH_BACKEND: "keychain" }, async () => {
      const result = createSecretStore({
        backendEnvVar: "INHERITED_AUTH_BACKEND",
        env: {},
        platform: "linux",
        fileStore: {
          fs,
          filePath,
          salt: "test-app:store:v1",
          getMachineIdentity: () => ({ hostname: "host-a", username: "user-a" })
        }
      });

      expect(result.backend).toBe("file");
      await result.store.set("test-secret");
      expect(await result.store.get()).toBe("test-secret");
    });
  });

  it("throws when keychain backend is requested on non-macOS", () => {
    expect(() => {
      createSecretStore({
        backend: "keychain",
        platform: "linux",
        keychainStore: {
          service: "my-app",
          account: "secret"
        }
      });
    }).toThrowError(
      "Keychain backend is only supported on macOS. Current platform: linux"
    );
  });

  it("reads backend from process.env using custom env var", async () => {
    vi.stubEnv("CUSTOM_BACKEND", "keychain");
    const runCommand = createKeychainCommandRunner();

    const result = createSecretStore({
      backendEnvVar: "CUSTOM_BACKEND",
      platform: "darwin",
      keychainStore: {
        runCommand,
        service: "my-app",
        account: "secret"
      }
    });

    expect(result.backend).toBe("keychain");
  });

  it("rejects unsupported backend environment values", () => {
    expect(() => createSecretStore({
      backendEnvVar: "MY_AUTH_BACKEND",
      env: { MY_AUTH_BACKEND: "keychian" },
      fileStore: { salt: "unused" }
    })).toThrow("Unsupported auth store backend: keychian");
  });
});

// --- EncryptedFileStore ---


const ENCRYPTED_STORE_SALT = "test-app:encrypted-store:v1";

describe("EncryptedFileStore", () => {
  it("encrypts values with AES-256-GCM and uses a random IV per write", async () => {
    const fs = createMemFs();
    const filePath = "/home/test/.app/credentials.enc";
    const store = new EncryptedFileStore({
      fs,
      filePath,
      salt: ENCRYPTED_STORE_SALT,
      getMachineIdentity: () => ({ hostname: "host-a", username: "user-a" })
    });

    await store.set("secret-value");
    const firstPayload = await readFuseFile(fs, filePath).then(bytes => new TextDecoder().decode(bytes));
    const firstDocument = JSON.parse(firstPayload) as {
      version: number;
      iv: string;
      authTag: string;
      ciphertext: string;
    };

    expect(firstPayload).not.toContain("secret-value");
    expect(firstDocument.version).toBe(1);
    expect(Buffer.from(firstDocument.iv, "base64")).toHaveLength(12);
    expect(Buffer.from(firstDocument.authTag, "base64")).toHaveLength(16);
    expect(firstDocument.ciphertext.length).toBeGreaterThan(0);

    await store.set("secret-value");
    const secondPayload = await readFuseFile(fs, filePath).then(bytes => new TextDecoder().decode(bytes));

    expect(secondPayload).not.toBe(firstPayload);
    await expect(store.get()).resolves.toBe("secret-value");
  });

  it("ignores inherited encrypted document fields", async () => {
    const fs = createMemFs();
    const filePath = "/home/test/.app/credentials.enc";
    const store = new EncryptedFileStore({
      fs,
      filePath,
      salt: ENCRYPTED_STORE_SALT,
      getMachineIdentity: () => ({ hostname: "host-a", username: "user-a" })
    });

    await store.set("secret-value");
    const encryptedDocument = JSON.parse(
      await readFuseFile(fs, filePath).then(bytes => new TextDecoder().decode(bytes))
    ) as Record<string, unknown>;
    await writeFuseFile(fs, filePath, new TextEncoder().encode("{}"));

    await withObjectPrototypeProperties(encryptedDocument, async () => {
      await expect(store.get()).resolves.toBeNull();
    });
  });

  it("derives machine-bound key using hostname and username", async () => {
    const fs = createMemFs();
    const filePath = "/home/test/.app/credentials.enc";
    const writerStore = new EncryptedFileStore({
      fs,
      filePath,
      salt: ENCRYPTED_STORE_SALT,
      getMachineIdentity: () => ({ hostname: "writer-host", username: "writer-user" })
    });
    const readerStore = new EncryptedFileStore({
      fs,
      filePath,
      salt: ENCRYPTED_STORE_SALT,
      getMachineIdentity: () => ({ hostname: "reader-host", username: "writer-user" })
    });

    await writerStore.set("machine-bound-secret");

    await expect(readerStore.get()).resolves.toBeNull();
  });

  it("uses configurable default directory and file name", async () => {
    const fs = createMemFs();
    const store = new EncryptedFileStore({
      fs,
      salt: ENCRYPTED_STORE_SALT,
      defaultDirectory: ".my-app",
      defaultFileName: "secret.enc",
      getHomeDirectory: () => "/home/custom",
      getMachineIdentity: () => ({ hostname: "host-a", username: "user-a" })
    });

    await store.set("default-path-value");

    await expect(
      readFuseFile(fs, "/home/custom/.my-app/secret.enc").then(bytes => new TextDecoder().decode(bytes))
    ).resolves.toContain("ciphertext");
    await expect(store.get()).resolves.toBe("default-path-value");
  });

  it("rejects default directories that escape the home directory", () => {
    expect(() => new EncryptedFileStore({
      fs: createMemFs(),
      salt: ENCRYPTED_STORE_SALT,
      defaultDirectory: "../outside-auth",
      defaultFileName: "credentials.enc",
      getHomeDirectory: () => "/home/custom",
      getMachineIdentity: () => ({ hostname: "host-a", username: "user-a" })
    })).toThrow("defaultDirectory must be a relative path inside the home directory");
  });

  it("rejects default file names that escape the default directory", () => {
    expect(() => new EncryptedFileStore({
      fs: createMemFs(),
      salt: ENCRYPTED_STORE_SALT,
      defaultDirectory: ".my-app",
      defaultFileName: "../../outside.enc",
      getHomeDirectory: () => "/home/custom",
      getMachineIdentity: () => ({ hostname: "host-a", username: "user-a" })
    })).toThrow("defaultFileName must be a file name without path separators");
  });

  it("sets 0600 permissions when writing credentials", async () => {
    const fs = createMemFs();
    const filePath = "/home/test/.app/credentials.enc";
    const store = new EncryptedFileStore({
      fs,
      filePath,
      salt: ENCRYPTED_STORE_SALT,
      getMachineIdentity: () => ({ hostname: "host-a", username: "user-a" })
    });

    await store.set("permissioned-value");

    const stats = await statFusePath(fs, filePath);
    expect(stats.mode & 0o777).toBe(0o600);
  });

  it("rejects a symlinked credential file before overwriting its target", async () => {
    const fs = createMemFs();
    const filePath = "/home/test/.app/credentials.enc";
    await mkdirFusePath(fs, "/home/test/.app", { recursive: true });
    await writeFuseFile(fs, "/outside.enc", new TextEncoder().encode("sentinel"));
    await symlinkFusePath(fs, "/outside.enc", filePath);
    const store = new EncryptedFileStore({
      fs,
      filePath,
      salt: ENCRYPTED_STORE_SALT,
      getMachineIdentity: () => ({ hostname: "host-a", username: "user-a" })
    });

    await expect(store.set("secret-value")).rejects.toThrow(/symbolic link/i);
    await expect(readFuseFile(fs, "/outside.enc").then(bytes => new TextDecoder().decode(bytes))).resolves.toBe("sentinel");
  });

  it("rejects reads, writes, and deletes through a symlinked state directory", async () => {
    const fs = createMemFs();
    await mkdirFusePath(fs, "/home/test", { recursive: true });
    await mkdirFusePath(fs, "/outside", { recursive: true });
    await symlinkFusePath(fs, "/outside", "/home/test/.app");
    const store = new EncryptedFileStore({
      fs,
      filePath: "/home/test/.app/credentials.enc",
      salt: ENCRYPTED_STORE_SALT,
      getMachineIdentity: () => ({ hostname: "host-a", username: "user-a" })
    });

    await expect(store.set("secret-value")).rejects.toThrow(/symbolic link/i);
    await expect(store.get()).rejects.toThrow(/symbolic link/i);
    await expect(store.delete()).rejects.toThrow(/symbolic link/i);
    await expect(readFuseFile(fs, "/outside/credentials.enc").then(bytes => new TextDecoder().decode(bytes))).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("rejects credentials beneath a symlinked default directory ancestor", async () => {
    const fs = createMemFs();
    await mkdirFusePath(fs, "/home/test", { recursive: true });
    await mkdirFusePath(fs, "/outside", { recursive: true });
    await symlinkFusePath(fs, "/outside", "/home/test/.poe-code");
    const store = new EncryptedFileStore({
      fs,
      defaultDirectory: ".poe-code/mcp-oauth",
      defaultFileName: "credentials.enc",
      salt: ENCRYPTED_STORE_SALT,
      getHomeDirectory: () => "/home/test",
      getMachineIdentity: () => ({ hostname: "host-a", username: "user-a" })
    });

    await expect(store.set("secret-value")).rejects.toThrow(/symbolic link/i);
    await expect(store.get()).rejects.toThrow(/symbolic link/i);
    await expect(store.delete()).rejects.toThrow(/symbolic link/i);
    await expect(readFuseFile(fs, "/outside/mcp-oauth/credentials.enc").then(bytes => new TextDecoder().decode(bytes))).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("allows credentials beneath a symlinked operating-system path ancestor", async () => {
    const fs = createMemFs();
    await mkdirFusePath(fs, "/private/var/tmp/home/.app", { recursive: true });
    await symlinkFusePath(fs, "/private/var", "/var");
    const store = new EncryptedFileStore({
      fs,
      filePath: "/var/tmp/home/.app/credentials.enc",
      salt: ENCRYPTED_STORE_SALT,
      getMachineIdentity: () => ({ hostname: "host-a", username: "user-a" })
    });

    await store.set("secret-value");

    await expect(store.get()).resolves.toBe("secret-value");
  });

  it("rejects explicit credential paths beneath a symlinked ancestor", async () => {
    const fs = createMemFs();
    await mkdirFusePath(fs, "/home/test", { recursive: true });
    await mkdirFusePath(fs, "/outside/subdir", { recursive: true });
    await symlinkFusePath(fs, "/outside", "/home/test/.app");
    const store = new EncryptedFileStore({
      fs,
      filePath: "/home/test/.app/subdir/credentials.enc",
      salt: ENCRYPTED_STORE_SALT,
      getMachineIdentity: () => ({ hostname: "host-a", username: "user-a" })
    });

    await expect(store.set("secret-value")).rejects.toThrow(/symbolic link/i);
    await expect(store.get()).rejects.toThrow(/symbolic link/i);
    await expect(store.delete()).rejects.toThrow(/symbolic link/i);
    await expect(readFuseFile(fs, "/outside/subdir/credentials.enc").then(bytes => new TextDecoder().decode(bytes))).rejects.toMatchObject({
      code: "ENOENT"
    });
  });

  it("removes a new credential when permission hardening fails", async () => {
    const baseFs = createMemFs();
    const fs: FuseFileSystem = {
      ...baseFs,
      setattr: vi.fn(async () => { throw new Error("chmod denied"); }),
      unlink: vi.fn(baseFs.unlink!)
    };
    const store = new EncryptedFileStore({
      fs,
      filePath: "/credentials.enc",
      salt: ENCRYPTED_STORE_SALT,
      getMachineIdentity: () => ({ hostname: "host", username: "user" })
    });

    await expect(store.set("secret")).rejects.toThrow("chmod denied");
    await expect(store.get()).resolves.toBeNull();
    expect(fs.unlink).toHaveBeenCalledOnce();
    expect(await readFuseDirectory(baseFs, "/")).toEqual([]);
  });

  it("does not follow or remove a colliding temporary credential symlink", async () => {
    const baseFs = createMemFs();
    const filePath = "/home/test/.app/credentials.enc";
    await mkdirFusePath(baseFs, path.dirname(filePath), { recursive: true });
    await mkdirFusePath(baseFs, "/outside", { recursive: true });
    await writeFuseFile(baseFs, "/outside/credentials.tmp", new TextEncoder().encode("outside-state\n"));
    let temporaryPath: string | undefined;
    const fs: FuseFileSystem = {
      ...baseFs,
      async create(parent, name, options) {
        temporaryPath = `${path.dirname(filePath)}/${new TextDecoder().decode(name)}`;
        const link = await baseFs.symlink!(parent, name, new TextEncoder().encode("/outside/credentials.tmp"));
        await baseFs.forget(link.ino, 1);
        return baseFs.create!(parent, name, options);
      }
    };
    const store = new EncryptedFileStore({
      fs,
      filePath,
      salt: ENCRYPTED_STORE_SALT,
      getMachineIdentity: () => ({ hostname: "host", username: "user" })
    });

    await expect(store.set("secret")).rejects.toThrow();

    expect(temporaryPath).toBeDefined();
    await expect(readFuseFile(baseFs, "/outside/credentials.tmp").then(bytes => new TextDecoder().decode(bytes))).resolves.toBe("outside-state\n");
    expect((await statFusePath(baseFs, temporaryPath as string, { followFinal: false })).type === "symlink").toBe(true);
    await expect(readFuseFile(baseFs, filePath).then(bytes => new TextDecoder().decode(bytes))).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("preserves the previous credential when a rotation write fails", async () => {
    const baseFs = createMemFs();
    const filePath = "/home/test/.app/credentials.enc";
    const common = {
      filePath,
      salt: ENCRYPTED_STORE_SALT,
      getMachineIdentity: () => ({ hostname: "host", username: "user" }),
      getRandomBytes: () => Buffer.alloc(12, 1)
    };
    const original = new EncryptedFileStore({ ...common, fs: baseFs });

    await original.set("old-secret");

    let temporaryPath: string | undefined;
    const fs: FuseFileSystem = {
      ...baseFs,
      async create(parent, name, options) {
        temporaryPath = `${path.dirname(filePath)}/${new TextDecoder().decode(name)}`;
        return baseFs.create!(parent, name, options);
      },
      async write(ino, handle, offset, bytes, options) {
        await baseFs.write!(ino, handle, offset, bytes.subarray(0, 1), options);
        throw new Error("credential disk full");
      }
    };
    const rotating = new EncryptedFileStore({ ...common, fs });

    await expect(rotating.set("new-secret")).rejects.toThrow("credential disk full");
    await expect(original.get()).resolves.toBe("old-secret");
    expect(temporaryPath?.startsWith(`${filePath}.`)).toBe(true);
    expect(temporaryPath?.endsWith(".tmp")).toBe(true);
    await expect(readFuseFile(baseFs, temporaryPath ?? "").then(bytes => new TextDecoder().decode(bytes))).rejects.toMatchObject({
      code: "ENOENT"
    });
  });

  it("does not share cached keys between ambiguous identity tuples", async () => {
    const fs = createMemFs();
    const filePath = "/home/test/.app/collision.enc";
    const writer = new EncryptedFileStore({
      fs,
      filePath,
      salt: "d",
      getMachineIdentity: () => ({ hostname: "a", username: "b:c" })
    });
    const reader = new EncryptedFileStore({
      fs,
      filePath,
      salt: "c:d",
      getMachineIdentity: () => ({ hostname: "a", username: "b" })
    });

    await writer.set("credential");

    await expect(reader.get()).resolves.toBeNull();
  });

  it("retries encryption-key derivation after a transient failure", async () => {
    const fs = createMemFs();
    const getMachineIdentity = vi.fn()
      .mockRejectedValueOnce(new Error("identity unavailable"))
      .mockResolvedValue({ hostname: "host", username: "user" });
    const store = new EncryptedFileStore({
      fs,
      filePath: "/home/test/.app/retry.enc",
      salt: "retry-salt",
      getMachineIdentity
    });

    await expect(store.set("credential")).rejects.toThrow("identity unavailable");
    await expect(store.set("credential")).resolves.toBeUndefined();
    expect(getMachineIdentity).toHaveBeenCalledTimes(2);
  });

  it("returns null instead of throwing when decryption fails", async () => {
    const fs = createMemFs();
    const filePath = "/home/test/.app/credentials.enc";
    const store = new EncryptedFileStore({
      fs,
      filePath,
      salt: ENCRYPTED_STORE_SALT,
      getMachineIdentity: () => ({ hostname: "host-a", username: "user-a" })
    });

    await mkdirFusePath(fs, "/home/test/.app", { recursive: true });
    await writeFuseFile(fs, filePath, new TextEncoder().encode("{\"version\":1,\"iv\":\"aQ==\",\"authTag\":\"Yg==\",\"ciphertext\":\"Yw==\"}"));

    await expect(store.get()).resolves.toBeNull();
  });

  it.each(["malformed", "tampered", "wrong-key"])("fails closed on %s documents when strict reads are configured", async mode => {
    const fs = createMemFs(), filePath = "/home/test/strict.enc";
    const input = { fs, filePath, salt: "strict-fixture", getMachineIdentity: () => ({ hostname: "host", username: "user" }) };
    const writer = new EncryptedFileStore(input);
    const reader = new EncryptedFileStore({ ...input, throwOnInvalidDocument: true, salt: mode === "wrong-key" ? "wrong-fixture" : input.salt });
    expect(await reader.get()).toBeNull();
    await writer.set("private-credential");
    if (mode === "malformed") await writeFuseFile(fs, filePath, new TextEncoder().encode("private-invalid-document"));
    if (mode === "tampered") {
      const value = JSON.parse(await readFuseFile(fs, filePath).then(bytes => new TextDecoder().decode(bytes)));
      value.authTag = Buffer.alloc(16).toString("base64");
      await writeFuseFile(fs, filePath, new TextEncoder().encode(JSON.stringify(value)));
    }
    const error = await reader.get().catch(error => error);
    expect(error).toBeInstanceOf(Error);
    expect(error.message).toContain("Invalid encrypted credential document");
    expect(error.message).not.toContain("private");
    expect(await readFuseFile(fs, filePath).then(bytes => new TextDecoder().decode(bytes))).not.toBe("");
  });

  it("does not treat inherited filesystem error codes as missing files", async () => {
    const baseFs = createMemFs();
    await mkdirFusePath(baseFs, "/home/test/.app", { recursive: true });
    await writeFuseFile(baseFs, "/home/test/.app/credentials.enc", new TextEncoder().encode("{}"));
    const fs: FuseFileSystem = {
      ...baseFs,
      read: vi.fn(async () => { throw new Error("read permission denied"); })
    };
    const store = new EncryptedFileStore({
      fs,
      filePath: "/home/test/.app/credentials.enc",
      salt: ENCRYPTED_STORE_SALT,
      getMachineIdentity: () => ({ hostname: "host-a", username: "user-a" })
    });

    await withObjectPrototypeProperties({ code: "ENOENT" }, async () => {
      await expect(store.get()).rejects.toThrow("read permission denied");
    });
  });

  it("deletes encrypted file", async () => {
    const fs = createMemFs();
    const filePath = "/home/test/.app/credentials.enc";
    const store = new EncryptedFileStore({
      fs,
      filePath,
      salt: ENCRYPTED_STORE_SALT,
      getMachineIdentity: () => ({ hostname: "host-a", username: "user-a" })
    });

    await store.set("delete-me");

    await store.delete();

    await expect(store.get()).resolves.toBeNull();
    await expect(readFuseFile(fs, filePath).then(bytes => new TextDecoder().decode(bytes))).rejects.toMatchObject({
      code: "ENOENT"
    });
  });
});

// --- KeychainStore ---

describe("KeychainStore", () => {
  it("stores secret with security add-generic-password", async () => {
    const runCommand = vi.fn(async () => ({
      stdout: "",
      stderr: "",
      exitCode: 0
    }));
    const store = new KeychainStore({ runCommand, service: "my-app", account: "secret" });

    await store.set("my-secret-value");

    expect(runCommand).toHaveBeenCalledWith("security", [
      "add-generic-password",
      "-s",
      "my-app",
      "-a",
      "secret",
      "-U",
      "-w",
      "my-secret-value"
    ]);
    expect(runCommand.mock.calls[0]?.[2]).toBeUndefined();
  });

  it("rejects blank keychain service and account names", () => {
    expect(() => new KeychainStore({ service: "", account: "secret" })).toThrow(
      "Keychain service must not be empty"
    );
    expect(() => new KeychainStore({ service: "my-app", account: "" })).toThrow(
      "Keychain account must not be empty"
    );
    expect(() => new KeychainStore({ service: "   ", account: "   " })).toThrow(
      "Keychain service must not be empty"
    );
  });

  it("reads secret with security find-generic-password", async () => {
    const runCommand = vi.fn(async () => ({
      stdout: "my-secret-value\n",
      stderr: "",
      exitCode: 0
    }));
    const store = new KeychainStore({ runCommand, service: "my-app", account: "secret" });

    await expect(store.get()).resolves.toBe("my-secret-value");
    expect(runCommand).toHaveBeenCalledWith("security", [
      "find-generic-password",
      "-s",
      "my-app",
      "-a",
      "secret",
      "-w"
    ]);
  });

  it("does not read inherited keychain command result fields", async () => {
    const inheritedResult = Object.create({
      stdout: "polluted-secret\n",
      stderr: "",
      exitCode: 0
    }) as { stdout: string; stderr: string; exitCode: number };
    const runCommand = vi.fn(async () => inheritedResult);
    const store = new KeychainStore({ runCommand, service: "my-app", account: "secret" });

    await expect(store.get()).rejects.toThrow(
      "Failed to read secret from macOS Keychain: security exited with code 1"
    );
  });

  it("rejects secrets with trailing line breaks before writing", async () => {
    const runCommand = vi.fn(async () => ({ stdout: "", stderr: "", exitCode: 0 }));
    const store = new KeychainStore({ runCommand, service: "my-app", account: "secret" });

    await expect(store.set("my-secret-value\n")).rejects.toThrow(
      "Keychain secrets cannot contain line breaks"
    );
    expect(runCommand).not.toHaveBeenCalled();
  });

  it("returns null when keychain entry is not found", async () => {
    const runCommand = vi.fn(async () => ({
      stdout: "",
      stderr: "security: SecKeychainSearchCopyNext: The specified item could not be found in the keychain.\n",
      exitCode: 44
    }));
    const store = new KeychainStore({ runCommand, service: "my-app", account: "secret" });

    await expect(store.get()).resolves.toBeNull();
  });

  it("deletes secret with security delete-generic-password", async () => {
    const runCommand = vi.fn(async () => ({
      stdout: "",
      stderr: "",
      exitCode: 0
    }));
    const store = new KeychainStore({ runCommand, service: "my-app", account: "secret" });

    await store.delete();

    expect(runCommand).toHaveBeenCalledWith("security", [
      "delete-generic-password",
      "-s",
      "my-app",
      "-a",
      "secret"
    ]);
  });

  it("does not throw when deleting a missing keychain entry", async () => {
    const runCommand = vi.fn(async () => ({
      stdout: "",
      stderr: "item not found",
      exitCode: 44
    }));
    const store = new KeychainStore({ runCommand, service: "my-app", account: "secret" });

    await expect(store.delete()).resolves.toBeUndefined();
  });

  it("does not suppress unrelated delete failures mentioning missing items", async () => {
    const runCommand = vi.fn(async () => ({
      stdout: "",
      stderr: "authorization denied while resolving item not found in audit context",
      exitCode: 1
    }));
    const store = new KeychainStore({ runCommand, service: "my-app", account: "secret" });

    await expect(store.delete()).rejects.toThrow("Failed to delete secret from macOS Keychain");
  });

  it("throws helpful error for security CLI failures", async () => {
    const runCommand = vi.fn(async () => ({
      stdout: "",
      stderr: "operation failed",
      exitCode: 1
    }));
    const store = new KeychainStore({ runCommand, service: "my-app", account: "secret" });

    await expect(store.set("value")).rejects.toThrow(
      "Failed to store secret in macOS Keychain"
    );
  });
});
