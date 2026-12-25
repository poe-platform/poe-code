/* Exercise the selected upstream backend with allocation failure injection.
 * Integration tests separately exercise its real Wasm/VFS build. */
#include <assert.h>
#include <stdlib.h>
#include <stdio.h>
#include <ft2build.h>
#include FT_CONFIG_CONFIG_H
#include <freetype/internal/ftstream.h>

static int fail_alloc, allocations, frees, closes;
static void *test_alloc(size_t n) {
  if (fail_alloc) return NULL;
  allocations++;
  return malloc(n);
}
static void test_free(void *p) { frees++; free(p); }
static int test_close(FILE *f) { closes++; return fclose(f); }
#undef ft_smalloc
#undef ft_sfree
#undef ft_fclose
#define ft_smalloc test_alloc
#define ft_sfree test_free
#define ft_fclose test_close
#include "ftsystem.c"

int main(int argc, char **argv) {
  assert(argc == 2);
  FT_StreamRec stream = {0};
  fail_alloc = 1;
  assert(FT_Stream_Open(&stream, argv[1]) == FT_Err_Out_Of_Memory);
  assert(closes == 1 && !stream.descriptor.pointer && !stream.close);

  fail_alloc = 0;
  assert(FT_Stream_Open(&stream, argv[1]) == 0);
  assert(allocations == 1);
  unsigned char actual[66000], expected[66000];
  FILE *f = fopen(argv[1], "rb");
  assert(f && fseek(f, 65000, SEEK_SET) == 0);
  assert(fread(expected, 1, sizeof(expected), f) == sizeof(expected));
  fclose(f);
  assert(stream.read(&stream, 65000, actual, sizeof(actual)) == sizeof(actual));
  assert(!memcmp(actual, expected, sizeof(actual)));
  /* Seek backwards after read-ahead, then beyond EOF without touching buffer. */
  assert(stream.read(&stream, 65000, NULL, 0) == 0);
  assert(stream.read(&stream, 65000, actual, 100) == 100);
  assert(!memcmp(actual, expected, 100));
  assert(stream.read(&stream, stream.size, NULL, 0) == 0);
  assert(stream.read(&stream, stream.size + 1, NULL, 0) != 0);
  assert(stream.read(&stream, stream.size, actual, 1) == 0);
  assert(stream.read(&stream, stream.size - 1, actual, 100) == 1);
  stream.close(&stream);
  assert(closes == 2 && frees == 1 && !stream.descriptor.pointer);
}
