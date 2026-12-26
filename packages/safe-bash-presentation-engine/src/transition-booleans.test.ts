import { createHash } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createMemoryFuseFileSystem, readFuseDirectory } from "@poe-code/safe-fs";
import { createPresentation } from "./creation.js";
import { readPackage } from "./package-reader.js";
import { writePackageArchive } from "./package-writer.js";
import { openRetainedTransitions } from "./retained-transitions.js";
import { mutateTransitions, readTransitions } from "./transitions.js";
import { resourceContext } from "./resource-limits.js";
import { parseXmlPart } from "./xml.js";

const context = resourceContext({});
const selection = {
  kind: "slide" as const,
  position: { coordinateSystem: "one-based" as const, value: 1 }
};

beforeAll(() => {
  const timer = globalThis.setTimeout;
  vi.spyOn(globalThis, "setTimeout").mockImplementation(((cb: () => void, delay?: number) =>
    delay === 0 ? setImmediate(cb) : timer(cb, delay)) as typeof setTimeout);
});
afterAll(() => vi.restoreAllMocks());

async function retained(input: Uint8Array) {
  const fs = createMemoryFuseFileSystem(), reader = await readPackage(input, context);
  const archive = {
    async *parts() { yield* reader.names; },
    async has(part: string) { return reader.has(part); },
    async byteLength(part: string) { return reader.get(part).length; },
    async *read(part: string) {
      const bytes = reader.get(part);
      for (let at = 0; at < bytes.length; at += 7) yield bytes.subarray(at, at + 7);
    }
  };
  let result: Awaited<ReturnType<typeof openRetainedTransitions>> | undefined;
  try {
    result = await openRetainedTransitions(
      archive, createHash("sha256").update(input).digest("hex"), { selection },
      { ...context, workingStorage: { fs, directory: "/", cacheBytes: 16384 } }
    );
    const records = [];
    for await (const record of result.records()) records.push(record);
    return records;
  } finally {
    try {
      await result?.close();
      expect(await readFuseDirectory(fs, "/")).toEqual([]);
    } finally {
      await fs.destroy();
    }
  }
}

for (const dialect of ["transitional", "strict"] as const) describe(`${dialect} transition booleans`, () => {
  let base: Awaited<ReturnType<typeof readPackage>>;
  beforeAll(async () => {
    base = await readPackage(await createPresentation({ dialect, slides: [{}] }, context), context);
  });
  async function fixture(attribute: "advClick" | "thruBlk", value: string) {
    const part = "/ppt/slides/slide1.xml", doc = parseXmlPart(base.get(part), context.xmlLimits);
    const ns = doc.root.name.namespace;
    const effect = `<p:fade${attribute === "thruBlk" ? ` thruBlk="${value}"` : ""}/>`;
    const markup = `<p:transition xmlns:p="${ns}"${attribute === "advClick" ? ` advClick="${value}"` : ""}>${effect}</p:transition>`;
    const updated = doc.spliceChildren(doc.root, doc.root.children.length, 0, [markup]).bytes();
    return writePackageArchive(base.names.map(name => ({
      name: name.slice(1), bytes: name === part ? updated : base.get(name)
    })), context, { compression: "store" });
  }

  for (const attribute of ["advClick", "thruBlk"] as const) {
    it.each([
      ["false", false], ["0", false], ["true", true], ["1", true],
      [" false ", false], [" 0 ", false], [" true ", true], [" 1 ", true],
      ["&#x9;false&#xA;&#xD;", false], ["&#xD;0&#x9;&#xA;", false],
      ["&#xA;true&#xD;&#x9;", true], ["&#x9;1&#xD;&#xA;", true]
    ] as const)(`${attribute} accepts XML Boolean %s`, async (value, boolean) => {
      const input = await fixture(attribute, value);
      const supported = attribute === "advClick" || !boolean;
      const expected = { kind: supported ? "fade" : "unsupported", advanceOnClick: attribute === "advClick" ? boolean : true };
      expect((await readTransitions(input, { selection }, context))[0]).toMatchObject(expected);
      expect((await retained(input))[0]).toMatchObject(expected);
      const edit = mutateTransitions(input, "set", { selection, advanceAfter: 1500 }, context);
      if (!supported) {
        await expect(edit).rejects.toMatchObject({ code: "unsupported-edit" });
        return;
      }
      const result = await edit;
      expect((await readTransitions(result.bytes, { selection }, context))[0]).toMatchObject({ ...expected, advanceAfter: 1500 });
      expect((await retained(result.bytes))[0]).toMatchObject({ ...expected, advanceAfter: 1500 });
    });

    it.each(["FALSE", "True", "&#xA0;false&#xA0;", "&#x2003;0&#x2003;", "fal se", "fa&#x9;lse", "", " &#xA;&#xD;", "00"])(
      `${attribute} rejects non-Boolean %s`, async value => {
        const input = await fixture(attribute, value);
        if (attribute === "advClick") {
          await expect(readTransitions(input, { selection }, context)).rejects.toMatchObject({ code: "invalid-xml" });
          await expect(retained(input)).rejects.toMatchObject({ code: "invalid-xml" });
        } else {
          expect((await readTransitions(input, { selection }, context))[0]?.kind).toBe("unsupported");
          expect((await retained(input))[0]?.kind).toBe("unsupported");
        }
        await expect(mutateTransitions(input, "set", { selection, advanceAfter: 1500 }, context))
          .rejects.toMatchObject({ code: attribute === "advClick" ? "invalid-xml" : "unsupported-edit" });
      }
    );
  }
});
