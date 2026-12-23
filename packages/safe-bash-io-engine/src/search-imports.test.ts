import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";

test("search requirements load without calendar or byte-codec runtimes", async () => {
  const hooks = registerHooks({
    resolve(specifier, context, nextResolve) {
      for (const name of ["safe-bash-calendar-engine", "safe-bash-byte-codec-engine", "moment-timezone"]) {
        assert.ok(specifier !== name && !specifier.startsWith(name + "/"), `Search loaded ${specifier}`);
      }
      return nextResolve(specifier, context);
    },
  });
  try {
    const search = await import("./commands/search/requirements.js");
    assert.equal(typeof search.requiredFileInput, "function");
    assert.ok(search.searchRequirements.some(requirement => requirement.id === "pattern-file"));
  } finally {
    hooks.deregister();
  }
});
