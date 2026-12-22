/* SPDX-License-Identifier: LGPL-2.1-or-later */
/* Portable float32 NHWC GraphDef subset. Unary, elementwise graphs can be
 * compiled to 256 RGB values: no frame-sized input/intermediate tensors. */
#include <math.h>
#include <stdio.h>
#include <string.h>

#include "libavutil/opt.h"
#include "libavutil/mem.h"
#include "avfilter.h"
#include "filters.h"
#include "video.h"

#define MODEL_BYTES 65536
#define MODEL_NODES 128

typedef struct Slice { const uint8_t *data; size_t size; } Slice;
typedef struct Field { unsigned tag, wire; uint64_t number; Slice bytes; } Field;
typedef struct Node {
    Slice name, op, input;
    int dtype, shape, type;
    int64_t dims[4];
} Node;
typedef struct DerainContext {
    const AVClass *class;
    char *model, *input, *output;
    uint8_t lut[256];
    int64_t height, width;
} DerainContext;

static int varint(Slice *s, uint64_t *value)
{
    *value = 0;
    for (unsigned shift = 0; shift < 64 && s->size; shift += 7) {
        unsigned byte = *s->data++;
        s->size--;
        if (shift == 63 && byte > 1) return AVERROR_INVALIDDATA;
        *value |= (uint64_t)(byte & 127) << shift;
        if (!(byte & 128)) return 0;
    }
    return AVERROR_INVALIDDATA;
}

static int field(Slice *s, Field *f)
{
    uint64_t key, size = 0;
    memset(f, 0, sizeof(*f));
    if (varint(s, &key) < 0 || key >> 3 == 0 || key >> 3 > 0x1fffffff)
        return AVERROR_INVALIDDATA;
    f->tag = key >> 3;
    f->wire = key & 7;
    if (f->wire == 0) return varint(s, &f->number);
    if (f->wire == 2) {
        if (varint(s, &size) < 0) return AVERROR_INVALIDDATA;
    } else if (f->wire == 1) size = 8;
    else if (f->wire == 5) size = 4;
    else return AVERROR_INVALIDDATA;
    if (size > s->size) return AVERROR_INVALIDDATA;
    f->bytes = (Slice){ s->data, size };
    s->data += size;
    s->size -= size;
    return 0;
}

static int equal(Slice s, const char *text)
{
    return s.size == strlen(text) && !memcmp(s.data, text, s.size);
}

static int same(Slice a, Slice b)
{
    return a.size == b.size && !memcmp(a.data, b.data, a.size);
}

static Slice tensor(Slice name)
{
    if (name.size > 2 && name.data[name.size - 2] == ':' && name.data[name.size - 1] == '0')
        name.size -= 2;
    return name;
}

static int shape(Slice s, Node *node)
{
    int dimensions = 0;
    while (s.size) {
        Field f;
        if (field(&s, &f) < 0 || f.tag != 2 || f.wire != 2 || dimensions == 4)
            return AVERROR_INVALIDDATA;
        Slice dim = f.bytes;
        if (field(&dim, &f) < 0 || f.tag != 1 || f.wire != 0 || dim.size ||
            (f.number != UINT64_MAX && (f.number == 0 || f.number > INT_MAX)))
            return AVERROR_INVALIDDATA;
        node->dims[dimensions++] = f.number == UINT64_MAX ? -1 : (int64_t)f.number;
    }
    if (dimensions != 4 || node->dims[0] != 1 || node->dims[3] != 3)
        return AVERROR_INVALIDDATA;
    return 0;
}

static int attribute(Slice s, Node *node)
{
    Slice key = {0}, value = {0};
    while (s.size) {
        Field f;
        if (field(&s, &f) < 0 || f.wire != 2) return AVERROR_INVALIDDATA;
        if (f.tag == 1 && !key.data) key = f.bytes;
        else if (f.tag == 2 && !value.data) value = f.bytes;
        else return AVERROR_INVALIDDATA;
    }
    if (!key.size || !value.size) return AVERROR_INVALIDDATA;
    Field f;
    if (field(&value, &f) < 0 || value.size) return AVERROR_INVALIDDATA;
    if (equal(key, "dtype") || equal(key, "T")) {
        int *flag = equal(key, "dtype") ? &node->dtype : &node->type;
        if (*flag || f.tag != 6 || f.wire != 0 || f.number != 1) return AVERROR_INVALIDDATA;
        *flag = 1; /* DT_FLOAT */
        return 0;
    }
    if (equal(key, "shape") && !node->shape && f.tag == 7 && f.wire == 2) {
        node->shape = 1;
        return shape(f.bytes, node);
    }
    return AVERROR_INVALIDDATA;
}

static int parse_node(Slice s, Node *node)
{
    while (s.size) {
        Field f;
        if (field(&s, &f) < 0 || f.wire != 2) return AVERROR_INVALIDDATA;
        if (f.tag == 1 && !node->name.data) node->name = f.bytes;
        else if (f.tag == 2 && !node->op.data) node->op = f.bytes;
        else if (f.tag == 3 && !node->input.data) node->input = f.bytes;
        else if (f.tag == 4 && !f.bytes.size) {} /* No device placement. */
        else if (f.tag == 5) {
            if (attribute(f.bytes, node) < 0) return AVERROR_INVALIDDATA;
        } else return AVERROR_INVALIDDATA;
    }
    if (!node->name.size || node->name.size > 255 ||
        memchr(node->name.data, 0, node->name.size) ||
        memchr(node->name.data, ':', node->name.size) || node->name.data[0] == '^')
        return AVERROR_INVALIDDATA;
    if (equal(node->op, "Placeholder"))
        return node->dtype && node->shape && !node->type && !node->input.data ? 0 : AVERROR_INVALIDDATA;
    if (equal(node->op, "Square") || equal(node->op, "Identity"))
        return node->type && node->input.size && !node->dtype && !node->shape ? 0 : AVERROR_INVALIDDATA;
    return AVERROR(ENOSYS);
}

static int find_node(Node *nodes, int count, Slice name)
{
    name = tensor(name);
    for (int i = 0; i < count; i++)
        if (same(nodes[i].name, name)) return i;
    return -1;
}

static int compile_model(AVFilterContext *ctx, Slice graph)
{
    DerainContext *s = ctx->priv;
    Node nodes[MODEL_NODES] = {0};
    int count = 0, input, output, squares = 0;
    while (graph.size) {
        Field f;
        int result;
        if (field(&graph, &f) < 0) return AVERROR_INVALIDDATA;
        if (f.tag == 4 && f.wire == 2) continue; /* GraphDef VersionDef. */
        if (f.tag != 1 || f.wire != 2 || count == MODEL_NODES) return AVERROR_INVALIDDATA;
        if ((result = parse_node(f.bytes, &nodes[count])) < 0) {
            av_log(ctx, AV_LOG_ERROR, "%s: unsupported or malformed GraphDef node; only float32 Placeholder, Square and Identity are supported\n", ctx->filter->name);
            return result;
        }
        for (int i = 0; i < count; i++)
            if (same(nodes[i].name, nodes[count].name)) return AVERROR_INVALIDDATA;
        count++;
    }
    input = find_node(nodes, count, (Slice){ (const uint8_t *)s->input, strlen(s->input) });
    output = find_node(nodes, count, (Slice){ (const uint8_t *)s->output, strlen(s->output) });
    if (input < 0 || output < 0 || !equal(nodes[input].op, "Placeholder")) return AVERROR_INVALIDDATA;
    s->height = nodes[input].dims[1];
    s->width = nodes[input].dims[2];
    /* Validate every path, including unused nodes, without recursion. This also
     * rejects cycles, missing tensors, control edges and additional inputs. */
    for (int i = 0; i < count; i++) {
        int cursor = i, steps = 0, path_squares = 0;
        while (cursor != input) {
            if (cursor < 0 || ++steps >= count || equal(nodes[cursor].op, "Placeholder"))
                return AVERROR_INVALIDDATA;
            path_squares += equal(nodes[cursor].op, "Square");
            cursor = find_node(nodes, count, nodes[cursor].input);
        }
        if (i == output) squares = path_squares;
    }
    for (int i = 0; i < 256; i++) {
        float value = (float)i / 255.0f;
        for (int j = 0; j < squares; j++) value = value * value;
        s->lut[i] = (uint8_t)floorf(value * 255.0f + 0.5f);
    }
    return 0;
}

static av_cold int init(AVFilterContext *ctx)
{
    DerainContext *s = ctx->priv;
    uint8_t *bytes;
    size_t size;
    int result;
    FILE *file;
    if (!s->model || !s->input || !s->output) {
        av_log(ctx, AV_LOG_ERROR, "%s: model, input and output are required\n", ctx->filter->name);
        return AVERROR(EINVAL);
    }
    file = fopen(s->model, "rb");
    if (!file) return AVERROR(errno);
    bytes = av_malloc(MODEL_BYTES + 1);
    if (!bytes) { fclose(file); return AVERROR(ENOMEM); }
    size = fread(bytes, 1, MODEL_BYTES + 1, file);
    result = ferror(file) ? AVERROR(EIO) : 0;
    fclose(file);
    if (!result && (!size || size > MODEL_BYTES)) result = AVERROR_INVALIDDATA;
    if (!result) result = compile_model(ctx, (Slice){ bytes, size });
    av_free(bytes);
    if (result < 0)
        av_log(ctx, AV_LOG_ERROR, "%s: invalid or unsupported model/tensors (limit: %d bytes, %d nodes)\n", ctx->filter->name, MODEL_BYTES, MODEL_NODES);
    return result;
}

static int config_input(AVFilterLink *link)
{
    DerainContext *s = link->dst->priv;
    if ((s->width != -1 && s->width != link->w) || (s->height != -1 && s->height != link->h)) {
        av_log(link->dst, AV_LOG_ERROR, "%s: model shape does not match RGB24 frame\n", link->dst->filter->name);
        return AVERROR(EINVAL);
    }
    return 0;
}

static int filter_frame(AVFilterLink *link, AVFrame *frame)
{
    DerainContext *s = link->dst->priv;
    for (int y = 0; y < frame->height; y++) {
        uint8_t *pixel = frame->data[0] + (ptrdiff_t)y * frame->linesize[0];
        for (int x = 0; x < frame->width; x++, pixel += 3) {
            pixel[0] = s->lut[pixel[0]];
            pixel[1] = s->lut[pixel[1]];
            pixel[2] = s->lut[pixel[2]];
        }
    }
    return ff_filter_frame(link->dst->outputs[0], frame);
}

#define FLAGS AV_OPT_FLAG_FILTERING_PARAM | AV_OPT_FLAG_VIDEO_PARAM
static const AVOption derain_options[] = {
    { "model", "Portable GraphDef model", offsetof(DerainContext, model), AV_OPT_TYPE_STRING, { .str = NULL }, 0, 0, FLAGS },
    { "input", "Input tensor name", offsetof(DerainContext, input), AV_OPT_TYPE_STRING, { .str = NULL }, 0, 0, FLAGS },
    { "output", "Output tensor name", offsetof(DerainContext, output), AV_OPT_TYPE_STRING, { .str = NULL }, 0, 0, FLAGS },
    { NULL }
};
AVFILTER_DEFINE_CLASS(derain);

static const AVFilterPad derain_inputs[] = {
    { .name = "default", .type = AVMEDIA_TYPE_VIDEO, .filter_frame = filter_frame,
      .config_props = config_input, .flags = AVFILTERPAD_FLAG_NEEDS_WRITABLE },
};
const FFFilter ff_vf_derain = {
    .p.name = "derain",
    .p.description = NULL_IF_CONFIG_SMALL("Apply a portable Square/Identity GraphDef to RGB24."),
    .p.priv_class = &derain_class,
    .p.flags = AVFILTER_FLAG_SUPPORT_TIMELINE_GENERIC,
    .priv_size = sizeof(DerainContext),
    .init = init,
    FILTER_INPUTS(derain_inputs),
    FILTER_OUTPUTS(ff_video_default_filterpad),
    FILTER_SINGLE_PIXFMT(AV_PIX_FMT_RGB24),
};

#define dnn_processing_options derain_options
AVFILTER_DEFINE_CLASS(dnn_processing);

const FFFilter ff_vf_dnn_processing = {
    .p.name = "dnn_processing",
    .p.description = NULL_IF_CONFIG_SMALL("Apply a portable Square/Identity GraphDef to RGB24."),
    .p.priv_class = &dnn_processing_class,
    .priv_size = sizeof(DerainContext),
    .init = init,
    FILTER_INPUTS(derain_inputs),
    FILTER_OUTPUTS(ff_video_default_filterpad),
    FILTER_SINGLE_PIXFMT(AV_PIX_FMT_RGB24),
};
