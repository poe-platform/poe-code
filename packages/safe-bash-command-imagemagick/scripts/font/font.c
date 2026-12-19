#include <ft2build.h>
#include FT_FREETYPE_H
#include FT_BBOX_H
#include FT_STROKER_H
#include FT_GLYPH_H
#include <stdlib.h>

static FT_Library library;
static FT_Face face;
static int values[12];
static FT_Glyph stroked;
static int monochrome;
static FT_Matrix transform;
static FT_Vector translation;

int font_open(unsigned char *bytes, int length, double size, int xdpi, int ydpi) {
  monochrome = 0;
  transform = (FT_Matrix){65536, 0, 0, 65536};
  translation = (FT_Vector){0, 0};
  if (FT_Init_FreeType(&library) || FT_New_Memory_Face(library, bytes, length, 0, &face)) return 1;
  return FT_Set_Char_Size(face, (FT_F26Dot6)(size * 64), (FT_F26Dot6)(size * 64), xdpi, ydpi);
}
int font_encoding(unsigned int encoding) {
  return FT_Select_Charmap(face, (FT_Encoding)encoding);
}
int *font_metrics(void) {
  values[0] = face->size->metrics.ascender;
  values[1] = face->size->metrics.descender;
  values[2] = face->size->metrics.height;
  values[3] = face->underline_position * face->size->metrics.x_ppem * 64 / face->units_per_EM;
  return values;
}
void font_transform(double a, double b, double c, double d, double x, double y, int mono) {
  FT_Matrix matrix = {(FT_Fixed)(a * 65536 + 0.5), (FT_Fixed)(-c * 65536 + 0.5),
                      (FT_Fixed)(-b * 65536 + 0.5), (FT_Fixed)(d * 65536 + 0.5)};
  FT_Vector offset = {(FT_Pos)(x * 64), (FT_Pos)(-y * 64)};
  FT_Vector_Transform(&offset, &matrix);
  transform = matrix;
  translation = offset;
  monochrome = mono;
}
int *font_glyph(unsigned int code) {
  FT_UInt id = FT_Get_Char_Index(face, code);
  if (FT_Load_Glyph(face, id, monochrome ? FT_LOAD_TARGET_MONO : FT_LOAD_TARGET_LIGHT)) return NULL;
  FT_GlyphSlot glyph = face->glyph;
  if (glyph->format == FT_GLYPH_FORMAT_OUTLINE) {
    FT_Outline_Transform(&glyph->outline, &transform);
    FT_Outline_Translate(&glyph->outline, translation.x, translation.y);
  }
  if (FT_Render_Glyph(glyph, FT_RENDER_MODE_NORMAL)) return NULL;
  values[0] = glyph->bitmap.width;
  values[1] = glyph->bitmap.rows;
  values[2] = glyph->bitmap.pitch;
  values[3] = (int)glyph->bitmap.buffer;
  values[4] = glyph->bitmap_left;
  values[5] = glyph->bitmap_top;
  values[6] = glyph->advance.x;
  values[7] = id;
  FT_BBox bounds = {0};
  FT_Outline_Get_BBox(&glyph->outline, &bounds);
  values[8] = bounds.xMin;
  values[9] = bounds.xMax;
  values[10] = glyph->linearHoriAdvance;
  values[11] = bounds.yMax;
  return values;
}
int *font_stroke(unsigned int code, double width) {
  if (stroked) { FT_Done_Glyph(stroked); stroked = NULL; }
  FT_UInt id = FT_Get_Char_Index(face, code);
  if (FT_Load_Glyph(face, id, FT_LOAD_TARGET_LIGHT) || FT_Get_Glyph(face->glyph, &stroked)) return NULL;
  if (FT_Glyph_Transform(stroked, &transform, &translation)) return NULL;
  FT_Stroker stroker;
  if (FT_Stroker_New(library, &stroker)) return NULL;
  FT_Stroker_Set(stroker, (FT_Fixed)(width * 32), FT_STROKER_LINECAP_ROUND, FT_STROKER_LINEJOIN_ROUND, 0);
  FT_Error error = FT_Glyph_Stroke(&stroked, stroker, 1);
  FT_Stroker_Done(stroker);
  if (error || FT_Glyph_To_Bitmap(&stroked, FT_RENDER_MODE_NORMAL, NULL, 1)) return NULL;
  FT_BitmapGlyph bitmap = (FT_BitmapGlyph)stroked;
  values[0] = bitmap->bitmap.width;
  values[1] = bitmap->bitmap.rows;
  values[2] = bitmap->bitmap.pitch;
  values[3] = (int)bitmap->bitmap.buffer;
  values[4] = bitmap->left;
  values[5] = bitmap->top;
  values[6] = face->glyph->advance.x;
  values[7] = id;
  return values;
}
int font_kerning(unsigned int left, unsigned int right, int unfitted) {
  FT_Vector delta = {0, 0};
  FT_Get_Kerning(face, left, right, unfitted ? FT_KERNING_UNFITTED : FT_KERNING_DEFAULT, &delta);
  return delta.x;
}
void font_close(void) {
  if (stroked) { FT_Done_Glyph(stroked); stroked = NULL; }
  if (face) FT_Done_Face(face);
  if (library) FT_Done_FreeType(library);
  face = NULL;
  library = NULL;
}
