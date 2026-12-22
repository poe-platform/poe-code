/* SPDX-License-Identifier: LGPL-2.1-or-later */
/* Built-in frei0r effects: no dynamic plugin loading in the Wasm runtime. */
#include <stddef.h>
#include <stdlib.h>
#include <string.h>

#include "libavutil/common.h"
#include "libavutil/opt.h"
#include "avfilter.h"
#include "filters.h"
#include "video.h"

typedef struct Frei0rContext {
    const AVClass *class;
    char *filter_name;
    char *filter_params;
    uint8_t lut[256];
} Frei0rContext;

static const AVOption frei0r_options[] = {
    { "filter_name", "Built-in frei0r effect", offsetof(Frei0rContext, filter_name),
      AV_OPT_TYPE_STRING, { .str = NULL }, 0, 0, AV_OPT_FLAG_FILTERING_PARAM | AV_OPT_FLAG_VIDEO_PARAM },
    { "filter_params", "Effect parameters", offsetof(Frei0rContext, filter_params),
      AV_OPT_TYPE_STRING, { .str = NULL }, 0, 0, AV_OPT_FLAG_FILTERING_PARAM | AV_OPT_FLAG_VIDEO_PARAM },
    { NULL }
};

AVFILTER_DEFINE_CLASS(frei0r);

static av_cold int init(AVFilterContext *ctx)
{
    Frei0rContext *s = ctx->priv;
    if (!s->filter_name) {
        av_log(ctx, AV_LOG_ERROR, "frei0r: filter_name is required\n");
        return AVERROR(EINVAL);
    }
    if (!strcmp(s->filter_name, "invert0r")) {
        if (s->filter_params && *s->filter_params) {
            av_log(ctx, AV_LOG_ERROR, "frei0r: invert0r takes no parameters\n");
            return AVERROR(EINVAL);
        }
        for (int i = 0; i < 256; i++)
            s->lut[i] = 255 - i;
    } else if (!strcmp(s->filter_name, "brightness")) {
        double value = 0.5;
        if (s->filter_params && *s->filter_params) {
            char *end;
            value = strtod(s->filter_params, &end);
            if (end == s->filter_params || *end || !(value >= 0 && value <= 1)) {
                av_log(ctx, AV_LOG_ERROR, "frei0r: brightness requires one number from 0 to 1\n");
                return AVERROR(EINVAL);
            }
        }
        /* frei0r 1.8 quantizes the adjustment before building its RGB table. */
        int brightness = (int)((value - 0.5) * 512);
        for (int i = 0; i < 256; i++)
            s->lut[i] = brightness < 0 ? (i * (256 + brightness)) >> 8
                : av_clip_uint8(i + (((256 - i) * brightness) >> 8));
    } else {
        av_log(ctx, AV_LOG_ERROR, "frei0r: only the built-in invert0r and brightness effects are supported\n");
        return AVERROR(EINVAL);
    }
    return 0;
}

static int filter_frame(AVFilterLink *inlink, AVFrame *frame)
{
    const Frei0rContext *s = inlink->dst->priv;
    /* The writable input pad lets FFmpeg reserve/copy shared frames before this loop. */
    for (int y = 0; y < frame->height; y++) {
        uint8_t *pixel = frame->data[0] + y * frame->linesize[0];
        for (int x = 0; x < frame->width; x++, pixel += 4) {
            pixel[0] = s->lut[pixel[0]];
            pixel[1] = s->lut[pixel[1]];
            pixel[2] = s->lut[pixel[2]];
        }
    }
    return ff_filter_frame(inlink->dst->outputs[0], frame);
}

static const AVFilterPad frei0r_inputs[] = {
    { .name = "default", .type = AVMEDIA_TYPE_VIDEO,
      .filter_frame = filter_frame, .flags = AVFILTERPAD_FLAG_NEEDS_WRITABLE },
};

const FFFilter ff_vf_frei0r = {
    .p.name = "frei0r",
    .p.description = NULL_IF_CONFIG_SMALL("Apply built-in frei0r effects."),
    .p.priv_class = &frei0r_class,
    .priv_size = sizeof(Frei0rContext),
    .init = init,
    FILTER_INPUTS(frei0r_inputs),
    FILTER_OUTPUTS(ff_video_default_filterpad),
    FILTER_PIXFMTS(AV_PIX_FMT_RGBA),
};
