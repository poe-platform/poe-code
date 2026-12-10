import { assertCommandRequirements, type CommandFileSystemRequirement } from "safe-bash-contracts/command-requirements";
import type { CommandContext } from "safe-bash-contracts";

export const filesystemCommandRequirements = {
  mkdir: [
    { id: "directory", description: "Create explicit directories", operations: ["mkdir"], mutates: true },
    { id: "parents", description: "Create parent directories (-p)", operations: ["mkdir","lookup"], mutates: true },
  ],
  touch: [
    { id: "create", description: "Create a missing file exclusively", operations: ["getattr","create"], mutates: true },
    { id: "existing", description: "Update existing file timestamps", operations: ["getattr","setattr"], mutates: true },
    { id: "no-create", description: "Skip missing files (-c)", operations: ["getattr"] },
  ],
  cp: [
    { id: "parents", description: "Retain source paths (--parents)", operations: ["mkdir","lookup"], mutates: true },
    { id: "backup", description: "Publish a replacement and move the old entry to its backup", operations: ["publish"], mutates: true },
    { id: "backup-link", description: "Install a hard link and move the old entry to its backup", operations: ["link"], mutates: true },
    { id: "backup-symlink", description: "Publish a symlink and move the old entry to its backup", operations: ["publishSymlink"], mutates: true },
    { id: "attributes", description: "Leave existing file contents intact", operations: ["getattr","lookup","readlink"] },
    { id: "attributes-create", description: "Create an empty destination", operations: ["getattr","lookup","readlink","create"], mutates: true },
    { id: "attributes-recursive", description: "Copy directory structure without file contents", operations: ["getattr","lookup","readlink","opendir","readdir","releasedir","mkdir"], mutates: true },
    { id: "mode", description: "Preserve file modes", operations: ["setattr"], mutates: true },
    { id: "timestamps", description: "Preserve access and modification times", operations: ["setattr"], mutates: true },
    { id: "hardlink", description: "Preserve links between copied entries", operations: ["checkLink","link"], mutates: true },
    { id: "file", description: "Copy file contents", operations: ["getattr","lookup","readlink","create","write","release"], mutates: true },
    { id: "file-create", description: "Create a file exclusively with retained descriptor writes", operations: ["getattr","lookup","readlink","create","open","write"], mutates: true },
    { id: "recursive", description: "Copy directory trees (-r/-R)", operations: ["getattr","lookup","readlink","opendir","readdir","releasedir","mkdir"], mutates: true },
    { id: "symlink", description: "Copy symbolic links without dereferencing", operations: ["getattr","lookup","readlink","symlink"], mutates: true },
    { id: "replace", description: "Remove a destination before replacing it", operations: ["unlink"], mutates: true },
    { id: "exclusive", description: "Exclusively copy after forced removal", operations: ["create"], mutates: true },
  ],
  mv: [
    { id: "rename", description: "Rename files or directories", operations: ["getattr","rename"], mutates: true },
    { id: "no-replace", description: "Atomically preserve an existing destination (-n)", operations: ["getattr","rename"], mutates: true },
    { id: "cross-source", description: "Conditionally remove transferred file sources", operations: ["getattr","unlink"], mutates: true },
    { id: "cross-linked-source", description: "Conditionally remove transferred hardlink sources", operations: ["getattr","unlink"], mutates: true },
    { id: "cross-directory-source", description: "Conditionally remove transferred source directories", operations: ["getattr","opendir","readdir","releasedir","removeTree"], mutates: true },
    { id: "cross-link-source", description: "Inspect and conditionally remove transferred source links", operations: ["getattr","readlink","unlink"], mutates: true },
    { id: "cross-file", description: "Publish file contents through the existing cross-device copy route", operations: ["getattr","create","write","release"], mutates: true },
    { id: "cross-buffer", description: "Create a file exclusively with retained descriptor writes", operations: ["getattr","create","open","write"], mutates: true },
    { id: "cross-staged", description: "Replace an existing file with retained reads and guarded staging", operations: ["getattr","publish"], mutates: true },
    { id: "cross-exclusive", description: "Publish a missing cross-device destination exclusively", operations: ["create"], mutates: true },
    { id: "cross-directory", description: "Create missing cross-device destination directories", operations: ["mkdir"], mutates: true },
    { id: "cross-link", description: "Publish cross-device destination links", operations: ["symlink"], mutates: true },
    { id: "cross-replace", description: "Remove entries replaced by a cross-device transfer", operations: ["unlink"], mutates: true },
  ],
  rm: [
    { id: "file", description: "Remove file entries", operations: ["getattr","unlink"], mutates: true },
    { id: "directory", description: "Remove empty directories (-d)", operations: ["getattr","rmdir"], mutates: true },
    { id: "recursive", description: "Remove directory trees (-r/-R)", operations: ["getattr","opendir","readdir","releasedir","unlink","rmdir"], mutates: true },
  ],
  rmdir: [
    { id: "directory", description: "Remove empty directories, including parents (-p)", operations: ["rmdir"], mutates: true },
  ],
  ln: [
    { id: "hard", description: "Create hard links", operations: ["getattr","link"], mutates: true },
    { id: "symbolic", description: "Create symbolic links (-s)", operations: ["getattr","symlink"], mutates: true },
    { id: "replace", description: "Remove existing destinations (-f)", operations: ["unlink"], mutates: true },
    { id: "backup", description: "Install a hard link and move the old entry to its backup", operations: ["link"], mutates: true },
    { id: "backup-symlink", description: "Publish a symlink and move the old entry to its backup", operations: ["publishSymlink"], mutates: true },
  ],
  readlink: [
    { id: "link", description: "Read symbolic link targets", operations: ["readlink"] },
    { id: "canonical", description: "Canonicalize paths (-f/-e/-m)", operations: ["getattr","lookup","readlink"] },
  ],
  realpath: [
    { id: "canonical", description: "Canonicalize existing or missing paths", operations: ["getattr","lookup","readlink"] },
  ],
  ls: [
    { id: "entry", description: "Inspect individual directory entries", operations: ["getattr"] },
    { id: "directory", description: "List directories, including recursive listings (-R)", operations: ["getattr","opendir","readdir","releasedir","lookup","readlink"] },
    { id: "link", description: "Show symbolic link targets in long listings (-l)", operations: ["readlink"] },
  ],
} satisfies Record<string, readonly CommandFileSystemRequirement[]>;

export function admitFilesystemModes(
  context: CommandContext, command: keyof typeof filesystemCommandRequirements, modes: readonly string[],
): void {
  assertCommandRequirements(context, filesystemCommandRequirements[command], modes);
}
