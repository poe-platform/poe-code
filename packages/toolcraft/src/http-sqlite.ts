import { createCipheriv, createDecipheriv, createHash, createHmac, createPrivateKey, createPublicKey, generateKeyPairSync, hkdfSync, randomBytes } from "node:crypto";
import { chmodSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import type { AuthorizationServerStore, OAuthAuthorizationServerSigningKey } from "mcp-oauth-server";
import type { HostedOAuthStorage } from "./http-hosted-oauth.js";

type Grant = NonNullable<Awaited<ReturnType<AuthorizationServerStore["getGrant"]>>>;
type RefreshToken = Parameters<AuthorizationServerStore["putRefreshToken"]>[0];
type AccessToken = Parameters<AuthorizationServerStore["putAccessToken"]>[0];

/** Durable OAuth records and encrypted provider credentials for one Node process. */
export class SQLiteHostedOAuthStorage<TCredential = unknown> implements HostedOAuthStorage<TCredential> {
  readonly #database: DatabaseSync;
  readonly #key: Buffer;
  readonly #subjectKey: Buffer;
  readonly #updates = new Map<string, Promise<unknown>>();
  readonly capabilities;

  constructor(options: { filename: string; key: Uint8Array }) {
    if (options.key.byteLength !== 32) throw new Error("OAuth storage requires a 32-byte master key.");
    this.#key = Buffer.from(hkdfSync("sha256", options.key, "toolcraft-oauth-v1", "encryption", 32));
    this.#subjectKey = Buffer.from(hkdfSync("sha256", options.key, "toolcraft-oauth-v1", "subjects", 32));
    this.#database = new DatabaseSync(options.filename);
    this.#database.exec(`
      PRAGMA journal_mode=WAL;
      PRAGMA synchronous=FULL;
      PRAGMA busy_timeout=5000;
      CREATE TABLE IF NOT EXISTS oauth_records (
        kind TEXT NOT NULL, key TEXT NOT NULL, value TEXT NOT NULL,
        PRIMARY KEY (kind, key)
      ) STRICT;
    `);
    const durable = options.filename !== ":memory:" && options.filename !== "";
    if (durable) for (const filename of [options.filename, `${options.filename}-wal`, `${options.filename}-shm`]) {
      try { chmodSync(filename, 0o600); }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
    }
    this.capabilities = { durable, encryptedCredentials: true, stableKeys: durable, shared: false };
  }

  readonly authorizationServer: AuthorizationServerStore = {
    putClient: async value => { this.#put("client", value.id, value); },
    getClient: async key => this.#get("client", key),
    putAuthorizationTransaction: async value => { this.#put("transaction", value.id, value); },
    takeAuthorizationTransaction: async key => this.#take("transaction", key),
    putAuthorizationCode: async value => { this.#put("code", value.tokenHash, value); },
    takeAuthorizationCode: async key => this.#take("code", key),
    putGrant: async value => { this.#put("grant", value.id, value); },
    getGrant: async key => this.#get("grant", key),
    putAccessToken: async value => { this.#put("access", value.tokenHash, value); },
    getAccessToken: async key => this.#get("access", key),
    putRefreshToken: async value => { this.#put("refresh", value.tokenHash, value); },
    rotateRefreshToken: async (key, replacement, now, expiresAt) => this.#transaction(() => {
      const previous = this.#get<RefreshToken>("refresh", key);
      if (!previous || previous.status === "revoked" || previous.expiresAt <= now) return { status: "invalid" };
      if (previous.status === "rotated") {
        const grant = this.#revokeGrant(previous.grantId, now);
        return { status: "replay", ...(grant ? { grant } : {}) };
      }
      this.#put("refresh", key, { ...previous, status: "rotated" });
      this.#put("refresh", replacement, { ...previous, tokenHash: replacement, createdAt: now, expiresAt, status: "active" });
      return { status: "rotated", previous };
    }),
    revokeToken: async (key, now) => this.#transaction(() => {
      const refresh = this.#get<RefreshToken>("refresh", key);
      if (refresh) return this.#revokeGrant(refresh.grantId, now);
      const access = this.#get<AccessToken>("access", key);
      if (access) this.#put("access", key, { ...access, revokedAt: now });
    }),
    revokeGrant: async (key, now) => { this.#transaction(() => { this.#revokeGrant(key, now); }); }
  };

  readonly interactions: HostedOAuthStorage<TCredential>["interactions"] = {
    set: async value => { this.#put("interaction", value.id, value); },
    get: async key => this.#get("interaction", key),
    delete: async key => { this.#delete("interaction", key); }
  };

  readonly credentials: HostedOAuthStorage<TCredential>["credentials"] = {
    get: async subject => this.#decrypt<TCredential>("credential", subject),
    set: async (subject, credential) => { await this.#update(subject, () => { this.#encrypt("credential", subject, credential); }); },
    delete: async subject => { await this.#update(subject, () => { this.#delete("credential", subject); }); },
    update: async (subject, update) => this.#update(subject, async () => {
      const credential = this.#decrypt<TCredential>("credential", subject);
      if (credential === undefined) throw new Error("Provider credential is missing; reconnect required.");
      const replacement = await update(credential);
      // Revocation can run while an upstream refresh is in flight.
      if (this.#get("credential", subject) === undefined) throw new Error("Provider credential was revoked during refresh.");
      this.#encrypt("credential", subject, replacement);
      return replacement;
    })
  };

  async signingKey(): Promise<OAuthAuthorizationServerSigningKey> {
    return this.#transaction(() => {
      let key = this.#decrypt<JsonWebKey>("private-key", "signing");
      if (!key) {
        key = generateKeyPairSync("ec", { namedCurve: "prime256v1" }).privateKey.export({ format: "jwk" });
        this.#encrypt("private-key", "signing", key);
      }
      const privateKey = createPrivateKey({ key, format: "jwk" });
      const publicJwk = createPublicKey(privateKey).export({ format: "jwk" });
      return { algorithm: "ES256", privateKey, publicJwk,
        keyId: createHash("sha256").update(JSON.stringify(publicJwk)).digest("base64url") };
    });
  }

  async resolveSubject(provider: string, accountId: string): Promise<string> {
    return createHmac("sha256", this.#subjectKey).update(JSON.stringify([provider, accountId])).digest("base64url");
  }

  async healthCheck(): Promise<void> { this.#database.prepare("SELECT 1").get(); }

  async cleanup(now = Date.now()): Promise<void> {
    this.#database.prepare(`DELETE FROM oauth_records WHERE kind IN ('access', 'refresh', 'code', 'transaction', 'interaction')
      AND json_extract(value, '$.expiresAt') <= ?`).run(now);
  }

  close(): void { this.#database.close(); }

  #get<T>(kind: string, key: string): T | undefined {
    const row = this.#database.prepare("SELECT value FROM oauth_records WHERE kind=? AND key=?").get(kind, key);
    return row ? JSON.parse(row.value as string) as T : undefined;
  }

  #put(kind: string, key: string, value: unknown): void {
    this.#database.prepare("INSERT INTO oauth_records VALUES (?, ?, ?) ON CONFLICT(kind,key) DO UPDATE SET value=excluded.value").run(kind, key, JSON.stringify(value));
  }

  #delete(kind: string, key: string): void {
    this.#database.prepare("DELETE FROM oauth_records WHERE kind=? AND key=?").run(kind, key);
  }

  #take<T>(kind: string, key: string): T | undefined {
    const row = this.#database.prepare("DELETE FROM oauth_records WHERE kind=? AND key=? RETURNING value").get(kind, key);
    return row ? JSON.parse(row.value as string) as T : undefined;
  }

  #revokeGrant(id: string, now: number): Grant | undefined {
    const grant = this.#get<Grant>("grant", id);
    if (!grant) return undefined;
    this.#put("grant", id, { ...grant, revokedAt: now });
    this.#database.prepare(`UPDATE oauth_records SET value=json_set(value, '$.status', 'revoked')
      WHERE kind='refresh' AND json_extract(value, '$.grantId')=?`).run(id);
    this.#database.prepare(`UPDATE oauth_records SET value=json_set(value, '$.revokedAt', ?)
      WHERE kind='access' AND json_extract(value, '$.grantId')=?`).run(now, id);
    const active = this.#database.prepare(`SELECT 1 FROM oauth_records WHERE kind='grant'
      AND json_extract(value, '$.subject')=? AND json_extract(value, '$.revokedAt') IS NULL LIMIT 1`).get(grant.subject);
    if (!active) this.#delete("credential", grant.subject);
    return { ...grant, revokedAt: now };
  }

  #encrypt(kind: string, key: string, value: unknown): void {
    const nonce = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", this.#key, nonce);
    cipher.setAAD(Buffer.from(JSON.stringify([kind, key])));
    const ciphertext = Buffer.concat([cipher.update(JSON.stringify(value), "utf8"), cipher.final()]);
    this.#put(kind, key, { nonce: nonce.toString("base64"), tag: cipher.getAuthTag().toString("base64"), ciphertext: ciphertext.toString("base64") });
  }

  #decrypt<T>(kind: string, key: string): T | undefined {
    const value = this.#get<{ nonce: string; tag: string; ciphertext: string }>(kind, key);
    if (!value) return undefined;
    try {
      const decipher = createDecipheriv("aes-256-gcm", this.#key, Buffer.from(value.nonce, "base64"));
      decipher.setAAD(Buffer.from(JSON.stringify([kind, key])));
      decipher.setAuthTag(Buffer.from(value.tag, "base64"));
      return JSON.parse(Buffer.concat([decipher.update(Buffer.from(value.ciphertext, "base64")), decipher.final()]).toString("utf8")) as T;
    } catch { throw new Error("Stored OAuth secret could not be decrypted."); }
  }

  #transaction<T>(operation: () => T): T {
    this.#database.exec("BEGIN IMMEDIATE");
    try {
      const value = operation();
      this.#database.exec("COMMIT");
      return value;
    } catch (error) { this.#database.exec("ROLLBACK"); throw error; }
  }

  async #update<T>(subject: string, operation: () => T | Promise<T>): Promise<T> {
    const previous = this.#updates.get(subject) ?? Promise.resolve();
    const next = previous.catch(() => undefined).then(operation);
    this.#updates.set(subject, next);
    try { return await next; }
    finally { if (this.#updates.get(subject) === next) this.#updates.delete(subject); }
  }
}
