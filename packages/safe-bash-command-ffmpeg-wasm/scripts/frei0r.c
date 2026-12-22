/* SPDX-License-Identifier: LGPL-2.1-or-later */
/* Built-in frei0r invert0r: no dynamic plugin loading in the Wasm runtime. */
#include <stddef.h>
#include <string.h>

#include "libavutil/opt.h"
#include "avfilter.h"
#include "filters.h"
#include "video.h"

typedef struct Frei0rContext {
    const AVClass *class;
    char *filter_name;
    char *filter_params;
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
    if (!s->filter_name || strcmp(s->filter_name, "invert0r")) {
        av_log(ctx, AV_LOG_ERROR, "frei0r: only the built-in invert0r effect is supported\n");
        return AVERROR(EINVAL);
    }
    if (s->filter_params && *s->filter_params) {
        av_log(ctx, AV_LOG_ERROR, "frei0r: invert0r takes no parameters\n");
        return AVERROR(EINVAL);
    }
    return 0;
}

static int filter_frame(AVFilterLink *inlink, AVFrame *frame)
{
    /* The writable input pad lets FFmpeg reserve/copy shared frames before this loop. */
    for (int y = 0; y < frame->height; y++) {
        uint8_t *pixel = frame->data[0] + y * frame->linesize[0];
        for (int x = 0; x < frame->width; x++, pixel += 4) {
            pixel[0] = 255 - pixel[0];
            pixel[1] = 255 - pixel[1];
            pixel[2] = 255 - pixel[2];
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
    .p.description = NULL_IF_CONFIG_SMALL("Apply the built-in frei0r invert0r effect."),
    .p.priv_class = &frei0r_class,
    .priv_size = sizeof(Frei0rContext),
    .init = init,
    FILTER_INPUTS(frei0r_inputs),
    FILTER_OUTPUTS(ff_video_default_filterpad),
    FILTER_PIXFMTS(AV_PIX_FMT_RGBA),
};
