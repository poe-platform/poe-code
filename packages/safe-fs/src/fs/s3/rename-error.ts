import { FsError } from "../../contracts/errors.js";

export class S3RenameError extends FsError {
  readonly phase: "copy" | "delete";
  readonly copiedKeys: readonly string[];
  readonly deletedKeys: readonly string[];

  constructor(source: string, destination: string, phase: "copy" | "delete", copied: readonly string[], deleted: readonly string[], cause: FsError) {
    super(cause.code, {
      syscall: "rename", path: source, dest: destination, cause,
      message: `non-atomic S3 rename failed during ${phase}; destination copies or partial source deletions may remain`,
    });
    this.name = "S3RenameError";
    this.phase = phase;
    this.copiedKeys = Object.freeze([...copied]);
    this.deletedKeys = Object.freeze([...deleted]);
  }
}
