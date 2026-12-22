/* SPDX-License-Identifier: LGPL-2.1-or-later */
/* A bounded GraphDef profile for grayscale ResizeNearestNeighbor models.
 * All model and frame storage stays inside the worker's admitted Wasm memory.
 * The host worker deadline and cancellation also cover parsing and pixel loops. */
#include <stddef.h>
#include <limits.h>
#include <stdint.h>
#include <string.h>

#include "libavutil/intreadwrite.h"
#include "libavutil/mem.h"
#include "libavutil/opt.h"
#include "libavutil/imgutils.h"
#include "libavformat/avio.h"
#include "avfilter.h"
#include "filters.h"
#include "video.h"

#define MAX_MODEL_BYTES (1024 * 1024)
#define MAX_NODES 128

typedef struct Bytes { const uint8_t *p; size_t n; } Bytes;
typedef struct Field { unsigned id, wire; uint64_t value; Bytes bytes; } Field;
typedef struct Node {
    Bytes name, op, inputs[2], attrs;
    unsigned input_count;
    int width, height, source, state;
} Node;
typedef struct SRContext {
    const AVClass *class;
    char *model, *input, *output;
    int scale_factor;
    uint8_t *model_data;
    Node nodes[MAX_NODES];
    unsigned count;
    int path[MAX_NODES], steps;
} SRContext;

#define FLAGS (AV_OPT_FLAG_FILTERING_PARAM | AV_OPT_FLAG_VIDEO_PARAM)
static const AVOption sr_options[] = {
    { "model", "GraphDef model in the virtual filesystem", offsetof(SRContext, model), AV_OPT_TYPE_STRING, { .str = NULL }, 0, 0, FLAGS },
    { "input", "Input tensor name", offsetof(SRContext, input), AV_OPT_TYPE_STRING, { .str = NULL }, 0, 0, FLAGS },
    { "output", "Output tensor name", offsetof(SRContext, output), AV_OPT_TYPE_STRING, { .str = NULL }, 0, 0, FLAGS },
    { "scale_factor", "Fallback scale (model dimensions take precedence)", offsetof(SRContext, scale_factor), AV_OPT_TYPE_INT, { .i64 = 2 }, 2, 4, FLAGS },
    { NULL }
};
AVFILTER_DEFINE_CLASS(sr);

static int varint(Bytes *b, uint64_t *value)
{
    *value = 0;
    for (int shift = 0; shift < 70 && b->n; shift += 7) {
        uint8_t v = *b->p++; b->n--;
        if (shift == 63 && v > 1) return AVERROR_INVALIDDATA;
        *value |= (uint64_t)(v & 127) << shift;
        if (!(v & 128)) return 0;
    }
    return AVERROR_INVALIDDATA;
}

static int next(Bytes *b, Field *f)
{
    uint64_t tag, length;
    memset(f, 0, sizeof(*f));
    if (!b->n) return 0;
    if (varint(b, &tag) < 0 || tag < 8 || tag >> 3 > 0x1fffffff) return AVERROR_INVALIDDATA;
    f->id = tag >> 3; f->wire = tag & 7;
    switch (f->wire) {
    case 0: return varint(b, &f->value) < 0 ? AVERROR_INVALIDDATA : 1;
    case 1: length = 8; break;
    case 2: if (varint(b, &length) < 0) return AVERROR_INVALIDDATA; break;
    case 5: length = 4; break;
    default: return AVERROR_INVALIDDATA;
    }
    if (length > b->n) return AVERROR_INVALIDDATA;
    f->bytes = (Bytes){ b->p, length };
    b->p += length; b->n -= length;
    return 1;
}

/* Singular fields must have the expected wire type and cannot be duplicated. */
static int field(Bytes b, unsigned id, unsigned wire, Field *result)
{
    Field f;
    int ret, found = 0;
    memset(result, 0, sizeof(*result));
    while ((ret = next(&b, &f)) > 0) if (f.id == id) {
        if (found || f.wire != wire) return AVERROR_INVALIDDATA;
        *result = f; found = 1;
    }
    return ret < 0 ? ret : found;
}
static int equal(Bytes a, Bytes b) { return a.n == b.n && !memcmp(a.p, b.p, a.n); }
static int text(Bytes b, const char *s) { return equal(b, (Bytes){ (const uint8_t *)s, strlen(s) }); }
static Bytes tensor_name(Bytes name)
{
    if (name.n >= 2 && name.p[name.n - 2] == ':' && name.p[name.n - 1] == '0') name.n -= 2;
    return name;
}
static int attr(Node *node, const char *key, unsigned id, unsigned wire, Field *result)
{
    Bytes b = node->attrs;
    Field f, name, value;
    int ret, found = 0;
    memset(result, 0, sizeof(*result));
    while ((ret = next(&b, &f)) > 0) if (f.id == 5) {
        if (f.wire != 2 || field(f.bytes, 1, 2, &name) != 1 || field(f.bytes, 2, 2, &value) != 1)
            return AVERROR_INVALIDDATA;
        if (text(name.bytes, key)) {
            if (found || field(value.bytes, id, wire, result) != 1) return AVERROR_INVALIDDATA;
            found = 1;
        }
    }
    return ret < 0 ? ret : found;
}

static int shape(Bytes bytes, int64_t *dims, int count)
{
    Field f, size;
    int ret, n = 0;
    while ((ret = next(&bytes, &f)) > 0) {
        if (f.id == 3 && (f.wire != 0 || f.value)) return AVERROR_INVALIDDATA;
        if (f.id != 2) continue;
        if (f.wire != 2 || n >= count || field(f.bytes, 1, 0, &size) != 1) return AVERROR_INVALIDDATA;
        dims[n++] = (int64_t)size.value;
    }
    return ret < 0 || n != count ? AVERROR_INVALIDDATA : 0;
}
static int lookup(SRContext *s, Bytes name)
{
    name = tensor_name(name);
    for (unsigned i = 0; i < s->count; i++) if (equal(name, s->nodes[i].name)) return i;
    return -1;
}

static int parse_model(AVFilterContext *ctx, Bytes bytes)
{
    SRContext *s = ctx->priv;
    Field f, value, dtype, tensor, dims, content;
    int ret, input, output;
    while ((ret = next(&bytes, &f)) > 0) {
        if (f.id != 1) continue; /* Graph versions and function libraries are metadata. */
        if (f.wire != 2 || s->count == MAX_NODES) return AVERROR_INVALIDDATA;
        Node *n = &s->nodes[s->count++];
        n->attrs = f.bytes;
        if (field(f.bytes, 1, 2, &value) != 1 || !value.bytes.n) return AVERROR_INVALIDDATA;
        n->name = value.bytes;
        if (field(f.bytes, 2, 2, &value) != 1) return AVERROR_INVALIDDATA;
        n->op = value.bytes;
        Bytes fields = f.bytes;
        while ((ret = next(&fields, &value)) > 0) if (value.id == 3) {
            if (value.wire != 2 || n->input_count == 2) return AVERROR_INVALIDDATA;
            n->inputs[n->input_count++] = value.bytes;
        }
        if (ret < 0) return ret;
        for (unsigned i = 0; i + 1 < s->count; i++) if (equal(s->nodes[i].name, n->name)) return AVERROR_INVALIDDATA;
        if (text(n->op, "Placeholder")) {
            int64_t sizes[4];
            if (n->input_count || attr(n, "dtype", 6, 0, &dtype) != 1 || dtype.value != 1 ||
                attr(n, "shape", 7, 2, &dims) != 1 || shape(dims.bytes, sizes, 4) < 0 ||
                sizes[0] != 1 || sizes[3] != 1 ||
                (sizes[1] != -1 && (sizes[1] <= 0 || sizes[1] > INT_MAX)) ||
                (sizes[2] != -1 && (sizes[2] <= 0 || sizes[2] > INT_MAX))) return AVERROR_INVALIDDATA;
            n->height = sizes[1]; n->width = sizes[2];
        } else if (text(n->op, "Const")) {
            int64_t sizes[1];
            if (n->input_count || attr(n, "dtype", 6, 0, &dtype) != 1 || dtype.value != 3 ||
                attr(n, "value", 8, 2, &tensor) != 1 ||
                field(tensor.bytes, 1, 0, &dtype) != 1 || dtype.value != 3 ||
                field(tensor.bytes, 2, 2, &dims) != 1 || shape(dims.bytes, sizes, 1) < 0 || sizes[0] != 2 ||
                field(tensor.bytes, 4, 2, &content) != 1 || content.bytes.n != 8) return AVERROR_INVALIDDATA;
            n->height = AV_RL32(content.bytes.p); n->width = AV_RL32(content.bytes.p + 4);
            if (n->height <= 0 || n->width <= 0 || av_image_check_size(n->width, n->height, 0, ctx) < 0)
                return AVERROR_INVALIDDATA;
        } else if (text(n->op, "ResizeNearestNeighbor")) {
            if (n->input_count != 2 || attr(n, "T", 6, 0, &dtype) != 1 || dtype.value != 1) return AVERROR_INVALIDDATA;
            for (int i = 0; i < 2; i++) {
                ret = attr(n, i ? "half_pixel_centers" : "align_corners", 5, 0, &value);
                if (ret < 0) return ret;
                if (ret && value.value) {
                    av_log(ctx, AV_LOG_ERROR, "sr: unsupported resize coordinate mode\n");
                    return AVERROR(ENOSYS);
                }
            }
        } else {
            av_log(ctx, AV_LOG_ERROR, "sr: unsupported graph operation %.*s\n", (int)n->op.n, n->op.p);
            return AVERROR(ENOSYS);
        }
    }
    if (ret < 0) return ret;
    input = lookup(s, (Bytes){ (const uint8_t *)s->input, strlen(s->input) });
    output = lookup(s, (Bytes){ (const uint8_t *)s->output, strlen(s->output) });
    if (input < 0 || output < 0 || !text(s->nodes[input].op, "Placeholder")) return AVERROR_INVALIDDATA;
    for (unsigned i = 0; i < s->count; i++) {
        Node *n = &s->nodes[i];
        if (text(n->op, "Placeholder") && (int)i != input) return AVERROR_INVALIDDATA;
        if (!text(n->op, "ResizeNearestNeighbor")) continue;
        int size = lookup(s, n->inputs[1]);
        n->source = lookup(s, n->inputs[0]);
        if (size < 0 || n->source < 0 || !text(s->nodes[size].op, "Const") ||
            text(s->nodes[n->source].op, "Const")) return AVERROR_INVALIDDATA;
        n->width = s->nodes[size].width; n->height = s->nodes[size].height;
    }
    while (output != input) {
        Node *n = &s->nodes[output];
        if (!text(n->op, "ResizeNearestNeighbor") || n->state || s->steps == MAX_NODES) return AVERROR_INVALIDDATA;
        n->state = 1;
        s->path[s->steps++] = output;
        output = n->source;
    }
    if (!s->steps) return AVERROR_INVALIDDATA;
    return 0;
}

static av_cold int init(AVFilterContext *ctx)
{
    SRContext *s = ctx->priv;
    AVIOContext *io = NULL;
    int ret;
    int64_t size;
    if (!s->model || !s->input || !s->output) return AVERROR(EINVAL);
    ret = avio_open2(&io, s->model, AVIO_FLAG_READ, NULL, NULL);
    if (ret < 0) return ret;
    size = avio_size(io);
    if (size <= 0 || size > MAX_MODEL_BYTES) {
        av_log(ctx, AV_LOG_ERROR, "sr: model must contain at most %d bytes\n", MAX_MODEL_BYTES);
        ret = AVERROR(EINVAL);
        goto done;
    }
    s->model_data = av_malloc(size);
    if (!s->model_data) { ret = AVERROR(ENOMEM); goto done; }
    ret = avio_read(io, s->model_data, size);
    if (ret != size) { ret = AVERROR_INVALIDDATA; goto done; }
    ret = parse_model(ctx, (Bytes){ s->model_data, size });
    if (ret < 0) av_log(ctx, AV_LOG_ERROR, "sr: invalid or unsupported GraphDef model\n");
 done:
    avio_closep(&io);
    return ret;
}
static av_cold void uninit(AVFilterContext *ctx)
{
    SRContext *s = ctx->priv;
    av_freep(&s->model_data);
}
static int config_output(AVFilterLink *outlink)
{
    AVFilterContext *ctx = outlink->src;
    SRContext *s = ctx->priv;
    AVFilterLink *inlink = ctx->inputs[0];
    Node *input = &s->nodes[lookup(s, (Bytes){ (const uint8_t *)s->input, strlen(s->input) })];
    Node *output = &s->nodes[s->path[0]];
    if ((input->width != -1 && input->width != inlink->w) ||
        (input->height != -1 && input->height != inlink->h)) return AVERROR(EINVAL);
    outlink->w = output->width; outlink->h = output->height;
    outlink->time_base = inlink->time_base;
    outlink->sample_aspect_ratio = inlink->sample_aspect_ratio;
    ff_filter_link(outlink)->frame_rate = ff_filter_link(inlink)->frame_rate;
    return 0;
}
static int filter_frame(AVFilterLink *inlink, AVFrame *frame)
{
    SRContext *s = inlink->dst->priv;
    AVFilterLink *outlink = inlink->dst->outputs[0];
    /* Nearest-neighbor selection commutes with gray8 -> float -> gray8, so no
     * float tensor is needed. Each intermediate still gets its own bounded frame. */
    for (int step = s->steps - 1; step >= 0; step--) {
        Node *n = &s->nodes[s->path[step]];
        AVFrame *out = ff_get_video_buffer(outlink, n->width, n->height);
        int ret;
        if (!out) { av_frame_free(&frame); return AVERROR(ENOMEM); }
        ret = av_frame_copy_props(out, frame);
        if (ret < 0) { av_frame_free(&frame); av_frame_free(&out); return ret; }
        for (int y = 0; y < n->height; y++) {
            /* TensorFlow computes the scale in float32. */
            int sy = FFMIN((int)(y * ((float)frame->height / n->height)), frame->height - 1);
            const uint8_t *src = frame->data[0] + (ptrdiff_t)sy * frame->linesize[0];
            uint8_t *dst = out->data[0] + (ptrdiff_t)y * out->linesize[0];
            for (int x = 0; x < n->width; x++) {
                int sx = FFMIN((int)(x * ((float)frame->width / n->width)), frame->width - 1);
                dst[x] = src[sx];
            }
        }
        av_frame_free(&frame);
        frame = out;
    }
    return ff_filter_frame(outlink, frame);
}
static const AVFilterPad sr_inputs[] = {
    { .name = "default", .type = AVMEDIA_TYPE_VIDEO, .filter_frame = filter_frame },
};
static const AVFilterPad sr_outputs[] = {
    { .name = "default", .type = AVMEDIA_TYPE_VIDEO, .config_props = config_output },
};
const FFFilter ff_vf_sr = {
    .p.name = "sr",
    .p.description = NULL_IF_CONFIG_SMALL("Resize grayscale video with a bounded GraphDef model."),
    .p.priv_class = &sr_class,
    .priv_size = sizeof(SRContext),
    .init = init, .uninit = uninit,
    FILTER_INPUTS(sr_inputs), FILTER_OUTPUTS(sr_outputs), FILTER_PIXFMTS(AV_PIX_FMT_GRAY8),
};
