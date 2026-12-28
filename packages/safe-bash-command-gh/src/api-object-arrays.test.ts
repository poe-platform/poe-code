import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { createGhCommand } from "./index.js";

for (const flag of ["-f", "-F"]) {
  const cases: { name: string; fields: string[]; expected: unknown }[] = [
    { name: "flat fields", fields: ["name=one", "value=1"],
      expected: { name: "one", value: flag === "-F" ? 1 : "1" } },
    { name: "nested maps", fields: ["user[profile][name]=Ada", "user[profile][role]=admin"],
      expected: { user: { profile: { name: "Ada", role: "admin" } } } },
    { name: "scalar arrays", fields: ["labels[]=a", "labels[]=b"], expected: { labels: ["a", "b"] } },
    { name: "empty arrays", fields: ["labels[]"], expected: { labels: [] } },
    { name: "one array object", fields: ["rows[][name]=one"], expected: { rows: [{ name: "one" }] } },
    { name: "sibling fields", fields: ["rows[][name]=one", "rows[][value]=1"],
      expected: { rows: [{ name: "one", value: flag === "-F" ? 1 : "1" }] } },
    { name: "repeated scalar keys", fields: ["rows[][name]=one", "rows[][value]=1", "rows[][name]=two", "rows[][value]=2"],
      expected: { rows: [{ name: "one", value: flag === "-F" ? 1 : "1" }, { name: "two", value: flag === "-F" ? 2 : "2" }] } },
    { name: "array fields in an object", fields: ["rows[][values][]=a", "rows[][values][]=b"],
      expected: { rows: [{ values: ["a", "b"] }] } },
    { name: "documented property payload", fields: ["properties[][property_name]=environment", "properties[][default_value]=production", "properties[][allowed_values][]=staging", "properties[][allowed_values][]=production"],
      expected: { properties: [{ property_name: "environment", default_value: "production", allowed_values: ["staging", "production"] }] } },
    { name: "empty array in an object", fields: ["rows[][name]=one", "rows[][values][]", "rows[][values][]=a"],
      expected: { rows: [{ name: "one", values: ["a"] }] } },
    { name: "object arrays inside maps", fields: ["data[rows][][name]=one", "data[rows][][value]=a"],
      expected: { data: { rows: [{ name: "one", value: "a" }] } } },
    { name: "nested object arrays", fields: ["groups[][rows][][name]=one", "groups[][rows][][value]=a", "groups[][rows][][name]=two"],
      expected: { groups: [{ rows: [{ name: "one", value: "a" }, { name: "two" }] }] } },
    { name: "existing map starts another object", fields: ["rows[][profile][name]=one", "rows[][profile][name]=two"],
      expected: { rows: [{ profile: { name: "one" } }, { profile: { name: "two" } }] } },
    { name: "inherited field names", fields: ["rows[][constructor]=one", "rows[][toString]=two", "rows[][constructor]=three"],
      expected: { rows: [{ constructor: "one", toString: "two" }, { constructor: "three" }] } },
  ];
  for (const { name, fields, expected } of cases) {
    test(`API ${flag} constructs ${name}`, async () => {
      const fs = createMemoryFuseFileSystem();
      const bodies: unknown[] = [];
      let stderr = "";
      const command = createGhCommand({ http: async request => {
        assert.equal(request.method, "POST");
        bodies.push(JSON.parse(new TextDecoder().decode(request.body)));
        return { status: 200, headers: {}, body: new TextEncoder().encode("{}") };
      } });
      try {
        const result = await command.execute({
          command: "gh", args: ["api", "probe", ...fields.flatMap(field => [flag, field])],
          cwd: "/", env: {}, fs, signal: new AbortController().signal,
          stdin: (async function* () {})(), stdout: { async write() {} },
          stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
        });
        assert.equal(result.exitCode, 0, stderr);
        assert.deepEqual(bodies, [expected]);
      } finally {
        await fs.destroy();
      }
    });
  }
}
