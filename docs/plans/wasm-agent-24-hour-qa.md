# Wasm Agent acceptance

Run this plan through https://poe.com/Agent after the matching SafeFS/Safe Bash
release is installed and deployed by `poe-internal/poe`. Local tests and time
spent waiting for deployment do not count toward the requested 24 hours.

## Prerequisites

- Verify the published artifact, consumer pins, merged Poe revision and deployed
  service version. Confirm jq, SoX, QPDF, Poppler, FFmpeg and ImageMagick identify
  their upstream versions. Keep the custom Graphviz implementation.
- Use an authenticated browser. Record the UTC start after the first successful
  deployed Agent test. Run for at least 24 elapsed hours with repeated active
  checks; record interruptions separately.
- Store temporary downloads and screenshots under `out/`; delete them after
  inspection. Do not send private workspace content to the test conversations.

## Browser checks

1. Ask Agent to create JSON containing Unicode, query and transform it with jq,
   use a jq module and redirected output, then inspect the resulting file.
2. Generate short audio with SoX. Trim, mix, resample and inspect it with soxi.
   Download and play the audio; inspect a spectrogram screenshot.
3. Generate a small PDF, add and extract pages, stamp with QPDF, then render and
   extract text with Poppler. Check page counts, Unicode, passwords, attachments,
   image dimensions and the downloaded PDF visually.
4. Generate and transcode a short video with FFmpeg. Inspect streams with
   ffprobe, download and play it, and compare extracted frames.
5. Resize, compose and convert images with ImageMagick, including PDF input.
   View the results and verify transparency, dimensions and colors.
6. Create and reopen SQLite databases across shell calls. Verify writes persist,
   rollback works, and requesting WAL does not leave WAL or SHM files.
7. Render a Graphviz diagram and verify the custom implementation still works.
8. Combine commands using binary pipes, redirection, substitutions, relative
   paths, Unicode filenames, and files created in earlier Agent messages.
9. Exercise missing/corrupt inputs, bounded output, cancellation and recovery.
   Confirm the next normal command works and unrelated files remain intact.
10. Repeat mixed workloads in fresh and existing conversations throughout the
    full period. Include concurrent independent tasks and larger bounded media
    files. Inspect tool output and downloaded artifacts, not just Agent prose.

Record each check's UTC time, conversation link, requested operation, observed
result and any reproduction. Fix and deploy confirmed defects, then rerun the
affected checks and their neighboring workflows. Finish only after the complete
24-hour period and resolution of all confirmed failures.
