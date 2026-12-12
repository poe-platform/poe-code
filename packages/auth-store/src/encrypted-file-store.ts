import {
  readFuseFile,
  mkdirFusePath,
  writeFuseFile,
  setattrFusePath,
  renameFusePath,
  removeFusePath,
  statFusePath
} from "@poe-platform/safe-fs/runtime-core";
import type { FuseFileSystem } from "@poe-platform/safe-fs/contracts";
import { createCipheriv, createDecipheriv, randomBytes, randomUUID, scrypt } from "node:crypto";
import { openRealFuseFileSystem } from "@poe-platform/safe-fs/fs/real";
import { homedir, hostname, userInfo } from "node:os";
import path from "node:path";
import { hasOwnErrorCode } from "./error-codes.js";
import type { SecretStore } from "./types.js";
import { withSecretStoreFileLock, type SecretStoreLockOptions } from "./transaction-lock.js";

const derivedKeyCache = new Map<string, Promise<Buffer>>();

const ENCRYPTION_ALGORITHM = "aes-256-gcm";
const ENCRYPTION_VERSION = 1;
const ENCRYPTION_KEY_BYTES = 32;
const ENCRYPTION_IV_BYTES = 12;
const ENCRYPTION_AUTH_TAG_BYTES = 16;
const ENCRYPTION_FILE_MODE = 0o600;

interface EncryptedDocument {
  version: number;
  iv: string;
  authTag: string;
  ciphertext: string;
}

export interface MachineIdentity {
  hostname: string;
  username: string;
}

export interface EncryptedFileStoreInput {
  fs?: FuseFileSystem;
  filePath?: string;
  salt: string;
  defaultDirectory?: string;
  defaultFileName?: string;
  getMachineIdentity?: () => MachineIdentity | Promise<MachineIdentity>;
  getHomeDirectory?: () => string;
  getRandomBytes?: (size: number) => Buffer;
  /** Fail closed instead of treating malformed or unauthenticated documents as absent. */
  throwOnInvalidDocument?: boolean;
}

export class EncryptedFileStore implements SecretStore {
  private readonly fs?: FuseFileSystem;
  private readonly filePath: string;
  private readonly symbolicLinkCheckStartPath: string | null;
  private readonly salt: string;
  private readonly getMachineIdentity: () => MachineIdentity | Promise<MachineIdentity>;
  private readonly getRandomBytes: (size: number) => Buffer;
  private keyPromise: Promise<Buffer> | null = null;
  private readonly throwOnInvalidDocument: boolean;

  constructor(input: EncryptedFileStoreInput) {
    this.fs = input.fs;
    this.salt = input.salt;
    if (input.filePath === undefined) {
      const homeDirectory = (input.getHomeDirectory ?? homedir)();
      const defaultDirectory = input.defaultDirectory ?? ".auth-store";
      const defaultFileName = input.defaultFileName ?? "credentials.enc";
      assertSafeDefaultDirectory(defaultDirectory);
      assertSafeDefaultFileName(defaultFileName);
      this.filePath = path.join(homeDirectory, defaultDirectory, defaultFileName);
      this.symbolicLinkCheckStartPath = resolveDefaultDirectoryCheckStart(
        homeDirectory,
        defaultDirectory
      );
    } else {
      this.filePath = input.filePath;
      this.symbolicLinkCheckStartPath = null;
    }
    this.getMachineIdentity = input.getMachineIdentity ?? defaultMachineIdentity;
    this.getRandomBytes = input.getRandomBytes ?? randomBytes;
    this.throwOnInvalidDocument = input.throwOnInvalidDocument ?? false;
  }

  async get(): Promise<string | null> {
    const fs = this.fs ?? (await openRealFuseFileSystem("/"));
    let failed = false;
    try {
      await this.assertCredentialPathHasNoSymbolicLinks(fs, this.filePath);
      let rawDocument: string;
      try {
        rawDocument = await readFuseFile(fs, this.filePath).then((bytes) =>
          new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes)
        );
      } catch (error) {
        if (isNotFoundError(error)) {
          return null;
        }
        throw error;
      }

      const document = parseEncryptedDocument(rawDocument);
      if (!document) {
        if (this.throwOnInvalidDocument)
          throw new Error(
            "Invalid encrypted credential document; reset the store explicitly to recover"
          );
        return null;
      }

      const key = await this.getEncryptionKey();

      try {
        const iv = Buffer.from(document.iv, "base64");
        const authTag = Buffer.from(document.authTag, "base64");
        const ciphertext = Buffer.from(document.ciphertext, "base64");

        if (
          iv.byteLength !== ENCRYPTION_IV_BYTES ||
          authTag.byteLength !== ENCRYPTION_AUTH_TAG_BYTES
        ) {
          if (this.throwOnInvalidDocument)
            throw new Error(
              "Invalid encrypted credential document; reset the store explicitly to recover"
            );
          return null;
        }

        const decipher = createDecipheriv(ENCRYPTION_ALGORITHM, key, iv);
        decipher.setAuthTag(authTag);
        const plaintext = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
        return plaintext.toString("utf8");
      } catch {
        if (this.throwOnInvalidDocument)
          throw new Error(
            "Invalid encrypted credential document; reset the store explicitly to recover"
          );
        return null;
      }
    } catch (error) {
      failed = true;
      throw error;
    } finally {
      if (!this.fs)
        await fs.destroy().catch((error) => {
          if (!failed) throw error;
        });
    }
  }

  async withLock<T>(operation: () => Promise<T>, options: SecretStoreLockOptions = {}): Promise<T> {
    options = { ...options, signal: options.signal, timeoutMs: options.timeoutMs };
    const fs = this.fs ?? (await openRealFuseFileSystem("/"));
    let failed = false;
    try {
      await this.assertCredentialPathHasNoSymbolicLinks(fs, `${this.filePath}.lock`);
      return await withSecretStoreFileLock(fs, `${this.filePath}.lock`, operation, options);
    } catch (error) {
      failed = true;
      throw error;
    } finally {
      if (!this.fs)
        await fs.destroy().catch((error) => {
          if (!failed) throw error;
        });
    }
  }

  async set(value: string): Promise<void> {
    const fs = this.fs ?? (await openRealFuseFileSystem("/"));
    let failed = false;
    try {
      await this.assertCredentialPathHasNoSymbolicLinks(fs, this.filePath);
      const key = await this.getEncryptionKey();
      const iv = this.getRandomBytes(ENCRYPTION_IV_BYTES);
      const cipher = createCipheriv(ENCRYPTION_ALGORITHM, key, iv);
      const ciphertext = Buffer.concat([cipher.update(value, "utf8"), cipher.final()]);
      const authTag = cipher.getAuthTag();

      const document: EncryptedDocument = {
        version: ENCRYPTION_VERSION,
        iv: iv.toString("base64"),
        authTag: authTag.toString("base64"),
        ciphertext: ciphertext.toString("base64")
      };

      await mkdirFusePath(fs, path.dirname(this.filePath), { recursive: true });
      await this.assertCredentialPathHasNoSymbolicLinks(fs, this.filePath);
      const temporaryPath = `${this.filePath}.${process.pid}.${randomUUID()}.tmp`;
      let temporaryCreated = false;

      try {
        await this.assertCredentialPathHasNoSymbolicLinks(fs, temporaryPath);
        await writeFuseFile(fs, temporaryPath, new TextEncoder().encode(JSON.stringify(document)), {
          flag: "wx",
          mode: ENCRYPTION_FILE_MODE
        });
        temporaryCreated = true;
        await setattrFusePath(fs, temporaryPath, { mode: ENCRYPTION_FILE_MODE });
        await renameFusePath(fs, temporaryPath, this.filePath);
      } catch (error) {
        if (temporaryCreated || !isAlreadyExistsError(error)) {
          await removeIfPresent(fs, temporaryPath).catch(() => undefined);
        }
        throw error;
      }
    } catch (error) {
      failed = true;
      throw error;
    } finally {
      if (!this.fs)
        await fs.destroy().catch((error) => {
          if (!failed) throw error;
        });
    }
  }

  async delete(): Promise<void> {
    const fs = this.fs ?? (await openRealFuseFileSystem("/"));
    let failed = false;
    try {
      await this.assertCredentialPathHasNoSymbolicLinks(fs, this.filePath);
      try {
        await removeFusePath(fs, this.filePath);
      } catch (error) {
        if (!isNotFoundError(error)) {
          throw error;
        }
      }
    } catch (error) {
      failed = true;
      throw error;
    } finally {
      if (!this.fs)
        await fs.destroy().catch((error) => {
          if (!failed) throw error;
        });
    }
  }

  private async assertCredentialPathHasNoSymbolicLinks(
    fs: FuseFileSystem,
    targetPath: string
  ): Promise<void> {
    const resolvedPath = path.resolve(targetPath);
    const protectedPaths = getProtectedCredentialPaths(
      resolvedPath,
      this.symbolicLinkCheckStartPath
    );

    for (const currentPath of protectedPaths) {
      try {
        const stats = await statFusePath(fs, currentPath, { followFinal: false });
        if (stats.type === "symlink") {
          throw new Error(
            `Refusing to use encrypted credential path through symbolic link: ${currentPath}`
          );
        }
      } catch (error) {
        if (isNotFoundError(error)) {
          return;
        }
        throw error;
      }
    }
  }

  private getEncryptionKey(): Promise<Buffer> {
    if (!this.keyPromise) {
      const retryableKeyPromise = deriveEncryptionKey(this.getMachineIdentity, this.salt).catch(
        (error) => {
          if (this.keyPromise === retryableKeyPromise) {
            this.keyPromise = null;
          }
          throw error;
        }
      );
      this.keyPromise = retryableKeyPromise;
    }
    return this.keyPromise;
  }
}

function resolveDefaultDirectoryCheckStart(
  homeDirectory: string,
  defaultDirectory: string
): string {
  const [firstSegment] = defaultDirectory.split(/[\\/]+/).filter(Boolean);
  return path.resolve(homeDirectory, firstSegment ?? ".");
}

function getProtectedCredentialPaths(
  resolvedPath: string,
  symbolicLinkCheckStartPath: string | null
): string[] {
  if (symbolicLinkCheckStartPath === null) {
    return getExplicitProtectedCredentialPaths(resolvedPath);
  }

  const resolvedStartPath = path.resolve(symbolicLinkCheckStartPath);
  if (!isPathInsideOrEqual(resolvedPath, resolvedStartPath)) {
    return [path.dirname(resolvedPath), resolvedPath];
  }

  const protectedPaths = [resolvedStartPath];
  let currentPath = resolvedStartPath;
  for (const segment of path
    .relative(resolvedStartPath, resolvedPath)
    .split(path.sep)
    .filter(Boolean)) {
    currentPath = path.join(currentPath, segment);
    protectedPaths.push(currentPath);
  }
  return protectedPaths;
}

function assertSafeDefaultDirectory(defaultDirectory: string): void {
  if (path.isAbsolute(defaultDirectory) || path.win32.isAbsolute(defaultDirectory)) {
    throw new Error("defaultDirectory must be a relative path inside the home directory");
  }

  for (const segment of splitPathSegments(defaultDirectory)) {
    if (segment === "..") {
      throw new Error("defaultDirectory must be a relative path inside the home directory");
    }
  }
}

function assertSafeDefaultFileName(defaultFileName: string): void {
  if (
    defaultFileName.trim().length === 0 ||
    defaultFileName === "." ||
    defaultFileName === ".." ||
    splitPathSegments(defaultFileName).length !== 1
  ) {
    throw new Error("defaultFileName must be a file name without path separators");
  }
}

function splitPathSegments(value: string): string[] {
  return value
    .split("/")
    .flatMap((segment) => segment.split("\\"))
    .filter((segment) => segment.length > 0);
}

function getExplicitProtectedCredentialPaths(resolvedPath: string): string[] {
  const parsed = path.parse(resolvedPath);
  const segments = resolvedPath
    .slice(parsed.root.length)
    .split(path.sep)
    .filter((segment) => segment.length > 0);
  if (segments.length <= 1) {
    return [resolvedPath];
  }

  const protectedPaths: string[] = [];
  let currentPath = parsed.root;
  for (const [index, segment] of segments.entries()) {
    currentPath = path.join(currentPath, segment);
    if (index === 0) {
      continue;
    }
    protectedPaths.push(currentPath);
  }
  return protectedPaths;
}

function isPathInsideOrEqual(childPath: string, parentPath: string): boolean {
  const relativePath = path.relative(parentPath, childPath);
  return relativePath === "" || (!relativePath.startsWith("..") && !path.isAbsolute(relativePath));
}

async function removeIfPresent(fileSystem: FuseFileSystem, filePath: string): Promise<void> {
  try {
    await removeFusePath(fileSystem, filePath);
  } catch (error) {
    if (!isNotFoundError(error)) {
      throw error;
    }
  }
}

function defaultMachineIdentity(): MachineIdentity {
  return {
    hostname: hostname(),
    username: userInfo().username
  };
}

async function deriveEncryptionKey(
  getMachineIdentity: () => MachineIdentity | Promise<MachineIdentity>,
  salt: string
): Promise<Buffer> {
  const machineIdentity = await getMachineIdentity();
  const secret = `${machineIdentity.hostname}:${machineIdentity.username}`;
  const cacheKey = JSON.stringify([machineIdentity.hostname, machineIdentity.username, salt]);

  const cached = derivedKeyCache.get(cacheKey);
  if (cached) {
    return cached;
  }

  const keyPromise = new Promise<Buffer>((resolve, reject) => {
    scrypt(secret, salt, ENCRYPTION_KEY_BYTES, (error, derivedKey) => {
      if (error) {
        reject(error);
        return;
      }
      resolve(Buffer.from(derivedKey));
    });
  });

  derivedKeyCache.set(cacheKey, keyPromise);
  return keyPromise.catch((error) => {
    if (derivedKeyCache.get(cacheKey) === keyPromise) {
      derivedKeyCache.delete(cacheKey);
    }
    throw error;
  });
}

function parseEncryptedDocument(raw: string): EncryptedDocument | null {
  try {
    const parsed = JSON.parse(raw);
    if (!isRecord(parsed)) {
      return null;
    }
    const version = getOwnEntry(parsed, "version");
    const iv = getOwnEntry(parsed, "iv");
    const authTag = getOwnEntry(parsed, "authTag");
    const ciphertext = getOwnEntry(parsed, "ciphertext");
    if (version !== ENCRYPTION_VERSION) {
      return null;
    }
    if (typeof iv !== "string" || typeof authTag !== "string" || typeof ciphertext !== "string") {
      return null;
    }
    return {
      version,
      iv,
      authTag,
      ciphertext
    };
  } catch {
    return null;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === "object" && !Array.isArray(value));
}

function getOwnEntry(record: Record<string, unknown>, key: string): unknown {
  return Object.prototype.hasOwnProperty.call(record, key) ? record[key] : undefined;
}

function isNotFoundError(error: unknown): error is NodeJS.ErrnoException {
  return hasOwnErrorCode(error, "ENOENT");
}

function isAlreadyExistsError(error: unknown): error is NodeJS.ErrnoException {
  return hasOwnErrorCode(error, "EEXIST");
}
