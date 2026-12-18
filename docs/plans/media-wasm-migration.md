# FFmpeg and ImageMagick Wasm migration

Replace Safe Bash's media command implementations with upstream WebAssembly
engines in `safe-bash-command-ffmpeg-wasm` and
`safe-bash-command-imagemagick-wasm`. Keep the existing shell command names and
publish each package before updating Safe Bash's pinned dependencies.

## Deployment and acceptance

The consumer is `poe-internal/poe`'s ECS agent service, running Bun 1.4.2. Its
current default tool task has one vCPU and 2 GiB RAM; the shell process has a
768 MiB allowance. These are measurement baselines and may change based on
results. Cloudflare compatibility is not a requirement for this migration.

The shell's kernel sandbox denies host file opens after startup. Runtime assets
must preload before sealing, and command execution must use the supplied SafeFS
filesystem. Worker cancellation must retire execution and drain admitted file
operations. Bound Wasm linear memory separately from JavaScript heap memory.

## Work

1. Qualify reproducible upstream builds, command entrypoints, codecs, image
   precision, delegates and licenses. Establish failing behavioral tests before
   adding command implementations.
2. Implement the two command packages using retained, bounded filesystem I/O,
   binary stdin/stdout, exit statuses, cancellation and memory accounting.
   Reuse existing SafeFS handle ownership and output accounting.
3. Run equivalent Node and Bun workloads against current published commands
   and the Wasm packages. Measure cold and warm elapsed time, peak process RSS,
   Wasm memory, concurrent invocations, cancellation and repeated-run cleanup.
   Include image resize/composition and audio/video encode/filter/decode.
4. Publish qualified packages and update Safe Bash adapters, pins, admission
   metadata and lockfiles. Run package and installed-consumer checks, publish
   Safe Bash, and verify the downloaded public artifact.
5. Update the ECS consumer's pins and asset preload through its normal PR flow,
   with a bundled Bun sandbox check. Adjust capacity only from measured needs.

Keep transient build inputs and measurements under `out/media-wasm-migration`
and remove them when no longer needed. Keep final build recipes and relevant
behavior tests in their owning packages.
