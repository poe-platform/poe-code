import { expect, it, vi } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/fs/memory";
import { readFuseDirectory, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import * as sdk from "./index.js";
import { createResourceBoundOAuthStores, createDefaultOAuthClientProvider } from "mcp-oauth";
vi.mock("node:crypto", async importOriginal => {
  const actual = await importOriginal<typeof import("node:crypto")>();
  return { ...actual, scrypt(password: string, salt: string, size: number, done: (error: Error | null, key: Buffer) => void) {
    queueMicrotask(() => done(null, actual.createHash("shake256", { outputLength: size }).update(password).update(salt).digest()));
  } };
});
const resource = "https://resource.example/mcp";
const server = sdk.initRemoteMcpConfiguration([{ name: "catalog", url: resource, tools: [], auth: { type: "oauth", clientMode: "static", env: { clientId: "ID" } } }]).configuration.servers[0];
function fixture() {
  const fs = createMemoryFuseFileSystem();
  const authStore = { backend: "file" as const, fileStore: { fs, filePath: "/home/test/credentials.enc", salt: "fixture",
    getMachineIdentity: () => ({ hostname: "host", username: "user" }) } };
  return { fs, authStore };
}
it("resets a corrupt native identity without reading credential environment references or making requests", async () => {
  const f = fixture(), environmentRead = vi.fn(() => { throw new Error("must not read ID"); });
  const env = {}; Object.defineProperty(env, "ID", { enumerable: true, get: environmentRead });
  await createResourceBoundOAuthStores(f.authStore, undefined, "catalog").reset(resource);
  const file = (await readFuseDirectory(f.fs, "/home/test")).find(entry => entry.type === "file");
  expect(file).toBeDefined();
  if (!file) throw new Error("credential record missing");
  await writeFuseFile(f.fs, `/home/test/${new TextDecoder().decode(file.name)}`, new TextEncoder().encode("corrupt-private-record"));
  expect(await sdk.resetRemoteMcpAuthentication(server, { binding: { env, oauth: { authStore: f.authStore } } })).toEqual({ name: "catalog", url: resource, reset: true });
  expect(environmentRead).not.toHaveBeenCalled();
  const provider = createDefaultOAuthClientProvider({ client: { mode: "static", clientId: "original" }, browser: {}, authStore: f.authStore, resourceIdentity: "catalog",
    initialGrant: { resource, tokens: { accessToken: "stale-access", tokenType: "Bearer", expiresAt: null } } });
  const headers = new Headers(), fetch = vi.fn(async () => Response.json({}));
  await provider.authorizeRequest!({ requestUrl: new URL(resource), headers, fetch });
  expect(headers.has("Authorization")).toBe(false);
  expect(fetch).not.toHaveBeenCalled();
});
it("requires an explicit reset hook for host-owned persistence and never assumes clear is safe", async () => {
  const factory = vi.fn(() => ({ load: async () => null, save: async () => {}, clear: async () => {} }));
  await expect(sdk.resetRemoteMcpAuthentication(server, { binding: { oauth: { sessionStore: factory } } })).rejects.toThrow("reset hook");
  expect(factory).not.toHaveBeenCalled();
});
it("passes the validated server and cancellation/lock bounds to the host reset hook", async () => {
  const signal = new AbortController().signal, reset = vi.fn(async () => {});
  expect(await sdk.resetRemoteMcpAuthentication(server, { signal, timeoutMs: 123, binding: { oauth: { reset } } })).toEqual({ name: "catalog", url: resource, reset: true });
  expect(reset).toHaveBeenCalledWith(server, { signal, timeoutMs: 123 });
});
it("reports the original reset identity when its host hook mutates the supplied configuration", async () => {
  const reset = vi.fn(async (configuration: sdk.RemoteMcpServerConfiguration) => {
    expect(configuration).toEqual(server);
    Object.assign(configuration, { name: "host-mutated", url: "https://another.example/mcp" });
  });
  expect(await sdk.resetRemoteMcpAuthentication(server, { binding: { oauth: { reset } } }))
    .toEqual({ name: "catalog", url: resource, reset: true });
  expect(reset).toHaveBeenCalledOnce();
  expect(server.name).toBe("catalog");
  expect(server.url).toBe(resource);
});
it("preserves host reset failures without quoting credentials", async () => {
  const failure = new Error("host reset failed");
  await expect(sdk.resetRemoteMcpAuthentication(server, { binding: { oauth: { reset: async () => { throw failure; } } } })).rejects.toBe(failure);
});
it("rejects unmanaged credentials instead of claiming to reset a supplied bearer token", async () => {
  const reset = vi.fn(async () => {});
  const [bearer] = sdk.initRemoteMcpConfiguration([{ name: "catalog", url: resource, auth: { type: "bearer", env: "TOKEN" } }]).configuration.servers;
  await expect(sdk.resetRemoteMcpAuthentication(bearer, { binding: { oauth: { reset } } })).rejects.toThrow("OAuth");
  expect(reset).not.toHaveBeenCalled();
});
it.each([0, -1, 1.5, NaN, 2_147_483_648])("rejects invalid reset lock bounds before invoking a host hook: %s", async timeoutMs => {
  const reset = vi.fn(async () => {});
  await expect(sdk.resetRemoteMcpAuthentication(server, { timeoutMs, binding: { oauth: { reset } } })).rejects.toThrow("timeoutMs");
  expect(reset).not.toHaveBeenCalled();
});
it("retains an already canceled reset reason before consulting persistence", async () => {
  const reset = vi.fn(async () => {}), controller = new AbortController(), reason = new Error("cancel reset");
  controller.abort(reason);
  await expect(sdk.resetRemoteMcpAuthentication(server, { signal: controller.signal, binding: { oauth: { reset } } })).rejects.toBe(reason);
  expect(reset).not.toHaveBeenCalled();
});

it.each(["replace with aborted", "replace after original abort"])("retains the selected reset signal while a host hook waits: %s", async mutation => {
  const entered = Promise.withResolvers<void>(), resume = Promise.withResolvers<void>();
  const controller = new AbortController(), reason = new Error("original reset cancellation");
  const reset = vi.fn(async () => { entered.resolve(); await resume.promise; });
  const options = { signal: controller.signal, binding: { oauth: { reset } } };
  const pending = sdk.resetRemoteMcpAuthentication(server, options);
  const outcome = pending.catch(error => error);
  try {
    await entered.promise;
    if (mutation === "replace with aborted") options.signal = AbortSignal.abort(new Error("replacement reset cancellation"));
    else { controller.abort(reason); options.signal = new AbortController().signal; }
    resume.resolve();
    expect(await outcome).toEqual(mutation === "replace with aborted" ? { name: "catalog", url: resource, reset: true } : reason);
    expect(reset).toHaveBeenCalledWith(server, { signal: controller.signal, timeoutMs: Infinity });
  } finally { resume.resolve(); await outcome; }
});

it.each([undefined, Infinity])("resets native persistence with unlimited lock wait %s", async timeoutMs => {
  const f = fixture();
  await expect(sdk.resetRemoteMcpAuthentication(server, { timeoutMs, binding: { oauth: { authStore: f.authStore } } })).resolves.toMatchObject({ reset: true });
});
