import { expect, it } from "vitest";
import { parseOptions } from "./options.js";
import { run } from "./test-support.js";

it.each(["pretty", "compact", "stream"])(
  "preserves the %s path after bare --json",
  (path) => {
    expect(parseOptions(["-p", "x", "--json", path])).toMatchObject({
      json: "pretty",
      paths: [path]
    });
  }
);

it("accepts an explicit compact format without consuming the path", () => {
  expect(parseOptions(["-p", "x", "--json=compact", "compact"])).toMatchObject({
    json: "compact",
    paths: ["compact"]
  });
});

it("searches only the directory following bare --json within its resource limits", async () => {
  const result = await run(
    ["-p", "f($X)", "--json", "compact"],
    { "/compact/a.ts": "f(a);", "/other/b.ts": "f(b);" },
    "",
    { maxDirectoryEntries: 2, maxFiles: 1, maxInputBytes: 5 }
  );
  expect(result.stderr).toBe("");
  expect(result.exitCode).toBe(0);
  const matches = JSON.parse(result.stdout);
  expect(matches).toHaveLength(1);
  expect(matches[0]).toMatchObject({ file: "compact/a.ts", text: "f(a)" });
  expect(result.stdout).toContain('\n  "text": "f(a)"');
});

it.each([
  { maxDirectoryEntries: 1 },
  { maxFiles: 1 },
  { maxInputBytes: 4 }
])("keeps enforcing %j in the selected directory", async (limits) => {
  const result = await run(
    ["-p", "f($X)", "--json", "compact"],
    { "/compact/a.ts": "f(a);", "/compact/b.ts": "f(b);" },
    "",
    limits
  );
  expect(result.exitCode).toBe(2);
  expect(result.stderr).toMatch(/limit|EFBIG/);
});
