/* SPDX-License-Identifier: MIT
 * Portable frei0r onecol0r source, without a host plugin loader.
 */
#include <stdio.h>
#include <string.h>
#include "libavutil/imgutils.h"
#include "libavutil/opt.h"
#include "libavutil/parseutils.h"
#include "avfilter.h"
#include "filters.h"
#include "video.h"

typedef struct Onecol0rContext {
    const AVClass *class;
    int w, h;
    AVRational framerate;
    char *filter_name;
    char *filter_params;
    uint8_t rgba[4];
    int64_t pts;
} Onecol0rContext;

#define OFFSET(x) offsetof(Onecol0rContext, x)
#define FLAGS AV_OPT_FLAG_VIDEO_PARAM | AV_OPT_FLAG_FILTERING_PARAM
static const AVOption frei0r_src_options[] = {
    { "size", "Dimensions of the generated video", OFFSET(w), AV_OPT_TYPE_IMAGE_SIZE, { .str = "320x240" }, .flags = FLAGS },
    { "framerate", NULL, OFFSET(framerate), AV_OPT_TYPE_VIDEO_RATE, { .str = "25" }, 0, INT_MAX, FLAGS },
    { "filter_name", NULL, OFFSET(filter_name), AV_OPT_TYPE_STRING, .flags = FLAGS },
    { "filter_params", NULL, OFFSET(filter_params), AV_OPT_TYPE_STRING, { .str = "black" }, .flags = FLAGS },
    { NULL }
};

AVFILTER_DEFINE_CLASS(frei0r_src);

static av_cold int init(AVFilterContext *ctx)
{
    Onecol0rContext *s = ctx->priv;
    float rgb[3];
    if (!s->filter_name || strcmp(s->filter_name, "onecol0r")) {
        av_log(ctx, AV_LOG_ERROR, "frei0r_src supports only onecol0r\n");
        return AVERROR(EINVAL);
    }
    if (sscanf(s->filter_params, "%f/%f/%f", &rgb[0], &rgb[1], &rgb[2]) == 3) {
        for (int i = 0; i < 3; i++) {
            if (!(rgb[i] >= 0 && rgb[i] <= 1))
                return AVERROR(EINVAL);
            s->rgba[i] = rgb[i] * 255;
        }
    } else if (av_parse_color(s->rgba, s->filter_params, -1, ctx) < 0) {
        return AVERROR(EINVAL);
    }
    /* onecol0r always generates opaque pixels. */
    s->rgba[3] = 255;
    return av_image_check_size(s->w, s->h, 0, ctx);
}

static int config_props(AVFilterLink *outlink)
{
    Onecol0rContext *s = outlink->src->priv;
    outlink->w = s->w;
    outlink->h = s->h;
    outlink->time_base = av_inv_q(s->framerate);
    outlink->sample_aspect_ratio = (AVRational){ 1, 1 };
    ff_filter_link(outlink)->frame_rate = s->framerate;
    return 0;
}

static int activate(AVFilterContext *ctx)
{
    Onecol0rContext *s = ctx->priv;
    AVFilterLink *outlink = ctx->outputs[0];
    AVFrame *frame;
    if (!ff_outlink_frame_wanted(outlink))
        return FFERROR_NOT_READY;
    frame = ff_get_video_buffer(outlink, s->w, s->h);
    if (!frame)
        return AVERROR(ENOMEM);
    for (int y = 0; y < s->h; y++) {
        uint8_t *row = frame->data[0] + y * frame->linesize[0];
        for (int x = 0; x < s->w; x++)
            memcpy(row + x * 4, s->rgba, 4);
    }
    frame->pts = s->pts++;
    frame->duration = 1;
    frame->flags |= AV_FRAME_FLAG_KEY;
    frame->sample_aspect_ratio = outlink->sample_aspect_ratio;
    return ff_filter_frame(outlink, frame);
}

static const AVFilterPad outputs[] = {
    { .name = "default", .type = AVMEDIA_TYPE_VIDEO, .config_props = config_props }
};

const FFFilter ff_vsrc_frei0r_src = {
    .p.name = "frei0r_src",
    .p.description = NULL_IF_CONFIG_SMALL("Generate a portable frei0r onecol0r source."),
    .p.priv_class = &frei0r_src_class,
    .priv_size = sizeof(Onecol0rContext),
    .init = init,
    .activate = activate,
    FILTER_OUTPUTS(outputs),
    FILTER_SINGLE_PIXFMT(AV_PIX_FMT_RGBA),
};
