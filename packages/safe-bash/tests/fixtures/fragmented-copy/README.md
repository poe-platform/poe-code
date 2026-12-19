Two fragmented H.264 video tracks with B-frames: 24 frames at 12 fps (160×96,
12288 Hz clock) and 20 frames at 10 fps (192×128, 10240 Hz clock). The first
PTS are 1/6 and 1/5 seconds; both first DTS are zero. The input was encoded
with PyAV/libx264 using `frag_keyframe+empty_moov+default_base_moof`, a 500 ms
fragment duration, GOP 6, two B-frames, CRF 15 and the fast preset.

`native.json` records source packet SHA-256, PTS/DTS/durations in each track's
ticks, codec configuration SHA-256, metadata, and decoded yuv420p frame
SHA-256/PTS. Native libav decoding produced all 24/20 frames.

Reference commands (native FFmpeg 7.0.2 and 9.0.2):

```sh
ffmpeg -i input.mp4 -map 0 -map_metadata 0 -c copy -movflags +faststart output.mp4
ffmpeg -copyts -i input.mp4 -map 0 -map_metadata 0 -c copy -movflags +faststart copyts.mp4
```

Both retain the relative track start. FFmpeg 7.0.2 and the bundled 8.0.1 use
a 1000 Hz movie clock: default first PTS are 0 and 338/10240 seconds;
`-copyts` gives 2040/12288 and 1/5 seconds. These submillisecond edit-list
roundings also affect every subsequent PTS/DTS equally. FFmpeg 9.0.2 gives
0 and 341/10240 by default and exact input timestamps with `-copyts`.

Adding `-movie_timescale 122880` gives the same precise results across these
versions: default packet shifts are -2048/-1707 track ticks, and `-copyts`
retains every timestamp exactly. Every case preserves all packet bytes,
codec configuration, metadata and all 44 decoded frame pixels.
