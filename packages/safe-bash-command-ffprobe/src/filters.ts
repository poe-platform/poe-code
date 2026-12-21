// The portable ffmpeg filter implementations, grouped by input/output media type.
// N denotes a dynamic number of pads; | denotes a source or sink.
export const mediaFilters: Readonly<Record<string, readonly string[]>> = {
  "V->V": [
    "alphaextract", "ass", "atadenoise", "avgblur", "bilateral", "bitplanenoise",
    "blackdetect", "blackframe", "boxblur", "ciescope", "colorbalance", "colorchannelmixer",
    "colorcontrast", "colorcorrect", "colorlevels", "colortemperature", "crop", "datascope",
    "deband", "decimate", "deflate", "deflicker", "dilation", "doubleweave",
    "drawbox", "drawgrid", "drawtext", "edgedetect", "epx", "erosion",
    "fade", "field", "fieldmatch", "fieldorder", "format", "fps",
    "framerate", "framestep", "freezedetect", "gblur", "gradfun", "hflip",
    "histogram", "hqdn3d", "hqx", "hue", "inflate", "kirsch",
    "lagfun", "loop", "lut", "lutrgb", "lutyuv", "median",
    "metadata", "minterpolate", "mpdecimate", "negate", "null", "oscilloscope",
    "pad", "pixscope", "premultiply", "prewitt", "pullup", "reverse",
    "roberts", "rotate", "scale", "scdet", "scharr", "select",
    "sendcmd", "separatefields", "setdar", "setfield", "setpts", "setsar",
    "settb", "showinfo", "shuffleframes", "shuffleplanes", "signalstats", "smartblur",
    "sobel", "stereo3d", "subtitles", "super2xsai", "swaprect", "swapuv",
    "tblend", "telecine", "thumbnail", "tile", "tinterlace", "tmidequalizer",
    "tmix", "tpad", "transpose", "trim", "unpremultiply", "unsharp",
    "untile", "vectorscope", "vflip", "vibrance", "waveform", "weave",
    "xbr", "zoompan",
  ],
  "A->A": [
    "acompressor", "acontrast", "acopy", "acrusher", "adeclick", "adeclip",
    "adecorrelate", "adelay", "adenorm", "adynamicequalizer", "adynamicsmooth", "aecho",
    "aemphasis", "aeval", "aexciter", "afade", "afftdn", "afftfilt",
    "aformat", "afreqshift", "afwtdn", "agate", "alimiter", "aloop",
    "ametadata", "anull", "apad", "aphasemeter", "aphaser", "aphaseshift",
    "apsyclip", "apulsator", "arealtime", "aresample", "areverse", "aselect",
    "asendcmd", "asetnsamples", "asetpts", "asetrate", "asettb", "ashowinfo",
    "asoftclip", "astats", "asubboost", "asubcut", "asupercut", "asuperpass", "asuperstop", "atempo",
    "atilt", "atrim", "bandpass", "bandreject", "bass", "channelmap",
    "chorus", "compand", "compensationdelay", "crossfeed", "crystalizer", "dcshift",
    "deesser", "dialoguenhance", "drmeter", "dynaudnorm", "earwax",
    "equalizer", "extrastereo", "firequalizer", "flanger", "haas", "highpass", "highshelf",
    "loudnorm", "lowpass", "lowshelf", "mcompand", "pan", "replaygain",
    "silencedetect", "silenceremove", "speechnorm", "stereotools", "stereowiden", "surround",
    "treble", "tremolo", "vibrato", "virtualbass", "volume", "volumedetect",
  ],
  "V->N": [
    "extractplanes", "split",
  ],
  "VV->V": [
    "alphamerge", "framepack", "freezeframes", "overlay", "xfade",
  ],
  "VV->VV": [
    "feedback",
  ],
  "N->V": [
    "hstack", "vstack", "xstack",
  ],
  "N->N": [
    "astreamselect", "concat",
  ],
  "AA->A": [
    "acrossfade", "amultiply", "anlmf", "anlms", "axcorrelate", "sidechaincompress",
    "sidechaingate",
  ],
  "N->A": [
    "amerge", "amix", "headphone", "join",
  ],
  "A->N": [
    "asegment", "asplit", "channelsplit", "ebur128",
  ],
  "A->|": [
    "anullsink",
  ],
  "A->V": [
    "showwavespic",
  ],
  "|->A": [
    "anullsrc", "sine",
  ],
  "|->V": [
    "color", "smptebars", "smptehdbars", "testsrc", "testsrc2",
  ],
};

// Use the same catalog to admit audio graphs in ffmpeg.
export const audioGraphFilterNames: ReadonlySet<string> = new Set([
  ...Object.entries(mediaFilters).filter(([signature]) => signature.startsWith("A") && signature !== "A->V" || signature === "N->A")
    .flatMap(([, names]) => names),
  ...mediaFilters["N->N"]!
]);
