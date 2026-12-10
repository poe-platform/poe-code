FROM --platform=linux/amd64 node:24-bookworm@sha256:b977d0f785d96029d8d4c0790b6bf1c2a4c72e0f26319808e7ba2e9d966a1ac3 AS native-assets
WORKDIR /app
COPY node_modules/@poe-code/remote-execution/native/execve.c /app/execve.c
RUN mkdir -p /opt/remote-execution && gcc -std=c11 -O2 -Wall -Wextra -Werror execve.c -o /opt/remote-execution/execve
COPY packages/safe-bash-media-engine/server/download.mjs /app/download.mjs
COPY packages/safe-bash-media-engine/server/container-lock.json /app/container-lock.json
# The checksum-pinned AppImage has its SquashFS payload at byte 944632.
# Extract it without executing its architecture-specific AppImage launcher.
# Keep downloads and extraction in one layer so archives are never shipped.
RUN node download.mjs \
 && mkdir -p /opt/ffmpeg \
 && tar -xJf /tmp/ffmpeg.tar.xz -C /opt/ffmpeg --strip-components=2 ffmpeg-n9.0.2-39-g7adfbe40dc-linux64-gpl-9.0/bin/ffmpeg ffmpeg-n9.0.2-39-g7adfbe40dc-linux64-gpl-9.0/bin/ffprobe \
 && dpkg -i /tmp/squashfs-tools.deb \
 && unsquashfs -o 944632 -d /opt/imagemagick /tmp/magick.AppImage \
 && rm /tmp/ffmpeg.tar.xz /tmp/magick.AppImage /tmp/squashfs-tools.deb
COPY node_modules/@noble/hashes/ /app/node_modules/@noble/hashes/
COPY node_modules/safe-bash-checksum-engine/package.json /app/node_modules/safe-bash-checksum-engine/package.json
COPY node_modules/safe-bash-checksum-engine/dist/ /app/node_modules/safe-bash-checksum-engine/dist/
COPY packages/safe-bash-media-engine/dist/build-assets.js /app/build-assets.js
COPY packages/safe-bash-media-engine/dist/asset-digest.js /app/asset-digest.js
RUN node --input-type=module -e "import{readFile}from'node:fs/promises';import{createReadStream}from'node:fs';import{verifyMediaExecutableAssets}from'./build-assets.js';const lock=JSON.parse(await readFile('/app/container-lock.json'));await verifyMediaExecutableAssets({executablePaths:lock.executablePaths,expectedExecutableDigests:lock.executables,maxExecutableBytes:lock.maxExecutableBytes,open:createReadStream});"

# Explicit service target. No tool executes until an authenticated admitted job.
# Operators mount their configuration, TLS, ledger and qualified bridge assets.
FROM native-assets AS service
COPY node_modules/@poe-code/remote-execution/package.json /app/node_modules/@poe-code/remote-execution/package.json
COPY node_modules/@poe-code/remote-execution/dist/ /app/node_modules/@poe-code/remote-execution/dist/
COPY node_modules/@poe-code/remote-execution/schemas/v1/ /app/node_modules/@poe-code/remote-execution/schemas/v1/
COPY node_modules/@poe-code/safe-fs/package.json /app/node_modules/@poe-code/safe-fs/package.json
COPY node_modules/@poe-code/safe-fs/dist/ /app/node_modules/@poe-code/safe-fs/dist/
COPY packages/safe-bash-media-engine/package.json /app/node_modules/safe-bash-media-engine/package.json
COPY packages/safe-bash-media-engine/dist/ /app/node_modules/safe-bash-media-engine/dist/
COPY packages/safe-bash-media-engine/server/start.mjs /app/node_modules/safe-bash-media-engine/server/start.mjs
USER node
ENTRYPOINT ["node", "/app/node_modules/safe-bash-media-engine/server/start.mjs"]
CMD []

# Keep the maintained default target as disposable native integration.
FROM native-assets AS integration
COPY node_modules/@poe-code/remote-execution/dist/native-process.js /app/native-process.js
COPY node_modules/@poe-code/remote-execution/dist/byte-argv-launcher.js /app/byte-argv-launcher.js
COPY packages/safe-bash-media-engine/dist/ /app/
COPY node_modules/@poe-code/remote-execution/package.json /app/node_modules/@poe-code/remote-execution/package.json
COPY node_modules/@poe-code/remote-execution/dist/ /app/node_modules/@poe-code/remote-execution/dist/
COPY node_modules/@poe-code/remote-execution/schemas/v1/ /app/node_modules/@poe-code/remote-execution/schemas/v1/
COPY node_modules/@poe-code/safe-fs/package.json /app/node_modules/@poe-code/safe-fs/package.json
COPY node_modules/@poe-code/safe-fs/dist/ /app/node_modules/@poe-code/safe-fs/dist/
COPY packages/safe-bash-media-engine/server/media.native.mjs /app/media.native.mjs
COPY packages/safe-bash-media-engine/server/inventory.mjs /app/inventory.mjs
USER node
CMD ["node", "--test", "media.native.mjs"]
