import assert from "node:assert/strict";
import { test } from "node:test";
import { createObjectBackend, createOp, renderOpOutput } from "./index.js";
import type { OpBackend, OpBackendRequest } from "./types.js";

// Native 2.39.0 item table schema: ID/Title/Vault/Edited are short columns;
// Favorite/Category/Created are added by --long. The package's portable display
// contract uses UTC, with Jan 02, 2006 3:04 PM or RFC 3339 timestamps.
const item = {
  id: "item", title: "Example", vault: { id: "vault", name: "Demo" },
  favorite: true, category: "LOGIN", created_at: "2024-01-02T03:04:05Z", updated_at: "2024-02-03T16:05:06Z",
  fields: [{ id: "username", label: "username", type: "STRING", value: "alice" },
    { id: "password", label: "password", type: "CONCEALED", value: "synthetic-secret" }],
  files: [{ id: "file", name: "example.txt", size: 2, content: "private-body" }],
  privateMetadata: "not-a-display-column",
};
const backend = () => createObjectBackend({ vaults: [{ id: "vault", name: "Demo" }], items: [item] });

async function run(args: string[], supplied: OpBackend = backend(), env: Record<string, string> = {}) {
  let stdout = "", stderr = "";
  const result = await createOp({ backend: supplied }).execute({
    args, env, signal: new AbortController().signal,
    stdin: { async *[Symbol.asyncIterator]() {} },
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  });
  return { ...result, stdout, stderr };
}

function render(value: unknown, resource: string, action: string, flags: OpBackendRequest["flags"] = {}) {
  return new TextDecoder().decode(renderOpOutput(value, { resource, action, args: [], flags }));
}

test("public item list uses fixed short and long columns without item contents", async () => {
  assert.deepEqual(await run(["item", "list"]), { exitCode: 0, stderr: "",
    stdout: "ID      TITLE      VAULT    EDITED\nitem    Example    Demo     Feb 03, 2024 4:05 PM\n" });
  assert.deepEqual(await run(["item", "list", "--long", "--iso-timestamps"]), { exitCode: 0, stderr: "",
    stdout: "ID      TITLE      FAVORITE    VAULT    CATEGORY    CREATED                 EDITED\nitem    Example    true        Demo     LOGIN       2024-01-02T03:04:05Z    2024-02-03T16:05:06Z\n" });
  assert.equal((await run(["item", "list", "--long=false"])).stdout, (await run(["item", "list"])).stdout);
});

test("item details label fields, conceal secrets and never serialize attachment contents", async () => {
  const result = await run(["item", "get", "item", "--iso-timestamps"]);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.ok(result.stdout.startsWith("ID:          item\nTitle:       Example\n"));
  assert.ok(result.stdout.includes("Created:     2024-01-02T03:04:05Z\n"));
  assert.ok(result.stdout.includes("Updated:     2024-02-03T16:05:06Z\n"));
  assert.ok(result.stdout.includes("username:    alice\n"));
  assert.ok(result.stdout.includes("password:    (use 'op item get --reveal' to reveal)\n"));
  assert.ok(result.stdout.includes("example.txt"));
  for (const privateValue of ["synthetic-secret", "private-body", "not-a-display-column", '"fields"']) assert.ok(!result.stdout.includes(privateValue));
  assert.ok((await run(["item", "get", "item", "--reveal"])).stdout.includes("synthetic-secret"));
});

test("ISO environment toggle changes human timestamps, JSON retains backend metadata", async () => {
  const iso = await run(["item", "list"], backend(), { OP_ISO_TIMESTAMPS: "true" });
  assert.ok(iso.stdout.endsWith("2024-02-03T16:05:06Z\n"));
  const human = await run(["item", "list", "--iso-timestamps=false"], backend(), { OP_ISO_TIMESTAMPS: "true" });
  assert.ok(human.stdout.endsWith("Feb 03, 2024 4:05 PM\n"));
  const result = await run(["item", "list", "--format=json", "--long", "--iso-timestamps"]);
  assert.equal(result.exitCode, 0, result.stderr);
  const [json] = JSON.parse(result.stdout);
  assert.equal(json.created_at, item.created_at);
  assert.equal(json.privateMetadata, item.privateMetadata);
  assert.equal(json.fields[1].value, "synthetic-secret");
  assert.deepEqual(json.files, [{ id: "file", name: "example.txt", size: 2 }]);
  assert.deepEqual(await run(["item", "get", "item", "--fields=username"]), { exitCode: 0, stderr: "", stdout: "alice\n" });
});

test("vault and account tables select command columns in a stable order", () => {
  assert.equal(render([{ description: "extra", name: "Demo", id: "vault" }], "vault", "list"), "ID       NAME\nvault    Demo\n");
  assert.equal(render([{ id: "account", email: "demo@example.com", url: "example.1password.com", user_uuid: "user", token: "private" }], "account", "list"),
    "URL                      EMAIL               USER ID\nexample.1password.com    demo@example.com    user\n");
  assert.equal(render([], "item", "list"), "");
});

test("templates remain usable JSON and template lists print one name per line", () => {
  const template = { title: "", category: "LOGIN", fields: [] };
  assert.deepEqual(JSON.parse(render(template, "item template", "get")), template);
  assert.equal(render(["Login", "Password"], "item template", "list"), "Login\nPassword\n");
});

test("unknown host result shapes use JSON rather than property-derived tables", () => {
  const value = [{ custom: { nested: 1 } }];
  assert.deepEqual(JSON.parse(render(value, "custom", "list")), value);
});

test("object backend rejects unsupported host flags before mutation, and permits disabled toggles", async () => {
  for (const flag of ["--config=synthetic-private-path", "--cache", "--debug"]) {
    const store = backend(), before = store.snapshot();
    const result = await run(["vault", "create", "Unwanted", flag], store);
    assert.equal(result.exitCode, 1);
    assert.equal(result.stdout, "");
    assert.equal(result.stderr, `op: ${flag.split("=")[0]} is not supported by the object backend\n`);
    assert.deepEqual(store.snapshot(), before);
  }
  assert.equal((await run(["vault", "list", "--cache=false", "--debug=false"])).exitCode, 0);
  assert.equal((await run(["vault", "list"], backend(), { OP_CACHE: "true" })).exitCode, 1);
});

test("custom backends still receive host flags unchanged", async () => {
  let received: OpBackendRequest["flags"] | undefined;
  const result = await run(["vault", "list", "--config=virtual-config", "--cache", "--debug"], {
    async execute(request) { received = request.flags; return [{ id: "vault", name: "Demo" }]; },
  });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(received, { config: "virtual-config", cache: true, debug: true });
});
