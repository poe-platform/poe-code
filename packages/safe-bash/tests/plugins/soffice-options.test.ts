import assert from "node:assert/strict";
import { test } from "node:test";
import { runSofficeCli } from "../../src/commands/soffice/index.js";

test("published soffice rejects forced import options without overwriting the destination", async () => {
  const source = new TextEncoder().encode("a,b"), previous = new TextEncoder().encode("saved output");
  const files = new Map([["/source.csv", source], ["/source.txt", previous]]);
  const rejected = await runSofficeCli(["--infilter=Text (encoded):MS_1252", "--convert-to", "txt", "/source.csv"], files);
  assert.deepEqual(rejected, { exitCode: 1, stdout: "", stderr: "Error: --infilter is not supported\n" });
  assert.deepEqual(files.get("/source.txt"), previous);
  const converted = await runSofficeCli(["--convert-to", "txt", "/source.csv"], files);
  assert.equal(converted.exitCode, 0, converted.stderr);
  assert.equal(converted.stderr, "");
  assert.equal(new TextDecoder().decode(files.get("/source.txt")), "a\tb\n");
  assert.deepEqual(files.get("/source.csv"), source);
});
