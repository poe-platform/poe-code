/* SPDX-License-Identifier: LGPL-2.1-or-later */
/* Bounded OpenVINO IR analytics profile, evaluated inside the media worker. */
#include <expat.h>
#include <math.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include "libavutil/avstring.h"
#include "libavutil/detection_bbox.h"
#include "libavutil/intreadwrite.h"
#include "libavutil/opt.h"
#include "libavutil/mem.h"
#include "libswscale/swscale.h"
#include "avfilter.h"
#include "filters.h"
#include "video.h"

#define MODEL_BYTES (1024 * 1024)
#define NODES 128
#define VALUES (1024 * 1024)
#define TOTAL_VALUES (4 * VALUES)
#define FRAME_PIXELS (4 * 1024 * 1024)

enum { PARAMETER, CONSTANT, MEAN, MULTIPLY, ADD, RESULT };
typedef struct Node {
    int id, op, port, inputs[2], input_ports[2], input_count, rank, dims[4], count;
    int integer, offset, bytes, state, data;
    int input_rank[2], input_dims[2][4], input_integer[2];
    char shape[128];
    char name[256], output[256];
    float *values;
} Node;
typedef struct Edge { int from, port, to, input; } Edge;
typedef struct AnalyticsContext {
    const AVClass *class;
    char *model, *input, *output, *backend_configs, *labels_filename, *target;
    int backend;
    float confidence;
    Node nodes[NODES];
    Edge edges[NODES * 2];
    int count, edge_count, parameter, result, order[NODES], order_count;
    char *labels;
    uint8_t *rgb;
    XML_Parser parser;
    int depth, layer, direction, in_dim, error;
    char tags[16][16];
    char dim[32];
    size_t dim_length;
} AnalyticsContext;

static const char *attr(const char **attrs, const char *name)
{
    for (; *attrs; attrs += 2) if (!strcmp(attrs[0], name)) return attrs[1];
    return "";
}
static int number(const char *s)
{
    char *end;
    errno = 0;
    long value = strtol(s, &end, 10);
    return errno || !*s || *end || value < 0 || value > INT_MAX ? -1 : value;
}
static void XMLCALL start(void *opaque, const char *tag, const char **attrs)
{
    AnalyticsContext *s = opaque;
    Node *n = s->layer >= 0 ? &s->nodes[s->layer] : NULL;
    const char *parent = s->depth ? s->tags[s->depth - 1] : "";
    int valid = !strcmp(tag, "net") ? !s->depth :
        !strcmp(tag, "layers") || !strcmp(tag, "edges") || !strcmp(tag, "rt_info") ? !strcmp(parent, "net") :
        !strcmp(tag, "layer") ? !strcmp(parent, "layers") :
        !strcmp(tag, "data") || !strcmp(tag, "input") || !strcmp(tag, "output") ? !strcmp(parent, "layer") :
        !strcmp(tag, "port") ? !strcmp(parent, "input") || !strcmp(parent, "output") :
        !strcmp(tag, "dim") ? !strcmp(parent, "port") :
        !strcmp(tag, "edge") ? !strcmp(parent, "edges") : 0;
    if (!valid || s->depth == 16 || strlen(tag) >= sizeof(s->tags[0])) s->error = 1;
    if (s->error) { XML_StopParser(s->parser, XML_FALSE); return; }
    av_strlcpy(s->tags[s->depth++], tag, sizeof(s->tags[0]));
    if (!strcmp(tag, "net")) {
        if (s->depth != 1 || strcmp(attr(attrs, "version"), "11")) s->error = 1;
    } else if (!strcmp(tag, "layer")) {
        static const char *ops[] = {"Parameter", "Const", "ReduceMean", "Multiply", "Add", "Result"};
        if (n || s->count == NODES || s->depth != 3) { s->error = 1; return; }
        s->layer = s->count++;
        n = &s->nodes[s->layer];
        n->id = number(attr(attrs, "id"));
        n->op = -1; n->port = -1;
        n->inputs[0] = n->inputs[1] = -1;
        for (int i = 0; i < FF_ARRAY_ELEMS(ops); i++) if (!strcmp(attr(attrs, "type"), ops[i])) n->op = i;
        if (strcmp(attr(attrs, "version"), "opset1") || n->id < 0 || n->op < 0 || strlen(attr(attrs, "name")) >= sizeof(n->name)) s->error = 1;
        av_strlcpy(n->name, attr(attrs, "name"), sizeof(n->name));
    } else if (!strcmp(tag, "data") && n) {
        if (n->data++) { s->error = 1; return; }
        if (n->op == PARAMETER || n->op == CONSTANT) {
            const char *type = attr(attrs, "element_type");
            if (strlen(attr(attrs, "shape")) >= sizeof(n->shape)) s->error = 1;
            av_strlcpy(n->shape, attr(attrs, "shape"), sizeof(n->shape));
            n->integer = !strcmp(type, "i64");
            if (strcmp(type, "f32") && !(n->op == CONSTANT && n->integer)) s->error = 1;
            if (n->op == CONSTANT) {
                n->offset = number(attr(attrs, "offset")); n->bytes = number(attr(attrs, "size"));
                if (n->offset < 0 || n->bytes < 0 || n->offset > MODEL_BYTES - n->bytes) s->error = 1;
            }
        } else if (n->op == MEAN) {
            if (strcmp(attr(attrs, "keep_dims"), "true")) s->error = 1;
        } else if (n->op == MULTIPLY || n->op == ADD) {
            if (strcmp(attr(attrs, "auto_broadcast"), "numpy")) s->error = 1;
        }
    } else if ((!strcmp(tag, "input") || !strcmp(tag, "output")) && n) {
        s->direction = !strcmp(tag, "output") ? 2 : 1;
    } else if (!strcmp(tag, "port") && n) {
        int id = number(attr(attrs, "id"));
        const char *precision = attr(attrs, "precision");
        int integer = !strcmp(precision, "I64");
        if (!integer && strcmp(precision, "FP32")) s->error = 1;
        if (id < 0) s->error = 1;
        if (s->direction == 2) {
            if (n->port >= 0) s->error = 1;
            n->port = id;
            if (integer != n->integer) s->error = 1;
            if (strlen(attr(attrs, "names")) >= sizeof(n->output)) s->error = 1;
            av_strlcpy(n->output, attr(attrs, "names"), sizeof(n->output));
        } else if (s->direction == 1) {
            if (n->input_count == 2) s->error = 1;
            else {
                if (n->input_count && n->input_ports[0] == id) s->error = 1;
                n->input_integer[n->input_count] = integer;
                n->input_ports[n->input_count++] = id;
            }
        } else s->error = 1;
    } else if (!strcmp(tag, "dim") && n) {
        s->in_dim = 1; s->dim_length = 0;
    } else if (!strcmp(tag, "edge")) {
        if (s->edge_count == NODES * 2 || s->depth != 3) { s->error = 1; return; }
        s->edges[s->edge_count++] = (Edge){number(attr(attrs, "from-layer")), number(attr(attrs, "from-port")),
            number(attr(attrs, "to-layer")), number(attr(attrs, "to-port"))};
    }
}
static void XMLCALL characters(void *opaque, const char *text, int length)
{
    AnalyticsContext *s = opaque;
    if (s->error || !s->in_dim) return;
    if (length >= sizeof(s->dim) - s->dim_length) { s->error = 1; return; }
    memcpy(s->dim + s->dim_length, text, length); s->dim_length += length;
}
static void XMLCALL end(void *opaque, const char *tag)
{
    AnalyticsContext *s = opaque;
    if (s->error) return;
    if (!strcmp(tag, "dim") && s->in_dim) {
        Node *n = &s->nodes[s->layer];
        s->dim[s->dim_length] = 0;
        int size = number(s->dim);
        int *rank = s->direction == 2 ? &n->rank : &n->input_rank[n->input_count - 1];
        int *dims = s->direction == 2 ? n->dims : n->input_dims[n->input_count - 1];
        if (*rank == 4 || size <= 0) s->error = 1;
        else dims[(*rank)++] = size;
        s->in_dim = 0;
    }
    if (!strcmp(tag, "layer")) s->layer = -1;
    if (!strcmp(tag, "input") || !strcmp(tag, "output")) s->direction = 0;
    s->depth--;
}
static void XMLCALL doctype(void *opaque, const char *name, const char *system, const char *public, int subset)
{
    AnalyticsContext *s = opaque;
    s->error = 1; XML_StopParser(s->parser, XML_FALSE);
}
static int read_file(const char *path, uint8_t **bytes)
{
    FILE *file = fopen(path, "rb");
    long size;
    if (!file) return AVERROR(ENOENT);
    if (fseek(file, 0, SEEK_END) || (size = ftell(file)) < 0 || size > MODEL_BYTES || fseek(file, 0, SEEK_SET)) {
        fclose(file); return AVERROR_INVALIDDATA;
    }
    *bytes = av_malloc(size + 1);
    if (!*bytes) { fclose(file); return AVERROR(ENOMEM); }
    int ok = fread(*bytes, 1, size, file) == size;
    fclose(file); (*bytes)[size] = 0;
    return ok ? size : AVERROR_INVALIDDATA;
}
static int node_index(AnalyticsContext *s, int id)
{
    for (int i = 0; i < s->count; i++) if (s->nodes[i].id == id) return i;
    return -1;
}
static int visit(AnalyticsContext *s, int index)
{
    Node *n = &s->nodes[index];
    if (n->state == 1) return AVERROR_INVALIDDATA;
    if (n->state == 2) return 0;
    n->state = 1;
    for (int i = 0; i < n->input_count; i++)
        if (n->inputs[i] < 0 || visit(s, n->inputs[i]) < 0) return AVERROR_INVALIDDATA;
    n->state = 2; s->order[s->order_count++] = index;
    return 0;
}
static int init(AVFilterContext *ctx)
{
    AnalyticsContext *s = ctx->priv;
    uint8_t *xml = NULL, *weights = NULL;
    char *path = NULL;
    int ret = AVERROR_INVALIDDATA, size, weight_size, total = 0;
    s->layer = s->parameter = s->result = -1;
    if (!s->model || !s->input || !s->output || s->backend != 2 ||
        (s->backend_configs && strcmp(s->backend_configs, "layout=nchw"))) goto done;
    size = read_file(s->model, &xml);
    if (size < 0) goto done;
    s->parser = XML_ParserCreate(NULL);
    if (!s->parser) { ret = AVERROR(ENOMEM); goto done; }
    XML_SetUserData(s->parser, s); XML_SetElementHandler(s->parser, start, end);
    XML_SetCharacterDataHandler(s->parser, characters); XML_SetStartDoctypeDeclHandler(s->parser, doctype);
    int parsed = XML_Parse(s->parser, (char *)xml, size, XML_TRUE);
    XML_ParserFree(s->parser); s->parser = NULL;
    if (!parsed || s->error || !s->count) goto done;
    size_t length = strlen(s->model);
    if (length < 4 || strcmp(s->model + length - 4, ".xml")) goto done;
    path = av_strdup(s->model);
    if (!path) { ret = AVERROR(ENOMEM); goto done; }
    memcpy(path + length - 4, ".bin", 5);
    weight_size = read_file(path, &weights);
    if (weight_size < 0) goto done;
    for (int i = 0; i < s->count; i++) {
        Node *n = &s->nodes[i];
        if (node_index(s, n->id) != i) goto done;
        if (n->op == PARAMETER) {
            if (s->parameter >= 0 || strcmp(n->name, s->input) || n->rank != 4 || n->dims[0] != 1 || n->dims[1] != 3) goto done;
            s->parameter = i;
        }
        if (!strcmp(n->output, s->output) || !strcmp(n->name, s->output)) {
            if (s->result >= 0) goto done;
            s->result = i;
        }
        int inputs = n->op == PARAMETER || n->op == CONSTANT ? 0 : n->op == RESULT ? 1 : 2;
        if ((n->op != RESULT && !n->data) || n->input_count != inputs || (n->op != RESULT && n->port < 0)) goto done;
        n->count = 1;
        for (int d = 0; d < n->rank; d++) {
            if (n->dims[d] > VALUES / n->count) goto done;
            n->count *= n->dims[d];
        }
        if (n->op == PARAMETER || n->op == CONSTANT) {
            const char *p = n->shape;
            for (int j = 0; j < n->rank; j++) {
                char *end;
                errno = 0;
                long dimension = strtol(p, &end, 10);
                if (errno || end == p || dimension != n->dims[j]) goto done;
                while (*end == ' ') end++;
                if (j + 1 < n->rank) { if (*end++ != ',') goto done; }
                p = end;
            }
            if (*p) goto done;
        }
        if (n->op == RESULT) continue;
        total += n->count;
        if (total > TOTAL_VALUES) goto done;
        if (n->op == CONSTANT && (n->bytes != n->count * (n->integer ? 8 : 4) || n->offset > weight_size - n->bytes)) goto done;
    }
    if (s->parameter < 0 || s->result < 0) goto done;
    for (int i = 0; i < s->edge_count; i++) {
        Edge *e = &s->edges[i];
        int from = node_index(s, e->from), to = node_index(s, e->to), input = -1;
        if (from < 0 || to < 0 || s->nodes[from].port != e->port) goto done;
        Node *n = &s->nodes[to];
        for (int k = 0; k < n->input_count; k++) if (n->input_ports[k] == e->input) input = k;
        if (input < 0 || n->inputs[input] >= 0) goto done;
        Node *source = &s->nodes[from];
        if (source->op == RESULT || source->rank != n->input_rank[input] || source->integer != n->input_integer[input] ||
            memcmp(source->dims, n->input_dims[input], sizeof(source->dims))) goto done;
        n->inputs[input] = from;
    }
    for (int i = 0; i < s->count; i++) {
        Node *n = &s->nodes[i];
        if (n->input_count == 2 && n->input_ports[0] > n->input_ports[1]) {
            int swap = n->inputs[0]; n->inputs[0] = n->inputs[1]; n->inputs[1] = swap;
        }
        if (visit(s, i) < 0) goto done;
    }
    for (int k = 0; k < s->order_count; k++) {
        Node *n = &s->nodes[s->order[k]];
        if (n->op == RESULT) continue;
        n->values = av_malloc_array(n->count, sizeof(float));
        if (!n->values) { ret = AVERROR(ENOMEM); goto done; }
        if (n->op == CONSTANT) {
            for (int j = 0; j < n->count; j++) {
                const uint8_t *p = weights + n->offset + j * (n->integer ? 8 : 4);
                if (n->integer) {
                    int64_t v = (int64_t)AV_RL64(p);
                    if (v < 0 || v > 3) goto done;
                    n->values[j] = v;
                } else { uint32_t bits = AV_RL32(p); memcpy(&n->values[j], &bits, 4); }
                if (!isfinite(n->values[j])) goto done;
            }
        } else if (n->op == MEAN) {
            Node *a = &s->nodes[n->inputs[0]], *axes = &s->nodes[n->inputs[1]];
            if (a->op == RESULT || a->integer || a->rank != 4 || a->dims[0] != 1 || axes->op != CONSTANT || !axes->integer || axes->count != 3 ||
                axes->values[0] != 1 || axes->values[1] != 2 || axes->values[2] != 3 || n->rank != 4 || n->count != 1) goto done;
        } else if (n->op == ADD || n->op == MULTIPLY) {
            Node *a = &s->nodes[n->inputs[0]], *b = &s->nodes[n->inputs[1]];
            if (a->op == RESULT || b->op == RESULT || a->integer || b->integer || n->rank != FFMAX(a->rank, b->rank)) goto done;
            for (int j = 0; j < n->rank; j++) {
                int ai = j - n->rank + a->rank, bi = j - n->rank + b->rank;
                int ad = ai < 0 ? 1 : a->dims[ai], bd = bi < 0 ? 1 : b->dims[bi];
                if ((ad != bd && ad != 1 && bd != 1) || n->dims[j] != FFMAX(ad, bd)) goto done;
            }
            // This profile supports scalar broadcasting and equal-shaped tensors.
            if ((a->count != 1 && a->count != n->count) || (b->count != 1 && b->count != n->count)) goto done;
        }
    }
    Node *out = &s->nodes[s->result];
    if (out->op == RESULT || out->integer || (strcmp(ctx->filter->name, "dnn_classify") && (out->rank != 4 || out->dims[0] != 1 || out->dims[1] != 1 || out->dims[3] != 7 || out->count > 4096 * 7))) goto done;
    s->rgb = av_malloc(s->nodes[s->parameter].count);
    if (!s->rgb) { ret = AVERROR(ENOMEM); goto done; }
    if (s->labels_filename && read_file(s->labels_filename, (uint8_t **)&s->labels) < 0) goto done;
    ret = 0;
done:
    av_free(xml); av_free(weights); av_free(path);
    if (ret < 0) av_log(ctx, AV_LOG_ERROR, "%s: invalid or unsupported OpenVINO IR model (1 MiB files, 128 nodes, bounded float32 NCHW Parameter/Const/ReduceMean/Multiply/Add/Result profile)\n", ctx->filter->name);
    return ret;
}
static int evaluate(AnalyticsContext *s, AVFrame *frame, int x, int y, int w, int h)
{
    Node *input = &s->nodes[s->parameter];
    int width = input->dims[3], height = input->dims[2];
    struct SwsContext *scale = sws_getContext(w, h, AV_PIX_FMT_RGB24, width, height, AV_PIX_FMT_RGB24, SWS_BILINEAR, NULL, NULL, NULL);
    if (!scale) return AVERROR(ENOMEM);
    const uint8_t *source[4] = {frame->data[0] + y * frame->linesize[0] + x * 3};
    uint8_t *dest[4] = {s->rgb}; int stride[4] = {width * 3};
    int ret = sws_scale(scale, source, frame->linesize, 0, h, dest, stride);
    sws_freeContext(scale);
    if (ret < 0) return ret;
    for (int p = 0; p < width * height; p++) for (int c = 0; c < 3; c++) input->values[c * width * height + p] = s->rgb[p * 3 + c];
    for (int k = 0; k < s->order_count; k++) {
        Node *n = &s->nodes[s->order[k]];
        if (n->op == MEAN) {
            Node *a = &s->nodes[n->inputs[0]];
            double sum = 0;
            for (int i = 0; i < a->count; i++) sum += a->values[i];
            n->values[0] = sum / a->count;
        } else if (n->op == MULTIPLY || n->op == ADD) {
            Node *a = &s->nodes[n->inputs[0]], *b = &s->nodes[n->inputs[1]];
            for (int i = 0; i < n->count; i++) {
                float av = a->values[a->count == 1 ? 0 : i], bv = b->values[b->count == 1 ? 0 : i];
                n->values[i] = n->op == ADD ? av + bv : av * bv;
                if (!isfinite(n->values[i])) return AVERROR_INVALIDDATA;
            }
        }
    }
    return 0;
}
static void label(AnalyticsContext *s, int index, char *dest, size_t size)
{
    const char *p = s->labels;
    int remaining = index;
    while (p && *p) {
        const char *end = strchr(p, '\n');
        size_t length = end ? end - p : strlen(p);
        while (length && (p[length - 1] == '\r' || p[length - 1] == ' ')) length--;
        if (length && !remaining--) { av_strlcpy(dest, p, FFMIN(size, length + 1)); return; }
        p = end ? end + 1 : NULL;
    }
    snprintf(dest, size, "%d", index);
}
static int filter_frame(AVFilterLink *link, AVFrame *frame)
{
    AVFilterContext *ctx = link->dst;
    AnalyticsContext *s = ctx->priv;
    Node *out = &s->nodes[s->result];
    int ret;
    AVFrameSideData *sd = av_frame_get_side_data(frame, AV_FRAME_DATA_DETECTION_BBOXES);
    if (!strcmp(ctx->filter->name, "dnn_detect")) {
        if (sd) { ret = AVERROR(EINVAL); goto fail; }
        if ((ret = evaluate(s, frame, 0, 0, frame->width, frame->height)) < 0) goto fail;
        int count = 0;
        for (int i = 0; i < out->count; i += 7) if (out->values[i + 2] >= s->confidence) count++;
        if (!count) return ff_filter_frame(ctx->outputs[0], frame);
        AVDetectionBBoxHeader *header = av_detection_bbox_create_side_data(frame, count);
        if (!header) { ret = AVERROR(ENOMEM); goto fail; }
        av_strlcpy(header->source, s->model, sizeof(header->source));
        count = 0;
        for (int i = 0; i < out->count; i += 7) {
            float *v = out->values + i;
            if (v[2] < s->confidence) continue;
            if (v[1] < 0 || v[1] >= INT_MAX || v[2] > 1 || v[3] < 0 || v[4] < 0 || v[5] > 1 || v[6] > 1 || v[5] <= v[3] || v[6] <= v[4]) { ret = AVERROR_INVALIDDATA; goto fail; }
            AVDetectionBBox *box = av_get_detection_bbox(header, count++);
            box->x = (int)(v[3] * frame->width); box->y = (int)(v[4] * frame->height);
            box->w = (int)(v[5] * frame->width) - box->x; box->h = (int)(v[6] * frame->height) - box->y;
            box->detect_confidence = av_make_q((int)(v[2] * 10000), 10000);
            label(s, (int)v[1], box->detect_label, sizeof(box->detect_label));
        }
    } else if (sd) {
        AVDetectionBBoxHeader *header = (AVDetectionBBoxHeader *)sd->data;
        for (unsigned i = 0; i < header->nb_bboxes; i++) {
            AVDetectionBBox *box = av_get_detection_bbox(header, i);
            if (box->x < 0 || box->y < 0 || box->w <= 0 || box->h <= 0 || box->w >= frame->width - box->x ||
                box->h >= frame->height - box->y || box->classify_count >= AV_NUM_DETECTION_BBOX_CLASSIFY) return ff_filter_frame(ctx->outputs[0], frame);
        }
        for (unsigned i = 0; i < header->nb_bboxes; i++) {
            AVDetectionBBox *box = av_get_detection_bbox(header, i);
            if (s->target && strcmp(s->target, box->detect_label)) continue;
            if ((ret = evaluate(s, frame, box->x, box->y, box->w, box->h)) < 0) goto fail;
            if (!i) { av_strlcat(header->source, ", ", sizeof(header->source)); av_strlcat(header->source, s->model, sizeof(header->source)); }
            int best = 0;
            for (int j = 1; j < out->count; j++) if (out->values[j] > out->values[best]) best = j;
            if (out->values[best] < s->confidence) continue;
            if (out->values[best] >= INT_MAX / 10000.0f) { ret = AVERROR_INVALIDDATA; goto fail; }
            unsigned j = box->classify_count++;
            box->classify_confidences[j] = av_make_q((int)(out->values[best] * 10000), 10000);
            label(s, best, box->classify_labels[j], sizeof(box->classify_labels[j]));
        }
    }
    return ff_filter_frame(ctx->outputs[0], frame);
fail:
    av_frame_free(&frame); return ret;
}
static void uninit(AVFilterContext *ctx)
{
    AnalyticsContext *s = ctx->priv;
    for (int i = 0; i < s->count; i++) av_freep(&s->nodes[i].values);
    av_freep(&s->rgb); av_freep(&s->labels);
}
static int config_input(AVFilterLink *link)
{
    if (link->w <= 0 || link->h <= 0 || link->w > FRAME_PIXELS / link->h) {
        av_log(link->dst, AV_LOG_ERROR, "%s: frame pixel limit exceeded\n", link->dst->filter->name);
        return AVERROR(EINVAL);
    }
    return 0;
}
#define OFFSET(x) offsetof(AnalyticsContext, x)
#define FLAGS (AV_OPT_FLAG_FILTERING_PARAM | AV_OPT_FLAG_VIDEO_PARAM)
static const AVOption analytics_options[] = {
    { "model", "OpenVINO IR XML model", OFFSET(model), AV_OPT_TYPE_STRING, {.str = NULL}, 0, 0, FLAGS },
    { "input", "Input tensor", OFFSET(input), AV_OPT_TYPE_STRING, {.str = NULL}, 0, 0, FLAGS },
    { "output", "Output tensor", OFFSET(output), AV_OPT_TYPE_STRING, {.str = NULL}, 0, 0, FLAGS },
    { "backend_configs", "Backend layout", OFFSET(backend_configs), AV_OPT_TYPE_STRING, {.str = NULL}, 0, 0, FLAGS },
    { "dnn_backend", "OpenVINO backend", OFFSET(backend), AV_OPT_TYPE_INT, {.i64 = 2}, 2, 2, FLAGS, .unit = "backend" },
    { "openvino", "OpenVINO backend", 0, AV_OPT_TYPE_CONST, {.i64 = 2}, 0, 0, FLAGS, .unit = "backend" },
    { "confidence", "Confidence threshold", OFFSET(confidence), AV_OPT_TYPE_FLOAT, {.dbl = 0.5}, 0, 1, FLAGS },
    { "labels", "Labels file", OFFSET(labels_filename), AV_OPT_TYPE_STRING, {.str = NULL}, 0, 0, FLAGS },
    { "target", "Detection label to classify", OFFSET(target), AV_OPT_TYPE_STRING, {.str = NULL}, 0, 0, FLAGS },
    { NULL }
};
#define dnn_classify_options analytics_options
#define dnn_detect_options analytics_options
AVFILTER_DEFINE_CLASS(dnn_classify);
AVFILTER_DEFINE_CLASS(dnn_detect);
static const AVFilterPad inputs[] = {{.name = "default", .type = AVMEDIA_TYPE_VIDEO, .filter_frame = filter_frame, .config_props = config_input}};
#define ANALYTICS_FILTER(filter) const FFFilter ff_vf_##filter = { \
    .p.name = #filter, .p.description = NULL_IF_CONFIG_SMALL("Bounded OpenVINO IR analytics"), \
    .p.priv_class = &filter##_class, .priv_size = sizeof(AnalyticsContext), .init = init, .uninit = uninit, \
    FILTER_INPUTS(inputs), FILTER_OUTPUTS(ff_video_default_filterpad), FILTER_SINGLE_PIXFMT(AV_PIX_FMT_RGB24), \
};
ANALYTICS_FILTER(dnn_classify)
ANALYTICS_FILTER(dnn_detect)
