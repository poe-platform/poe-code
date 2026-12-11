# Safe Bash

Follow the repository instructions and the current task's file ownership.

- Preserve shell output bytes, exit statuses, filesystem effects, cancellation
  reasons and resource limits. Run scripts in the supplied filesystem; do not
  fall back to the host shell or ambient credentials.
- Keep networking explicitly enabled and check authorization at every redirect.
  Preserve filesystem capability and identity contracts when forwarding calls.
- Commands belong in their own `safe-bash-command-<command>` packages. Safe Bash
  contains thin adapters, shell behavior and command composition. Use explicitly
  pinned published dependencies and keep the public package independently
  installable from npm.
- Normal CI uses recorded reference outputs and compact current shell,
  composition, build and package-install checks. Do not rerun command or engine
  implementation suites in the Safe Bash aggregate.
- Keep native recording, benchmarks and stress investigations on demand.
  Do not add historical source-hash checks, frozen evidence authentication,
  retirement receipts, exhaustive audit matrices or benchmark gates to code/CI.
- Keep useful output snapshots and their fixture inputs small. Discover tests
  from current files rather than maintaining a second hardcoded test inventory.
- Production builds check types while emitting JavaScript and declarations.
  Lint does not repeat the build's typecheck. Explicit typecheck commands check
  current source/tests and public consumers; they must not substitute fake
  declarations for retired implementations.
- Keep the README usage-first: actual public imports, virtual-file and script
  examples, command support, opt-ins and concrete limits. Avoid audit ledgers and
  unsupported claims of complete Bash compatibility or host isolation.
