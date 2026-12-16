import assert from "node:assert/strict";
import { test } from "node:test";
import { createOp, createObjectBackend } from "./index.js";
import { getItemTemplate, listItemTemplates } from "./templates.js";

test("Login matches the official published JSON schema", () => {
  assert.deepEqual(getItemTemplate("Login"), {
    title: "", category: "LOGIN", fields: [
      { id: "username", type: "STRING", purpose: "USERNAME", label: "username", value: "" },
      { id: "password", type: "CONCEALED", purpose: "PASSWORD", label: "password", password_details: { strength: "TERRIBLE" }, value: "" },
      { id: "notesPlain", type: "STRING", purpose: "NOTES", label: "notesPlain", value: "" }
    ]
  });
  assert.ok(listItemTemplates().includes("Login"));
  assert.throws(() => getItemTemplate("Unknown"), { message: "Item template schema is unavailable" });
});

test("supplied schemas resolve names, IDs and categories with independent results", () => {
  const templates = [{ id: "custom", name: "Custom Server", title: "", category: "SERVER", fields: [{ id: "host", type: "STRING", value: "localhost" }] }];
  for (const selector of ["custom", "Custom Server", "server"]) {
    const template = getItemTemplate(selector, templates);
    assert.equal(template.category, "SERVER");
    assert.equal(template.fields[0]?.value, "localhost");
    template.fields[0]!.value = "changed";
  }
  assert.ok(listItemTemplates(templates).includes("Custom Server"));
  assert.equal(listItemTemplates(templates).includes("Server"), false);
  assert.equal(templates[0]?.fields[0]?.value, "localhost");
  assert.throws(() => getItemTemplate("Broken", [{ id: "Broken", category: "SERVER" }]));
  assert.throws(() => getItemTemplate("SERVER", [...templates, { ...templates[0]!, id: "second" }]));
});

// Recorded empty CLI templates: zcutlip/pyonepassword, revision
// 5a243867cdd99e2a88c8d5627ee42b9fc182a90c, pyonepassword/data/*.json.
for (const [name, category, expectedField, count] of [
  ["Login", "LOGIN", { id: "username", type: "STRING", purpose: "USERNAME", label: "username", value: "" }, 3],
  ["Password", "PASSWORD", { id: "password", type: "CONCEALED", purpose: "PASSWORD", label: "password", password_details: { strength: "TERRIBLE" }, value: "" }, 2],
  ["Server", "SERVER", { id: "url", type: "STRING", label: "URL", value: "" }, 11],
  ["SSH Key", "SSH_KEY", { id: "private_key", type: "SSHKEY", label: "private key", value: "" }, 2],
  ["Credit Card", "CREDIT_CARD", { id: "ccnum", type: "CREDIT_CARD_NUMBER", label: "number", value: "" }, 17]
] as const) {
  test(`${name} has a built-in empty schema with independent results`, async () => {
    for (const selector of [name, category, name.toLowerCase()]) {
      const template = getItemTemplate(selector);
      assert.equal(template.title, "");
      assert.equal(template.category, category);
      assert.equal(template.fields.length, count);
      assert.equal(template.sections?.some(section => section.id === "changed") ?? false, false);
      assert.deepEqual(template.fields.find(field => field.id === expectedField.id), expectedField);
      assert.ok(template.fields.every(field => field.value === ""));
      for (const field of template.fields) {
        if (field.section) assert.ok(template.sections?.some(section => section.id === field.section?.id));
      }
      template.fields[0]!.value = "changed";
      template.sections?.push({ id: "changed" });
    }
    assert.ok(listItemTemplates().includes(name));
    const backend = createObjectBackend();
    const before = backend.snapshot();
    let output = "";
    let errors = "";
    const result = await createOp({ backend }).execute({
      args: ["item", "template", "get", name, "--format=json"], env: {}, stdin: (async function* () {})(), signal: new AbortController().signal,
      stdout: { async write(bytes) { output += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { errors += new TextDecoder().decode(bytes); } }
    });
    assert.equal(result.exitCode, 0, errors);
    assert.equal(errors, "");
    assert.deepEqual(JSON.parse(output), getItemTemplate(name));
    assert.deepEqual(backend.snapshot(), before);
  });
}
