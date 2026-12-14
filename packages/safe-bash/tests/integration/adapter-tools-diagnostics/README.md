# Adapter diagnostic references

`eight-cases.test.ts` checks missing-input diagnostics across memory, real, S3,
WebDAV, mount, and overlay filesystems, plus readonly truncate and append failures.
It verifies shell status and output, typed filesystem errors, and preserved bytes
and directory contents. The Safe Bash test runner discovers this suite normally.

`reference.json` retains the native GNU Bash 5.3 missing-input capture and the
readonly diagnostic derived from Bash 5.3 and glibc 2.42 sources. The readonly
vector was not captured from a native EROFS failure. The recording retains
the executable hash, arguments and source references; tests replay it directly.

Run the suite from the repository root:

```sh
npm --workspace=@poe-platform/safe-bash test -- --test-file=tests/integration/adapter-tools-diagnostics/eight-cases.test.ts
```
