import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";

test("IDNA tables load only when a long Unicode or punycode label needs stored conversion", async () => {
  let loads = 0;
  const controller = new AbortController(), reason = new Error("cancel first IDNA load");
  const hooks = registerHooks({
    load(url, context, nextLoad) {
      if (new URL(url).pathname.endsWith("/stored-idna.ts")) { loads++; controller.abort(reason); }
      return nextLoad(url, context);
    },
  });
  try {
    const { convert } = await import("./fixtures.js");
    assert.equal(loads, 0, "importing the command must not load IDNA tables");
    for (const href of ["/local", "#part", "https://EXAMPLE.test/", "https://é.test/", "https://xn--bcher-kva/", "https://xn--/", "https://a%20b/"]) {
      const result = await convert(`<a href="${href}">link</a>`, { limits: {} });
      assert.equal(result.exitCode, 0);
      assert.equal(loads, 0, href);
    }
    await assert.rejects(
      convert(`<a href="https://${"é".repeat(300)}/">link</a>`, { limits: {} }, { signal: controller.signal }),
      error => error === reason,
    );
    assert.equal(loads, 1);
    for (const host of ["é".repeat(300), new URL(`http://${"é".repeat(300)}/`).hostname]) {
      const href = `https://${host}/`;
      const result = await convert(`<a href="${href}">link</a>`, { limits: {} });
      assert.equal(result.exitCode, 0);
      assert.equal(result.stdout, `[link](<${href}>)\n`);
      assert.equal(loads, 1, "stored IDNA is loaded once and reused");
    }
  } finally { hooks.deregister(); }
});
