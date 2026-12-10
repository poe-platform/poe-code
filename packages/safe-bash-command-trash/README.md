# Trash commands

Recover deleted files with `trash-put PATH...`, inspect them with `trash-list`,
and restore an item with `trash-restore ITEM`. Listings contain the item ID,
deletion date and original path, separated by tabs.

Import `trashCommands({ backend })` from `@poe-platform/safe-bash/commands/trash`.
The host backend owns the atomic move into `/.trash/files`, freedesktop
`.trashinfo` metadata in `/.trash/info`, access checks and no-replace restoration.
Unsupported providers fail without deleting data. Limits bound operands and output.

Rust providers implement `FuseFileSystem::trash_put`, `trash_list` and
`trash_restore`. JavaScript and Wasm providers implement the corresponding
`trashPut`, `trashList` and `trashRestore` methods. Put receives a retained parent
directory inode and a byte name. List and restore receive the working directory
inode, which selects the provider. Restore also receives the listed item ID.

The standard JavaScript command registry includes these commands. They use the
filesystem methods by default. An explicit `backend` can be supplied to
`trashCommands`. Ordinary `rm` uses the filesystem removal operations.
