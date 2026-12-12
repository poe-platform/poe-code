# Safe Bash publication boundary

`@poe-platform/safe-fs`, `@poe-platform/safe-js`, and `@poe-platform/safe-bash`
publish on npm through the established Safe release workflows. Command and
engine packages have their own CI and publication workflows; new leaf packages
publish through GitHub Packages. Safe Bash installs and bundles the selected
published versions with one Contracts runtime, while its published SafeFS
dependency stays external. Publication wiring does not register a command.

The trusted [Safe release workflow](../.github/workflows/release-safe.yml) owns
automatic and manual publication. Its reusable
[npm package workflow](../.github/workflows/package-npm.yml) prepares an isolated
installation with exact published dependencies, builds and checks the selected
package, then runs `scripts/package-public.mjs`, `npm query .bundled`,
`scripts/finalize-public-package.mjs`, and `npm pack`. Use those existing steps
in a disposable checkout when preparing local qualification tarballs. The
workflow verifies independent npm and Bun installs before publication.
