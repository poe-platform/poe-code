# ffmpeg

Prepare media for a downstream step without exporting files from the virtual workspace. `ffmpeg` applies supported input, filter, and output combinations for tasks such as PCM audio processing, image operations, or stream copying.

A script can inspect its input, choose an admitted conversion, and pass the resulting file on to the next command. Supported profiles are explicit; this portable engine does not include every native codec or filter.

```mermaid
flowchart LR
    Input["Media that needs a different supported form"] --> Action["Apply an admitted conversion or filter"]
    Action --> Result["A file ready for the downstream step"]
```

| Task                      | Use                                                     |
| ------------------------- | ------------------------------------------------------- |
| Shape-adaptive luma/chroma blur | `-vf "sab=lr=1:lpfr=1:ls=8:cr=2:cpfr=1:cs=16"` (8-bit YUV444P; independent radius, prefilter radius, and strength per luma/chroma; long option names supported, omitted chroma settings inherit luma) |
| Smooth chroma independently | `-vf "smartblur=lr=1:ls=0:lt=0:cr=1.5:cs=1:ct=12"` (8-bit YUV444P; keeps Y unchanged, applies the signed chroma threshold to U/V; `ct=-12` filters larger differences) |
| Plot frame metadata | `-vf "drawgraph=m1=key:fg1=0xff0000ff:min=0:max=16:mode=dot:slide=scroll:s=320x128:r=100"` (up to four keys; `mode=dot` or `mode=bar`; `frame`, `replace`, `scroll`, `rscroll`; use `adrawgraph` after audio metadata filters in `-filter_complex`) |
| Adjust bright RGB colors | `-vf "selectivecolor=correction_method=relative:whites=0.25 -0.5 0.125 0.125"` (8-bit RGB/RGBA; all three components above 128; `absolute` or `relative` CMYK adjustments; preserves alpha and frame timing) |
| Adjust cyan, magenta, or yellow colors | `-vf "selectivecolor=correction_method=relative:cyans=0.25 -0.5 0.125 0.125"` (8-bit RGB/RGBA; CMYK adjustments from -1 to 1; use `absolute` or `relative`, with `cyans`, `magentas`, and `yellows`; alpha and frame timing are preserved) |
| Adjust neutral tones | `-vf "selectivecolor=correction_method=relative:neutrals=0.25 -0.5 0.125 0.125"` (8-bit RGB/RGBA; absolute or relative CMYK adjustments weighted by intensity; preserves alpha) |
| Adjust dark RGB colors | `-vf "selectivecolor=correction_method=relative:blacks=0.25 -0.5 0.125 0.125"` (8-bit RGB/RGBA; all three components below 128; absolute or relative CMYK adjustments; preserves alpha and frame timing) |
| Select an input           | `ffmpeg -i /input.wav /output.wav`                      |
| Read WAV audio beyond its declared length | `ffmpeg -ignore_length yes -i /input.wav -c:a copy /output.wav` (`true`/`false`, `yes`/`no`, `on`/`off`, or `1`/`0`; words are case-insensitive) |
| Render stereo into a speaker layout | `ffmpeg -i /stereo.wav -af surround=chl_out=6.1 /surround.wav` (mono, stereo, 2.1, 3.0, 4.0, quad, 5.0, 5.1, 6.1 and 7.1) |
| Expand 2.1 while retaining its LFE | `ffmpeg -i /input-2.1.wav -af surround=chl_in=2.1:chl_out=7.1 /surround.wav` |
| Write raw G.726 audio | `ffmpeg -i /mono.wav -c:a g726 -b:a 32000 -f g726 /out.g726` (8000 Hz mono) |
| Cut subsonic audio after one second | `ffmpeg -i /input.wav -af "asubcut=enable='gte(t,1)'" /output.wav` (frame-based bypass preserves filter history) |
| Change subsonic input level during playback | `ffmpeg -i /input.wav -af "asendcmd=c='1 asubcut@cut level 1',asubcut@cut=level=0" /output.wav` (applies at the first eligible audio frame) |
| Apply an IIR filter | `ffmpeg -i /input.wav -af biquad=a0=1:a1=-0.25:a2=0.125:b0=0.5:b1=0.25:b2=0.125 /output.wav` (independent channel history across audio frames) |
| Tilt the audio spectrum | `ffmpeg -i /input.wav -af tiltshelf=f=1000:t=q:w=0.5:g=6 /output.wav` (boost lows and cut highs around the center frequency) |
| Shift audio phase | `ffmpeg -i /input.wav -af allpass=f=1000:t=q:w=0.5 /output.wav` (one- or two-pole filtering with per-channel history) |
| Select or delete audio frame side data | `ffmpeg -i /input.wav -af asidedata=mode=delete:type=REPLAYGAIN /output.wav` (PCM has no frame side data: deletion preserves samples and metadata; `mode=select` produces empty audio; supports frame `enable` expressions) |
| Generate a tone           | `ffmpeg -f lavfi -i sine=r=8000:d=0.25:f=400 /tone.wav` |
| Generate high-pass FIR coefficients | `ffmpeg -f lavfi -i sinc=r=8000:hp=500:att=80:hptaps=65 -f f32le /coefficients.raw` (mono linear phase; Kaiser attenuation or `beta`, automatic or explicit tap counts, `round`, and `nb_samples`/`n` frame sizes; padded to the next power of two) |
| Generate FIR coefficients | `ffmpeg -f lavfi -i "afirsrc=t=65:f=0 0.25 0.5 1:m=1 1 0 0:p=0 0 0 0:r=8000:n=32:w=hann" -f f32le /fir.raw` (mono coefficients, odd tap count, rectangular, Hann, Hamming or Blackman windows) |
| Generate audio from expressions | `ffmpeg -f lavfi -i "aevalsrc=0.25\|-0.25:s=8000:n=32:d=0.016:c=stereo" /audio.wav` (`s` selects the sample rate; one expression per channel, with `n`, `t` and `s` variables) |
| Generate repeatable noise | `ffmpeg -f lavfi -i anoisesrc=r=8000:a=0.25:d=1:c=pink:s=314 /noise.wav` (mono white, pink, brown, blue, violet or velvet noise; `s` and `seed` select the same seed) |
| Generate sparse impulses | `ffmpeg -f lavfi -i anoisesrc=r=8000:a=0.25:d=1:c=velvet:s=314:density=0.25 /noise.wav` (`density` selects the fraction of positive or negative impulses; `color`, `colour`, and `c` are aliases) |
| Transition between clips | `ffmpeg -i /a.mp4 -i /b.mp4 -filter_complex "[0:v][1:v]xfade=transition=slideright:duration=1:offset=2" /joined.mp4` |
| Encode quality-based MP3 | `ffmpeg -i /input.wav -c:a libmp3lame -q:a 2 /output.mp3` |
| Write a dash-prefixed filename | `ffmpeg -i /input.wav -- -output.wav` (later options resume normally) |
| Choose overwrite behavior | `ffmpeg -y -i /input.wav /output.wav`                   |
| Tune H.264 video | `ffmpeg -i /input.mp4 -c:v libx264 -preset fast -tune film -crf 23 -level:v 3.0 -pix_fmt yuv444p /output.mp4` |
| Read or export full-range planar video | `ffmpeg -i /input.jpg -pix_fmt yuvj444p -f rawvideo /output.raw` (Y, U, V planes; read with `-f rawvideo -pixel_format yuvj444p -video_size WIDTHxHEIGHT`; use `yuv444p` for limited range) |
| Scale and offset video planes independently | `-vf "fftfilt=weight_Y=0:dc_Y=3:weight_U=0.5:dc_U=7:weight_V=1:dc_V=11"` (8-bit gray or YUV444P, finite constant weights; `eval=init` or `frame`; zero chroma offsets inherit from the other chroma plane, or Y when both are zero; samples clip to 0–255) |
| Denoise video with FFT thresholds | `-vf "fftdnoiz=sigma=12:amount=1:block=16:overlap=0.5:method=wiener:planes=1:window=hann"` (8-bit gray, YUV420P or YUV444P; `wiener`/`hard`; `rect`, `hann`, `hamming`, `bnuttall`, `tukey` windows and numeric aliases; `prev=1`/`next=1` add temporal neighbors, repeating the nearest frame at endpoints; defaults to single-frame processing) |
| Denoise grayscale luma | `-vf "owdenoise=depth=8:ls=5:cs=0"` (8-bit gray; `luma_strength` / `chroma_strength` aliases; chroma strength has no effect, native range conversion applies even at `ls=0`) |
| Denoise luma and chroma independently | `-vf "owdenoise=depth=8:ls=5:cs=6"` (8-bit YUV444P; `luma_strength` / `chroma_strength` aliases; zero preserves that plane, frame timing preserved) |
| Denoise grayscale or selected YUV planes with block matching | `-vf "bm3d=sigma=12:block=8:bstep=3:group=4:range=4:mstep=2:thmse=1000:hdthr=3.5:planes=1"` (8-bit gray or YUV444P, basic estimation without a reference stream; `group=1` filters individual blocks; `planes=1` selects luma, `planes=6` selects chroma; unselected planes and frame timing stay unchanged) |
| Denoise with wavelet thresholds | `-vf "vaguedenoiser=threshold=8:method=soft:nsteps=2:percent=50:planes=1:type=universal"` (8-bit gray or YUV444P; hard, soft and garrote methods; universal or Bayes thresholds; plane mask and frame timing preserved) |
| Correct dark corners in grayscale video | `-vf "vignette=a=PI/5:x0=w/2:y0=h/2:mode=backward:eval=frame:dither=0:aspect=1/1"` (8-bit gray; forward or backward attenuation, per-frame angle/center expressions, optional dithering; frame timing preserved) |
| Blur or sharpen chroma independently | `-vf "smartblur=lr=1:ls=0:lt=0:cr=1.5:cs=-0.5:ct=0"` (YUV444P; luma stays unchanged with `ls=0`; positive chroma strength blurs, negative sharpens; accepts `chroma_radius`, `chroma_strength`, and `chroma_threshold`) |
| Sharpen grayscale video | `ffmpeg -f rawvideo -pixel_format gray -video_size 32x24 -i /input.raw -vf cas=strength=0.5:planes=1 -pix_fmt gray -f rawvideo /output.raw` (8-bit gray; strength 0–1, default 0; `planes=0` bypasses filtering; preserves frame timing and FFmpeg float32 rounding) |
| Amplify grayscale motion | `ffmpeg -f rawvideo -pixel_format gray -video_size 32x32 -i /input.raw -vf amplify=radius=1:factor=2:threshold=255 -fps_mode passthrough -pix_fmt gray -f rawvideo /output.raw` (8-bit grayscale; emits after the temporal window fills, with no EOF padding) |
| Randomize video frame order | `ffmpeg -f rawvideo -pixel_format gray -video_size 32x32 -i /input.raw -vf random=frames=2:seed=42 -fps_mode passthrough -pix_fmt gray -f rawvideo /output.raw` (2–512 cached frames; a fixed seed gives repeatable order, every frame appears once, and timestamp/duration slots stay ordered) |
| Set grayscale range metadata | `ffmpeg -v info -f rawvideo -pixel_format gray -video_size 32x32 -i /input.raw -vf setrange=limited,showinfo -pix_fmt gray -f rawvideo /output.raw` (`limited`/`tv`, `full`/`pc`, `unknown`, or `auto`; samples and timestamps stay unchanged) |
| Exclude pixel formats while retaining grayscale precision | `ffmpeg -i /input.pgm -vf noformat=pix_fmts=rgb24 /output.pgm` (`gray` and `gray16le` pass through unchanged; excluded input formats convert to an allowed format) |
| Reduce grayscale flashes | `ffmpeg -f rawvideo -pixel_format gray -video_size 32x32 -i /input.raw -vf photosensitivity -pix_fmt gray -f rawvideo /output.raw` (default 30-frame history and threshold; repeats or blends abrupt changes, preserving frame timing; exposes `lavfi.photosensitivity.*` metadata) |
| Measure grayscale blur | `ffmpeg -f rawvideo -pixel_format gray -video_size 32x32 -i /input.raw -vf blurdetect,metadata=mode=print -pix_fmt gray -f rawvideo /output.raw` (default thresholds and search radius; per-frame `lavfi.blur` metadata and final blur mean; pixels and timestamps unchanged) |
| Time video filters | `ffmpeg -v verbose -f rawvideo -pixel_format gray -video_size 32x32 -i /input.raw -vf bench=start,bench=stop -pix_fmt gray -f rawvideo /output.raw` (per-frame elapsed, average, maximum and minimum seconds; pixels and timestamps unchanged) |
| Measure grayscale entropy | `ffmpeg -f rawvideo -pixel_format gray -video_size 32x32 -i /input.raw -vf entropy,metadata=mode=print -pix_fmt gray -f rawvideo /output.raw` (normal Y entropy and normalized entropy per frame; pixels unchanged) |
| Measure grayscale blocking artifacts | `ffmpeg -f rawvideo -pixel_format gray -video_size 32x32 -i /input.raw -vf blockdetect,metadata=mode=print -pix_fmt gray -f rawvideo /output.raw` (per-frame `lavfi.block` and a final block mean; `period_min`, `period_max` and `planes` controls; pixels and timestamps unchanged) |
| Remove telecine from grayscale video | `ffmpeg -f rawvideo -pixel_format gray -video_size 32x32 -framerate 4 -i /input.raw -vf detelecine=pattern=23 -fps_mode passthrough -pix_fmt gray -f rawvideo /output.raw` (8-bit gray; digit patterns, top/bottom first field, and `start_frame=0..13`; `pattern=22` preserves every picture) |
| Repeat fields in grayscale video | `ffmpeg -f rawvideo -pixel_format gray -video_size 32x32 -framerate 4 -i /input.raw -vf repeatfields -fps_mode passthrough -pix_fmt gray -f rawvideo /output.raw` (8-bit gray without repeat flags; first frame unchanged, then previous even rows and current odd rows; frame count and timestamps preserved) |
| Interlace grayscale frame pairs | `ffmpeg -f rawvideo -pixel_format gray -video_size 32x32 -framerate 4 -i /input.raw -vf interlace=scan=tff:lowpass=off -fps_mode passthrough -pix_fmt gray -f rawvideo /output.raw` (8-bit gray; `tff` or `bff`; one frame per pair, unpaired final frame discarded; lowpass must be `off`) |
| Kernel deinterlace grayscale video | `ffmpeg -f rawvideo -pixel_format gray -video_size 32x32 -i /input.raw -vf kerndeint=thresh=0 -pix_fmt gray -f rawvideo /output.raw` (even height of at least 4; supports `thresh`, `map`, and `order`; `sharp=1` and `twoway=1` are unsupported) |
| Deinterlace grayscale video | `ffmpeg -f rawvideo -pixel_format gray -video_size 32x32 -framerate 4 -i /input.raw -vf bwdif=mode=send_frame:parity=tff -fps_mode passthrough -pix_fmt gray -f rawvideo /output.raw` (8-bit gray, at least 3×4; one output per input including the final frame; `tff`, `bff` or `auto` parity; `deint=interlaced` bypasses progressive frames; `send_field` is unsupported) |
| Reconstruct grayscale edges while deinterlacing | `ffmpeg -f rawvideo -pixel_format gray -video_size 32x32 -framerate 4 -i /input.raw -vf estdif=mode=frame:parity=tff -fps_mode passthrough -pix_fmt gray -f rawvideo /output.raw` (8-bit gray, at least 3 rows; default edge search and four-point interpolation; one output per input; `tff`, `bff` or `auto` parity and `deint=interlaced`; field mode and interpolation tuning are unsupported) |
| Detect grayscale interlacing | `ffmpeg -f rawvideo -pixel_format gray -video_size 32x32 -i /input.raw -vf idet -pix_fmt gray -f rawvideo /output.raw` (default thresholds; repeated-field, single-frame and multi-frame classifications, `lavfi.idet.*` metadata and summary; pixels and timestamps unchanged) |
| Measure spatial detail and motion | `ffmpeg -f rawvideo -pixel_format gray -video_size 32x32 -i /input.raw -vf siti=print_summary=1 -pix_fmt gray -f rawvideo /output.raw` (8-bit grayscale, at least 3×3; per-frame `lavfi.siti.si` / `lavfi.siti.ti` metadata and an optional summary; pixels and timestamps unchanged) |
| Measure VMAF motion | `ffmpeg -f rawvideo -pixel_format gray -video_size 32x32 -i /input.raw -vf vmafmotion -pix_fmt gray -f rawvideo /output.raw` (8-bit grayscale, at least 3×3; per-frame `lavfi.vmafmotion.score` metadata and final `VMAF Motion avg`; pixels and timestamps unchanged; default options only) |
| Apply dejudder to regular grayscale timing | `ffmpeg -f rawvideo -pixel_format gray -video_size 32x32 -framerate 4 -i /input.raw -vf dejudder=cycle=4 -fps_mode passthrough -pix_fmt gray -f rawvideo /output.raw` (8-bit gray; cycle 2–240, default 4; preserves every frame and pixel; irregular cadence is unsupported) |
| Detect variable frame timing | `ffmpeg -v info -f rawvideo -pixel_format gray -video_size 32x32 -framerate 4 -i /input.raw -vf vfrdet -fps_mode passthrough -pix_fmt gray -f rawvideo /output.raw` (reports timestamp interval changes; pixels and timestamps pass through unchanged) |

## Use it in Safe Bash

With an existing Safe Bash `Shell`, register this plugin when the command is not already installed. File paths in the examples refer to that shell's virtual filesystem.

```ts
import { ffmpegCommands } from "@poe-platform/safe-bash/commands/ffmpeg";

shell.use(ffmpegCommands());
const result = await shell.exec("ffmpeg -i /input.wav /output.wav");
console.log(result.exitCode, result.stdout);
```

## Behavior and limits

`lagfun=decay=0.75:planes=8` fades bright alpha samples across GBRAP frames. The plane mask selects G/B/R/A with bits 1/2/4/8; selected planes retain float32 history, and unselected planes pass through unchanged.

`eq=saturation=0.5` reduces color saturation on 8-bit planar YUV video; `saturation=1.5` increases it. Both chroma planes use FFmpeg’s fixed-point rounding. `eq=gamma=1.5:gamma_weight=0.5` blends luma gamma correction with the original luminance while preserving chroma. Frame timing stays unchanged. Add `eval=frame` to reevaluate gamma using the zero-based frame number `n`: `eq=gamma=1.5+0.25*n:eval=frame:gamma_weight=0.5` uses gamma 1.5, 1.75, then 2. The default `eval=init` evaluates gamma once at `n=0`. Saturation, gamma weight, and `gamma_r`, `gamma_g`, and `gamma_b` accept constant expressions. Channel gamma controls derive Y gamma as `gamma*gamma_g`, Cb gamma as `sqrt(gamma_b/gamma_g)`, and Cr gamma as `sqrt(gamma_r/gamma_g)`; chroma saturation is applied before the weighted gamma curve. Saturation is clipped to 0–3, gamma to 0.1–10, and gamma weight to 0–1. Brightness and contrast must retain their defaults.

`[0:v][1:v]ssim360[out]` passes identical, nonconstant 8-bit grayscale equirectangular videos through unchanged. Select the result with `-map "[out]"`; info logging reports linear `Y` and `All` scores of 1. Inputs must have matching dimensions, frame counts, timestamps, and frame durations. Different images, constant frames, filter options, and derived dB scores are outside this profile.

`geq=lum=255-p(X\,Y)` evaluates a luminance expression for each grayscale pixel. It preserves 8-bit or 16-bit sample depth and frame timing. Pixel lookups use bilinear interpolation, with coordinates clamped to the penultimate row and column as in FFmpeg. For `gbrap` input, use `geq=g=p(X\\,Y):b=p(X\\,Y):r=p(X\\,Y):a=p(X\\,Y):i=nearest` to evaluate green, blue, red, and alpha independently. The long keys are `green_expr`, `blue_expr`, `red_expr`, `alpha_expr`, and `interpolation`; choose `nearest` or `bilinear` interpolation. Omitted alpha defaults to opaque. For `yuva444p`, use `lum`/`lum_expr`, `cb`/`cb_expr`, `cr`/`cr_expr`, and `a`/`alpha_expr`; each expression reads its own plane through `p(X,Y)` and retains the original YUV sample precision.

`maskfun=low=30:high=200:sum=65535` sets grayscale samples at or below 30 to zero and above 200 to the plane maximum, retaining values in between. It preserves 8-bit or 16-bit samples, frame order, and timing. If the input average reaches `sum`, the frame uses `fill` (default zero); `planes=0` bypasses filtering.

`colorkey=color=black:similarity=0.5:blend=0` replaces alpha with hard RGB transparency on 8-bit `rgba` frames, preserving RGB values and frame timing. Named and positional color/similarity options are supported; soft blending is not supported.

`floodfill=x=0:y=0:s0=-1:d0=110` replaces the connected grayscale region at the seed with 110, leaving disconnected pixels unchanged. It preserves 8-bit and 16-bit samples and frame timing; `s0=-1` picks the seed value separately for each frame. For `yuva444p` and `gbrap`, `s0`–`s3` must match all four planes, and `d0`–`d3` set the replacement values. Set individual source selectors to `-1` to pick those components from each frame’s seed; fixed selectors remain unchanged, and nonmatching frames pass through untouched.

`convolution=0m=0 1 0 1 4 1 0 1 0:0rdiv=0.125:0bias=3:0mode=square` applies a 3×3 square kernel to Y in 8-bit YUVA444P video. Use prefixes `1`, `2`, and `3` for Cb, Cr, and alpha, each with its own matrix, reciprocal divisor, and bias. Unconfigured planes retain their exact bytes. A zero reciprocal divisor uses the reciprocal of the matrix sum (or 1 when the sum is zero); output is rounded and clipped to 0–255.

`chromanr=thres=100:sizew=2:sizeh=2:distance=euclidean` reduces chroma noise in 8-bit YUV444P and YUVA444P frames. Choose `manhattan` (the default) or `euclidean` distance, adjust `stepw`/`steph` sampling, and optionally restrict individual differences with `threy`, `threu`, and `threv`. Y, alpha, and frame timing stay unchanged.

`pixelize=w=3:h=4:m=avg:p=2` pixelates only Cb in 8-bit YUV444P video; `p=5` selects Y and Cr. Modes `avg`, `min`, and `max` use each clipped edge block’s actual size, with averages truncated. Unselected planes and frame timing stay unchanged. The long option names are `width`, `height`, `mode`, and `planes`.

`noise=c0s=12:c0f=u:c3s=42:c3f=u` adds static uniform noise to selected YUVA444P planes, including alpha. Strengths range from 0 to 100; zero leaves a plane unchanged. Use `alls`/`allf` to set all planes, or the long names `c0_strength`/`c0_flags` through `c3_strength`/`c3_flags`. Noise stays fixed across frames with `u`; use `u+t` for fresh uniform noise on every frame, independently per plane. As in FFmpeg 7.0.2, `all_seed` controls the seed; component seeds are accepted but replaced by the default seed.

`tmedian=radius=1` takes each pixel's median over complete three-frame windows of 8-bit or 16-bit grayscale, GBRP, or YUVA444P video. Radius `r` uses `2*r+1` frames and preserves sample depth and the oldest frame's timestamp. Use `planes` to select planes and `percentile=0` or `1` for the minimum or maximum; disabled planes, including alpha, come from the center frame. Incomplete windows produce no output.

`il=l=d` groups even rows before odd rows; `il=l=i` interleaves rows from the top and bottom halves. Both require even-height grayscale or 8-bit YUVA420P/YUVA444P frames and preserve native samples and frame timing. `luma_swap=1` (or `ls=1`) reverses field order in either mode; with `l=none`, it swaps adjacent luma rows. Use `chroma_mode` (`c`) and `chroma_swap` (`cs`) to reorder Cb and Cr independently of luma, using half-width, half-height chroma planes in YUVA420P. For example, `il=c=d:cs=1` groups odd chroma rows before even rows while preserving luma and alpha. `alpha_mode` (or `a`) and `alpha_swap` (or `as`) apply the same operations independently to full-resolution alpha, preserving every YUV sample, including transparent pixels.

`scroll=h=0.25:v=-0.5` wraps grayscale and YUV420P video horizontally and vertically on each frame. It preserves 8-bit and 16-bit grayscale samples, aligns subsampled YUV420P chroma, and preserves frame timing; `hpos` and `vpos` set the initial position.

`removegrain=m0=1` clamps grayscale pixels to the range of their eight neighbors; `m0=4` clamps to the middle two ranked neighbors. Both preserve the outer border, frame count, and timing. Gray16 input converts to gray8 before filtering; gray16 output expands those filtered samples. Other active modes and color input are unsupported.

For animated GIF or APNG input, `-ignore_loop 0` honors the authored play count. Bound infinite animations with `-frames:v` or `-t`. The default and `-ignore_loop 1` read one play.

`stereo3d=in=sbsl:out=sbsl` forwards every frame unchanged when input and output layouts match, including an odd final alternating-eye frame. The `tbl`, `tbr`, `tb2l`, and `tb2r` aliases match `abl`, `abr`, `ab2l`, and `ab2r`. Native samples, frame dimensions, and timing are preserved.

Stereo modes also accept FFmpeg numeric values: `stereo3d=in=18:out=14` matches `in=sbsl:out=ml`; use `out=15` for the right eye. Numeric and named modes can be mixed.

`stereo3d=in=al:out=ml` selects the left eye from pairs of alternating full frames; `in=ar` reverses the input eye order and `out=mr` selects the right eye. Output keeps the full image and original RGB24/GBRP samples at half the input frame rate.

`stereo3d=in=al:out=sbsl` packs adjacent alternating-eye frames side by side; `out=sbsr` puts the right eye first. Use `out=abl` or `out=abr` for above/below packing, or `in=ar` for right-first input. RGB24/GBRP samples and sample aspect ratio are preserved, and output runs at half the input frame rate. An unpaired final frame is dropped.

`stereo3d=in=al:out=ar` (or `in=ar:out=al`) swaps each adjacent pair of alternating-eye frames. Frame dimensions, rate, ascending timestamps, and native samples are preserved.

`stereo3d=in=icl:out=ml` extracts the left eye from alternating columns; `in=icr` reverses the eye order and `out=mr` selects the right eye. Output width is halved, with original frame timing and RGB24/GBRP samples preserved.

`stereo3d=in=irl:out=ml` extracts alternating rows at full width and half height without changing frame timing or RGB24/GBRP samples. For either `irl` or `irr` input, `ml` selects rows 0, 2, … and `mr` selects rows 1, 3, …, matching FFmpeg.

`stereo3d=in=ab2l:out=ml` extracts the top eye from half-height above/below input; `in=ab2r` reverses the eye order and `out=mr` selects the right eye. Output keeps the original RGB24/GBRP samples and frame timing at half height, with sample aspect ratio halved (square pixels become SAR 1/2).

`stereo3d=in=sbsl:out=abl` stacks the left eye above the right eye (`out=abr` stacks the right eye above the left), halving the width and doubling the height while preserving frame timing and RGB24/GBRP samples. Use `out=ab2l` or `out=ab2r` for left-first or right-first half-height packing with the same samples and dimensions and double the input sample aspect ratio (square pixels become SAR 2/1). Use `out=hdmi` for 720- or 1080-line eyes with 30 or 45 zero rows between them (output heights 1470 and 2205). Use `out=irl` or `out=irr` to alternate left-first or right-first eye rows with the same dimensions and sample preservation, or `out=ml` / `out=mr` to extract one eye.

`stereo3d=in=sbsl:out=sbs2l` keeps side-by-side samples and halves the sample aspect ratio (square pixels become SAR 1/2). Use `out=sbs2r` to swap the horizontal eye halves. Both preserve dimensions, frame timing, and RGB24/GBRP samples without resampling.

`stereo3d=in=sbs2l:out=ml` extracts the left half from half-width side-by-side input; `in=sbs2r` reverses eye order and `out=mr` selects the right eye. Samples and frame timing are preserved, and the sample aspect ratio is doubled (square pixels become 2:1) to retain the intended display width.

`stereo3d=in=sbsl:out=arcc` produces red-cyan color anaglyphs from side-by-side eyes: red comes from the left eye, green and blue from the right. Use `out=agmc` for green-magenta: green comes from the left eye, red and blue from the right. Use `out=aybc` for yellow-blue: blue comes from the left eye, red and green from the right. These modes halve the width while preserving height, frame timing, sample aspect ratio, and RGB24/GBRP samples.

`stereo3d=in=sbsl:out=arch`, `out=agmh`, and `out=aybh` produce red-cyan, green-magenta, and yellow-blue half-color anaglyphs. They put the left eye’s weighted luminance in red, green, or blue respectively and retain the other channels from the right eye, with half-width output and unchanged height and frame timing.

`stereo3d=in=sbsl:out=arcd` mixes side-by-side eyes with the Dubois red-cyan matrix. Use `out=agmd` for green-magenta or `out=aybd` for yellow-blue. These modes halve width, retain height and frame timing, and apply fixed-point truncation and clipping for RGB24 and GBRP output.

`-layouts` lists portable individual audio channels and standard channel decompositions without opening media or reading stdin. `aformat=channel_layouts=5.1` and `aresample=ochl=5.1` accept named 7.1 input, preserving front speakers and LFE while mixing each side speaker into its back speaker at √½ gain. `aformat=channel_layouts=5.1` and `aresample=ochl=5.1` also downmix named 6.1 input: front speakers and LFE remain intact, side speakers become back speakers, and the back-center channel is split between them.

`scale=640:360:flags=bicubic:param0=0.5:param1=0.25` tunes the bicubic kernel. `param0` (B) and `param1` (C) accept floating-point values independently; omitted values default to 0 and 0.6. Unchanged dimensions preserve the original samples.

`scale=w=iw*(1+n):h=ih:eval=frame` reevaluates dimensions for every input frame. Expressions can use the zero-based frame number `n`, timestamp in seconds `t`, and input byte position `pos` (when available). The default `eval=init` evaluates on input configuration and rejects frame variables. Use `-noautoscale` when raw-video output should retain changing frame dimensions.

`sendcmd=filename=events` (or `sendcmd=f=events`) reads a video command schedule from the virtual filesystem, relative to the shell’s working directory. Use either a file or inline `commands=` / `c=`, for example `sendcmd=f=events,negate=components=u` with `0.25 negate components y` in `events`. Schedule files share the input and memory limits. Change color-mixing coefficients at a chosen frame with `sendcmd=c='0.25 colorchannelmixer@mix rr 0.5',colorchannelmixer@mix`. Coefficient commands retain the other channels and apply from the first frame at or after the scheduled time.

`speechnorm=channels=FL` normalizes only the front-left speaker and preserves the other channels. `h` is an alias for `channels`; speaker names follow the current input layout, and `all` selects every channel. Add `invert=1` (or `i=1`) to expand periods at or below `threshold` and compress those above it, while retaining the `peak` cap. Add `link=1` (or `l=1`) to apply a shared gain across selected channels, with lookahead and smooth gain transitions.

`lut` preserves native 8-bit planar YUV and YUVA samples. Default tables clip luma to 16–235 and chroma to 16–240 for limited-range input, while alpha keeps its full 0–255 range. Use `a` or `c3` to transform alpha, for example `lut=a=negval`.

`erosion` preserves native 8-bit grayscale and planar YUV samples, including all four YUVA444P planes. `threshold0` through `threshold3` independently limit Y, U, V, and alpha changes; `threshold3=0` preserves alpha, and `coordinates` selects the neighboring pixels.

`hsvhold=hue=-180:sat=-0.5:val=0.25:similarity=0.25:blend=0` holds chroma near a selected value on 8-bit YUVA444P video, preserving luma and alpha. Value-only hard selection requires negative `hue` and `sat`, nonnegative `val`, and `blend=0`.

`deband` smooths 8/16-bit grayscale and 8-bit YUV444P/YUVA444P frames while preserving native samples. For YUVA444P, `4thr` controls alpha smoothing; `coupling=1` replaces a pixel only when all four planes pass their thresholds.

`drawtext` uses a built-in bitmap font. Its `x`, `y`, and `fontsize` options evaluate arithmetic per frame: `x=8+8*n` moves text eight pixels each frame, and `x=8+16*t` moves it sixteen pixels per second. Position expressions can use `w`/`h` and `text_w`/`text_h` (also `main_w`/`main_h` and `tw`/`th`) to align text to the current frame. Use `enable=0` to leave frames unchanged or a timestamp expression such as `enable='between(t,1,2)'` to show text only during that interval. Normal expansion supports `%{n}`, `%{frame_num}`, `%{pts}`, UTC calendar timestamps such as `%{pts\:gmtime\:0\:%Y}` (year `1970` at timestamp zero), and missing-metadata fallback text such as `drawtext=text='%{metadata\:label\:Unknown}'`. Use `expansion=none` to render text literally. With `box=1`, `boxw=20:boxh=10` sets the box dimensions in pixels; each dimension defaults to zero, which uses the text width or height. `boxborderw` adds padding in pixels: `5` for every side, `2|5` for vertical/horizontal, `2|5|3` for top/horizontal/bottom, or `2|5|3|1` for top/right/bottom/left. The default is zero padding. Supplying `fontfile` fails explicitly, including missing or empty paths; custom font files are not supported by this portable implementation.

The portable implementation supports defined container, codec, stream-copy, image, raw-video, subtitle, and PCM-processing profiles. Capability depends on the selected input, codec, filter, and output combination; it is not a replacement for every native FFmpeg build. RGB visualization filters accept native option names, aliases, and positional arguments: `datascope` monochrome and source-colored hexadecimal readouts (`mode=mono` or `mode=color`, including native YUV444 samples) with `opacity=0..1` for the RGBA background (default `0.75`), `pixscope` window controls, `oscilloscope` traces (RGB or native 8-bit YUV444P, with Y/U/V statistics), `vectorscope` color modes and envelopes, `waveform` layouts, graticules and RGB filters (`lowpass`, `color`, `acolor`), and `ciescope` color systems, diagrams and gamuts. The default `waveform` also preserves native 8-bit YUV444P samples, including lowpass layouts and envelopes without a graticule. Other waveform filters that require YUV remain outside this profile. Raw-video input and output support packed `rgb565le`, `rgb565be`, `bgr565le`, and `bgr565be`; stream copy preserves their original bytes. `colorchannelmixer` preserves full 16-bit RGB48/RGBA64 samples, rounds each coefficient contribution to nearest even, and clips at native depth; RGB input contributes no alpha. `selectivecolor` adjusts `reds`, `greens`, and `blues` in 8-bit RGB/RGBA using CMYK corrections, `correction_method=absolute` (default) or `relative`, while preserving alpha. `colorlevels` preserves full 16-bit samples for packed `rgb48le` and `rgba64le` input, including alpha. Raw-video input also accepts planar `gbrp9`, `gbrp10`, `gbrp12`, `gbrp14`, and `gbrp16` with `le` or `be` suffixes, preserving sample precision when writing RGB48. The `ass` and `subtitles` filters place ASS `\pos(x,y)` events in the script’s `PlayResX`/`PlayResY` canvas, scaled to the video size and anchored by the style alignment or inline `\an1`–`\an9`. `latency` passes unbuffered video through unchanged, preserving timestamps and omitting min/max diagnostics when no latency measurements exist; buffered timing measurements are outside this profile. `copy` creates independent video frame storage while preserving native sample precision, timestamps, and frame metadata. The `asuperpass` audio filter applies a high-order Butterworth band-pass with `centerf`, `order`, `qfactor`, and `level` controls, preserving sample rate and channel count. The `asuperstop` audio filter applies a high-order Butterworth band-stop with `centerf`, `order`, `qfactor`, and `level` controls, preserving sample rate and channel count. Unsupported operations fail explicitly rather than starting a host executable.

`hue=b='n/10'` adjusts brightness per incoming frame on 8-bit planar YUV420/422/444. Brightness expressions accept the frame number `n` and timestamp in seconds `t`; values are clipped to -10…10. Chroma stays unchanged unless `s=0` is supplied, for example `hue=s=0:b=0.2` for brighter grayscale video. Use `enable` to apply hue only on selected frames, such as `hue=s=0:enable='between(t,0.5,1)'`; disabled frames retain their original bytes.

`astreamselect=inputs=2:map='1 0'[second][first]` routes audio inputs to separate output pads in map order. Map the labels you need and connect unused pads to `anullsink`. A sink-only graph such as `[0:a]anullsink` can run alongside an ordinary `-map 0:a` output or automatic stream selection; the sink does not change the mapped input audio.

`ebur128=video=1` exposes the loudness meter as its first output and unchanged audio as its second: `[0:a]ebur128=video=1[v][a];[v]nullsink` with `-map "[a]"` keeps the audio. Map `[v]` and connect `[a]` to `anullsink` to export the 10 fps meter. The display supports `size` (minimum 640x480), `meter`, `gauge`, `target`, and `scale`; `video=0` retains audio-only operation.

`overlay=x=t*4:y=2:format=rgb` moves the overlay four pixels per second. Labeled split branches can feed both overlay pads from one decoded input, for example `[0:v]split[a][b];[b]crop=4:2:0:0[p];[a][p]overlay=x=main_w/2:y=2[v]`. Quoted function calls such as `overlay=x='mod(main_w,10)':y=2:format=rgb` preserve commas in coordinate expressions. Position expressions use the main frame timestamp in seconds as `t`, including input timestamp offsets. Opaque, same-size YUV overlays at the origin retain native samples. The default `overlay` format is YUV420: luma survives unchanged, while chroma is resampled when needed. Overlay position expressions can use `pos`, the main frame’s byte offset in its input; unavailable offsets evaluate to `NaN` and can be checked with `isnan(pos)`.

`[0:v][1:v]blend=all_mode=difference[out]` blends separate video inputs; select the result with `-map "[out]"`. Matching `gray`, `gray16le`, and `yuv420p10le` inputs retain their native sample precision. Supported modes are `normal`, `difference`, and floor-rounded `average`, set with `all_mode` or `c0_mode`–`c3_mode`; opacity accepts 0 or 1. Normal opacity 1 selects the first input and 0 selects the second. Inputs must have matching dimensions, frame counts, timestamps, and frame durations.

`[0:v][1:v]midequalizer[out]` brings the first grayscale video halfway toward the second video’s cumulative histogram. Use `-map "[out]"` to select the result. Both inputs must be 8-bit `gray` with matching dimensions, frame counts, timestamps, and frame durations; output retains the first input’s timing.

`[0:v][1:v]varblur=min_r=0:max_r=8[out]` blurs the first grayscale video using the second as its radius map. Use `-map "[out]"` to select the result. Both inputs must be 8-bit `gray` with matching dimensions (at least 2×2), frame counts, timestamps, and frame durations. The filter preserves timing and supports `min_r`, `max_r`, and `planes`; setting `planes=0` keeps the source pixels.

Video-only `concat=n=...:v=1:a=0` follows labeled inputs in pad order, including repeated split branches. Filters before concat apply to their branch; filters after concat apply to the joined frames.

`framepack=format=frameseq` alternates left and right input frames at twice the input frame rate, preserving each view's dimensions and native samples. `sbs` and `tab` pack the views side by side or vertically, preserving matching native YUV samples without an RGB roundtrip.

Video transitions support the 58 built-in `xfade` effects and `transition=custom:expr=...`, including progress (`P`), coordinates (`X`, `Y`, `W`, `H`), plane samples (`A`, `B`, `PLANE`), and `a0`–`a3`/`b0`–`b3` pixel lookup functions. Inputs may use named pads from earlier filter branches, for example `[0:v]crop=4:3:0:0[a];[1:v]crop=4:3:0:0[b];[a][b]xfade=duration=1:offset=0[out]` with `-map "[out]"`. Dimensions and timebases must match after those filters run.

MP3 output accepts `-q:a` (or `-qscale:a`) for libmp3lame variable bitrate quality: 0 is highest quality and 9 is lowest, with fractional values supported. The option works with the default MP3 encoder or explicit `-c:a libmp3lame`.

`-map 0:V` selects video without attached pictures or timed thumbnails; `-map 0:v` includes them. `-map 0:V:0` selects the first video after excluding pictures. Add `?` to ignore a map with no matching streams.

For a single video output stream, `-c:v:0` and `-codec:v:0` select its codec, including `copy` to preserve packets. The last matching codec option wins; unmatched video ordinals leave the selection unchanged. Indexed codec options with multiple mapped video outputs fail explicitly. Frame-rate modes accept output stream selectors such as `-fps_mode:v:1 passthrough`; the last matching mode applies to each video stream, and unmatched ordinals leave other streams unchanged.

For a single audio output stream, `-c:a:0` and `-codec:a:0` select its codec, including `copy` for exact packet preservation in WAV and other containers. The last matching codec option wins; unmatched audio ordinals leave the selection unchanged. Multiple indexed audio outputs remain supported for checksum formats.

Before `-i`, `-c` and `-codec` select the next input decoder without changing output encoding. Use `copy` only after the input to preserve encoded streams.

Audio codec tags (`-tag:a`) accept FourCC names and decimal, hexadecimal or octal values. Tagged containers validate the tag against the output codec; incompatible tags fail before writing media. For example, PCM16 WAV accepts `-tag:a 1`, while MOV accepts `-tag:a sowt`.

Packet dropping accepts deterministic expressions such as `-bsf:v "noise=drop='gte(n,2)'"` and negative probabilistic intervals such as `-bsf:v noise=drop=-2`. Positive `dropamount` intervals (for example, `noise=dropamount=2`) use the same repeatable packet selection. Explicit `drop=` takes precedence over `dropamount` in either option order and emits a warning unless suppressed by the log level. Expressions can use keyframe status `key` (1 for key packets, 0 otherwise), the current packet payload byte length `size`, zero-based packet number `n`, presentation timestamp `pts`, decode timestamp `dts`, and original source byte offset `pos` (`-1` when unknown); timestamps use the input track’s time-base units. The `tb` variable is that time base in seconds, so `noise=drop='gte(pts*tb,0.5)'` drops packets at or after half a second. `nopts` is FFmpeg’s missing-timestamp sentinel (`-2^63`); `eq(pts,nopts)` selects missing presentation timestamps without treating a real zero timestamp as missing. The `state` variable exposes the unsigned running state before each packet: it starts at zero, adds each retained byte plus one, and increments after a drop, independently per stream and filter. Negative values use this repeatable packet-byte state; retained payloads and timestamps stay unchanged. Negative intervals must truncate to a nonzero signed 32-bit integer.

`-fflags` accepts `bitexact` and `autobsf` together: `+bitexact+autobsf` enables both, `-bitexact` restores normal output tags, and an unsigned value replaces the flag set. Signed flags preserve the other flag. Input flags do not change output flags, and each output starts with automatic bitstream filtering enabled.

Files and streams stay in the supplied virtual filesystem. Configure resource limits for input/output bytes, pixels, frames, samples, and processing work. FFmpeg also reserves tracked media storage against the caller’s `memoryBudget`, retaining reusable peak capacity until the command finishes and releasing it on success or failure. Use [ffprobe](../safe-bash-command-ffprobe/README.md) to inspect input streams before choosing a conversion. For an explicit external media engine, see [media](../safe-bash-command-media/README.md).

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command composition.
