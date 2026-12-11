# Document output snapshots

Use the existing `readPackage` independent ZIP reader and `snapshotParts` assertion helper with Vitest snapshots:

```ts
const parts = readPackage(output);
assertPackageLinks(parts);
expect(snapshotParts(parts)).toMatchSnapshot();
```

This records every part, sorted by name. UTF-8 XML and relationships remain exact strings, including whitespace, namespaces, IDs, comments, and field values. Other parts record their byte length and SHA-256, so images and embedded data cannot change unnoticed. ZIP member order, compression and timestamps do not affect the snapshot. Non-UTF-8 XML is rejected; keep the existing byte-preservation assertions for those fixtures.

Prefer one small document per behavior and reuse it across input routes. Snapshot a representative result once, then compare equivalent routes to it. Keep focused rejection, cancellation, resource-limit and unchanged-part assertions; a golden output does not replace them. Review snapshot diffs rather than refreshing a failure blindly.

The creation tests demonstrate this for empty documents, page/styles/theme settings, and the DOCX command's inline/file/stdin inputs. The command package uses its existing mirrored `tests/engine-fixtures/assertions.ts`; no new test framework or cross-package runtime dependency is needed.

After the owning package's usual dependency setup, run the focused tests from the repository root:

```sh
npx vitest run packages/safe-bash-docx-engine/tests/package-snapshot.test.ts packages/safe-bash-docx-engine/src/create.test.ts
npx vitest run --config packages/safe-bash-command-docx/vitest.config.ts packages/safe-bash-command-docx/tests/src/create-command.test.ts
```

Add `--update` only to approve an intentional output change, review the `.snap` diff, then rerun without it. These tests also run through the existing DOCX engine/command test routes. They are not added to Safe Bash or poe-code's aggregate release tests. All documents are generated in memory; only Vitest's checked-in snapshot files use disk. No network, LLM, native converter or renderer is involved.
