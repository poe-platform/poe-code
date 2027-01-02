/* FreeType is used for released OpenSCAD's TrueType outlines and metrics.
 * No filesystem, rasterizer, Fontconfig, or text shaping enters this module. */
#include <stdlib.h>
#include <ft2build.h>
#include FT_FREETYPE_H
#include FT_MODULE_H
#include FT_OUTLINE_H
#include <freetype/internal/ftdrv.h>

__attribute__((import_module("env"), import_name("step"))) void hint_step(void);

extern const FT_Module_Class sfnt_module_class;
extern const FT_Module_Class autofit_module_class;
extern const FT_Driver_ClassRec tt_driver_class;
static FT_Library library;
static FT_Face face;
static unsigned char *font_bytes;

static void *allocate(FT_Memory memory, long size) {
  (void)memory;
  hint_step();
  return malloc(size);
}
static void deallocate(FT_Memory memory, void *block) {
  (void)memory;
  free(block);
}
static void *resize(FT_Memory memory, long old_size, long size, void *block) {
  (void)memory; (void)old_size;
  hint_step();
  return realloc(block, size);
}
static struct FT_MemoryRec_ memory = { NULL, allocate, deallocate, resize };

/* Reuse one bounded instance, releasing the previous font before copying bytes. */
unsigned char *prepare(unsigned int length) {
  if (face) { FT_Done_Face(face); face = NULL; }
  free(font_bytes);
  font_bytes = malloc(length);
  return font_bytes;
}

int open_font(unsigned int length, unsigned int instance) {
  FT_Error error;
  if (!library) {
    if ((error = FT_New_Library(&memory, &library))) return error;
    if ((error = FT_Add_Module(library, &sfnt_module_class))) return error;
    if ((error = FT_Add_Module(library, &tt_driver_class.root))) return error;
    if ((error = FT_Add_Module(library, &autofit_module_class))) return error;
    unsigned int version = 40;
    if ((error = FT_Property_Set(library, "truetype", "interpreter-version", &version))) return error;
  }
  if ((error = FT_New_Memory_Face(library, font_bytes, length, (FT_Long)instance << 16, &face))) return error;
  return FT_Set_Char_Size(face, 0, 100000, 100, 100);
}

int load_glyph(unsigned int glyph, int flags) {
  return FT_Load_Glyph(face, glyph, flags);
}

int glyph_advance(void) {
  return face->glyph->metrics.horiAdvance;
}

/* Explicit arrays keep the JS boundary independent of FreeType struct layout. */
static int result[9];
int *outline(void) {
  FT_Outline *outline = &face->glyph->outline;
  FT_BBox bounds;
  FT_Outline_Get_CBox(outline, &bounds);
  result[0] = outline->n_points;
  result[1] = outline->n_contours;
  result[2] = (int)outline->points;
  result[3] = (int)outline->tags;
  result[4] = (int)outline->contours;
  result[5] = bounds.xMin;
  result[6] = bounds.yMin;
  result[7] = bounds.xMax;
  result[8] = bounds.yMax;
  return result;
}

/* HarfBuzz's FT backend combines the already scaled, unhinted bearings. */
int *vertical_metrics(void) {
  FT_Glyph_Metrics *metrics = &face->glyph->metrics;
  result[0] = metrics->vertAdvance;
  result[1] = metrics->horiBearingX - metrics->vertBearingX;
  result[2] = metrics->horiBearingY + metrics->vertBearingY;
  return result;
}
