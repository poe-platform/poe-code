import assert from "node:assert/strict";
import test from "node:test";
import { createFetchTransport } from "./fetch-transport.js";

test("injected Fetch distinguishes omitted credentials from included credentials", async () => {
  const credentials: RequestCredentials[] = [];
  const fetch: typeof globalThis.fetch = async (input, init) => {
    assert.ok(input instanceof Request);
    credentials.push(init?.credentials ?? input.credentials);
    return new Response(null, { status: 204 });
  };
  await fetch(new Request("https://example.test/", { credentials: "include" }));
  const response = await createFetchTransport({ fetch })({
    url: "https://example.test/", method: "GET", headers: [], signal: new AbortController().signal,
  });
  await response.dispose();
  assert.deepEqual(credentials, ["include", "omit"]);
});
