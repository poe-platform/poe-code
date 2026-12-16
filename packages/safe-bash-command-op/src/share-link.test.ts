import assert from "node:assert/strict";
import { test } from "node:test";
import { createObjectBackend } from "./backend.js";
import { createOpCommand, renderOpOutput, type OpCommandContext } from "./cli.js";
import type { OpBackendRequest } from "./types.js";

const link = "https://start.1password.com/open/i?a=account&v=vault&i=item";
const context = { signal: new AbortController().signal };
const seed = {
  accounts: [{ id: "account" }],
  vaults: [{ id: "vault", name: "Private", account: "account" }],
  items: [{ id: "item", title: "Example", vault: "vault", fields: [{ id: "username", label: "username", value: "alice" }] }],
};
const request = (selector: string, flags: OpBackendRequest["flags"] = {}): OpBackendRequest => ({ resource: "item", action: "get", args: [selector], flags });

// Documented item get contract: --share-link returns a link; a link is an item selector.
// https://developer.1password.com/docs/cli/reference/management-commands/item/#item-get
test("item links round trip through direct and bound reads without changing stored data", async () => {
  const backend = createObjectBackend(seed);
  const before = backend.snapshot();
  assert.equal(await backend.execute(request("Example", { "share-link": true }), context), link);
  const ordinary = await backend.execute(request("item"), context);
  assert.deepEqual(await backend.execute(request(link), context), ordinary);
  const operation = request(link, { fields: ["username"] });
  const binding = await backend.prepareBinding([operation], context);
  assert.deepEqual(await backend.execute(operation, { ...context, binding: binding.handle }), [{ id: "username", label: "username", value: "alice", reference: "op://vault/item/username" }]);
  assert.deepEqual(backend.snapshot(), before);
});

test("item links cannot escape account, vault or archive restrictions", async () => {
  const backend = createObjectBackend(seed);
  for (const invalid of [link.replace("a=account", "a=other"), link.replace("v=vault", "v=other"), link.replace("https:", "http:"), link + "&i=other"]) {
    await assert.rejects(backend.execute(request(invalid), context));
    await assert.rejects(backend.prepareBinding([request(invalid)], context));
  }
  const archived = createObjectBackend({ ...seed, items: [{ ...seed.items[0]!, state: "ARCHIVED" }] });
  await assert.rejects(archived.execute(request(link), context));
  await assert.rejects(archived.prepareBinding([request(link)], context));
  assert.equal((await archived.execute(request(link, { "include-archive": true }), context) as { id: string }).id, "item");
  const unowned = createObjectBackend({ vaults: [{ id: "vault", name: "Private" }], items: seed.items });
  await assert.rejects(unowned.execute(request("item", { "share-link": true }), context));
  assert.deepEqual(backend.snapshot(), createObjectBackend(seed).snapshot());
});

test("public CLI prints share links and resolves links through its binding path", async () => {
  const backend = createObjectBackend(seed);
  for (const [args, expected] of [
    [["item", "get", "Example", "--share-link"], link + "\n"],
    [["item", "get", link, "--fields", "username"], "alice\n"],
    [["item", "get", "Example", "--share-link=false", "--fields", "username"], "alice\n"],
  ] as const) {
    const output: Uint8Array[] = [], errors: Uint8Array[] = [];
    const cliContext: OpCommandContext = { ...context, args, env: {}, stdin: (async function* () {})(), stdout: { async write(value) { output.push(value); } }, stderr: { async write(value) { errors.push(value); } } };
    const result = await createOpCommand({ backend, authorize: () => "allow" }).execute(cliContext);
    assert.equal(result.exitCode, 0, Buffer.concat(errors).toString());
    assert.equal(Buffer.concat(output).toString(), expected);
    assert.equal(errors.length, 0);
  }
});

test("share-link output takes precedence over field and OTP projections and rejects object output", async () => {
  const backend = createObjectBackend(seed);
  const flags = { "share-link": true, fields: ["missing"], otp: true, format: "json" };
  const operation = request("Example", flags);
  const binding = await backend.prepareBinding([operation], context);
  assert.equal(binding.targets.some(target => target.kind === "field"), false);
  const value = await backend.execute(operation, { ...context, binding: binding.handle });
  assert.equal(new TextDecoder().decode(renderOpOutput(value, operation)), link + "\n");
  assert.throws(() => renderOpOutput(seed.items[0], operation));
  const batch = { ...request("-", flags), input: ["item", link] };
  const prepared = await backend.prepareBinding([batch], context);
  const values = await backend.execute(batch, { ...context, binding: prepared.handle });
  assert.deepEqual(values, [link, link]);
  assert.equal(new TextDecoder().decode(renderOpOutput(values, batch)), link + "\n" + link + "\n");
});
