import { describe, expect, it } from "vitest";
import { SQLiteHostedOAuthStorage } from "./http-sqlite.js";

const masterKey = new Uint8Array(32).fill(7);

describe("SQLite hosted OAuth storage", () => {
  it("isolates credentials and serializes async refreshes without poisoning the queue", async () => {
    const store = new SQLiteHostedOAuthStorage<number>({ filename: ":memory:", key: masterKey });
    try {
      const a = await store.resolveSubject("Cricut", "a");
      const b = await store.resolveSubject("Cricut", "b");
      expect(a).not.toBe(b);
      await store.credentials.set(a, 0);
      const failed = store.credentials.update(a, () => { throw new Error("refresh failed"); });
      const next = store.credentials.update(a, async value => value + 1);
      await expect(failed).rejects.toThrow("refresh failed");
      await expect(next).resolves.toBe(1);
      await Promise.all(Array.from({ length: 8 }, () => store.credentials.update(a, async value => value + 1)));
      expect(await store.credentials.get(a)).toBe(9);
      expect(await store.credentials.get(b)).toBeUndefined();
      expect(store.capabilities.shared).toBe(false);
      expect(store.capabilities.durable).toBe(false);
      expect((await store.signingKey()).keyId).toBe((await store.signingKey()).keyId);
    } finally { store.close(); }
  });

  it("consumes authorization codes once and revokes a refresh family on replay", async () => {
    const store = new SQLiteHostedOAuthStorage({ filename: ":memory:", key: masterKey });
    const auth = store.authorizationServer;
    const grant = { id: "grant", clientId: "client", subject: "subject", resource: "https://app/mcp", scopes: ["mcp"], createdAt: 1 };
    try {
      await auth.putGrant(grant);
      await auth.putAuthorizationCode({ ...grant, tokenHash: "code", grantId: grant.id, redirectUri: "https://client/callback", codeChallenge: "challenge", expiresAt: 100 });
      expect(await auth.takeAuthorizationCode("code")).toMatchObject({ tokenHash: "code" });
      expect(await auth.takeAuthorizationCode("code")).toBeUndefined();
      await auth.putRefreshToken({ ...grant, tokenHash: "refresh", grantId: grant.id, familyId: "family", expiresAt: 100, status: "active" });
      expect(await auth.rotateRefreshToken("refresh", "next", 2, 100)).toMatchObject({ status: "rotated" });
      expect(await auth.rotateRefreshToken("refresh", "replay", 3, 100)).toMatchObject({ status: "replay" });
      expect(await auth.rotateRefreshToken("next", "after-replay", 4, 100)).toMatchObject({ status: "invalid" });
      expect(await auth.getGrant(grant.id)).toMatchObject({ revokedAt: 3 });
    } finally { store.close(); }
  });

  it("revocation removes credentials only when the last grant is revoked", async () => {
    const store = new SQLiteHostedOAuthStorage<string>({ filename: ":memory:", key: masterKey });
    const first = { id: "one", clientId: "client", subject: "subject", resource: "https://app/mcp", scopes: ["mcp"], createdAt: 1 };
    try {
      await store.credentials.set("subject", "provider-secret");
      await store.authorizationServer.putGrant(first);
      await store.authorizationServer.putGrant({ ...first, id: "two" });
      await store.authorizationServer.revokeGrant("one", 2);
      expect(await store.credentials.get("subject")).toBe("provider-secret");
      await store.authorizationServer.revokeGrant("two", 3);
      expect(await store.credentials.get("subject")).toBeUndefined();
    } finally { store.close(); }
  });
});
