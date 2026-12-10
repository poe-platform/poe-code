import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { parseXml } from "@poe-code/safe-fs/core";
import { serializeDocument, type DocumentMode } from "./document.js";
import { XmlBudget, resolveXmlQueryLimits } from "./limits.js";
import { StoredXmlDocument } from "./stored-document.js";
import cases from "./c14n-cases.json" with { type: "json" };

// Independent canonical bytes from libxml2, shared with the paired host suite.
for (const storage of ["buffered", "stored"]) {
  for (const { name, xml, mode, expected } of cases) {
    test(`${storage} canonicalization: ${name}`, async () => {
      const signal = new AbortController().signal;
      const budget = new XmlBudget(resolveXmlQueryLimits(), signal, async () => {});
      const stored = storage === "stored"
        ? await StoredXmlDocument.parse([xml], { fs: createMemoryFuseFileSystem(), cwd: "/", env: {}, signal }, budget, 1)
        : undefined;
      try {
        let actual = "";
        for await (const part of serializeDocument(stored ?? parseXml(xml), mode as DocumentMode, budget)) actual += part;
        assert.equal(actual, expected);
      } finally {
        await stored?.close();
      }
    });
  }
}
