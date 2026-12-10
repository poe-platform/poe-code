# Trash commands

Recover deleted files with `trash-put PATH...`, inspect them with `trash-list`,
and restore an item with `trash-restore ITEM`. Listings contain the item ID,
deletion date and original path, separated by tabs.

Import `trashCommands({ backend })` from `@poe-platform/safe-bash/commands/trash`.
The host backend owns the atomic move into `/.trash/files`, freedesktop
`.trashinfo` metadata in `/.trash/info`, access checks and no-replace restoration.
Unsupported providers fail without deleting data. Limits bound operands and output.

Trash is an explicit operation. `rm`, including `rm -rf`, removes entries
normally and never invokes trash. Revision history is retained independently
according to the provider's policy.
No purge command or retention policy is installed by this package.

Rust providers implement `FuseFileSystem::trash_put`, `trash_list`, and
`trash_restore`. JavaScript and Wasm FUSE providers implement `trashPut(parent, name)`, `trashList(directory)` and
`trashRestore(directory, item)` using retained directory inodes. Mount and device
views forward these operations to the owning provider.

The standard JavaScript command registry includes these commands. They use the filesystem methods by default; an explicit `backend` can still be supplied to `trashCommands`.
