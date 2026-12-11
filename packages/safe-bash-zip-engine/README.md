# safe-bash-zip-engine

Portable shared helpers for Safe Bash. Uses injected filesystem and stream contracts without host filesystem access.

Archive inputs use retained FUSE inode handles and bounded range reads. Two small
metadata windows keep alternating central and local ZIP headers resident without
caching payload streams or bypassing source revision checks. Output
streams publish atomically with a destination revision receipt. Validation and
metadata spilling use anonymous retained files, so temporary archives never
appear in source directories. Borrowed `/dev/fd` handles let virtual test
commands validate staged output before publication.

For Python-compatible wheel layouts, readers accept an explicit
`allowUnreferencedData: true` profile. It permits gaps and unused local records
while retaining overlap, entry integrity and resource checks. Indexed readers
keep directory metadata in caller-provided backing storage. Strict contiguous
layout validation remains the default.
