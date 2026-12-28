import { expect, it, vi } from "vitest";
import { createDocumentArchive } from "./create.js";
import { readDocumentArchive } from "./admission.js";
import { writeDocumentArchive } from "./document-write.js";
import { publishDocumentArchive, publishDocumentBytes, type PublicationContext } from "./publication.js";

const context: PublicationContext = {
  signal: new AbortController().signal,
  encoding: { order: "input", compression: "store" }
};

it("snapshots public bytes after capturing context and before the first suspension", async () => {
  const input = Uint8Array.of(1, 2, 3), output: Uint8Array[] = [];
  const options = { output: "-" };
  const pending = publishDocumentBytes(input, options, {
    ...context,
    get stdout() {
      input[0] = 4;
      return { async write(bytes: Uint8Array) { output.push(bytes); } };
    }
  });
  input.fill(9); options.output = "/changed";
  const result = await pending;
  expect(output).toEqual([Uint8Array.of(4, 2, 3)]);
  expect(output[0]!.buffer).not.toBe(input.buffer);
  expect(result.published).toEqual([{ path: "-", bytes: 3 }]);
});

it.each([false, true])("owns archive publication across awaits, including original bytes %s", async original => {
  const archive = await createDocumentArchive({}, context);
  const chunks: Uint8Array[] = [];
  await writeDocumentArchive(archive, { async write(bytes) { chunks.push(bytes); } }, context.encoding, context);
  const encoded = new Uint8Array(Buffer.concat(chunks));
  const admitted = await readDocumentArchive(encoded, context);
  const expected = admitted.members.map(member => ({ name: member.name, bytes: new Uint8Array(member.bytes) }));
  let output: Uint8Array | undefined;
  const pending = publishDocumentArchive(admitted, { output: "-" }, {
    ...context, stdout: { async write(bytes) { output = new Uint8Array(bytes); bytes.fill(0); } }
  }, undefined, original ? encoded : undefined);
  encoded.fill(0);
  for (const member of admitted.members) member.bytes.fill(0);
  await pending;
  expect((await readDocumentArchive(output!, context)).members.map(({ name, bytes }) => ({ name, bytes }))).toEqual(expected);
  expect(admitted.members.every(member => member.bytes.every(byte => byte === 0))).toBe(true);
});

it("isolates staged public output from caller and sink mutations", async () => {
  const input = Uint8Array.from({ length: 1025 }, (_, index) => index % 251), expected = new Uint8Array(input);
  const chunks: Uint8Array[] = [], commit = vi.fn(async () => {}), abort = vi.fn(async () => {});
  await publishDocumentBytes(input, { output: "-" }, {
    ...context, limits: { chunkSize: 512 }, stdout: {
      async stage() {
        input.fill(0);
        return {
          async write(bytes) { chunks.push(new Uint8Array(bytes)); new Uint8Array(bytes.buffer).fill(0); },
          commit, abort
        };
      }
    }
  });
  expect(new Uint8Array(Buffer.concat(chunks))).toEqual(expected);
  expect(commit).toHaveBeenCalledOnce();
  expect(abort).not.toHaveBeenCalled();
});

it("retains a ceiling lowered while an archive is being serialized", async () => {
  const archive = await createDocumentArchive({}, context);
  const limits = { maxArchiveBytes: 65536 }, write = vi.fn(async () => {});
  const pending = publishDocumentArchive(archive, { output: "-" }, { ...context, limits, stdout: { write } });
  limits.maxArchiveBytes = 1;
  await expect(pending).rejects.toMatchObject({ code: "limit-exceeded" });
  expect(write).not.toHaveBeenCalled();
});
