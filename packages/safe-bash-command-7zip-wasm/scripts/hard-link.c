#include <errno.h>
#include <unistd.h>
#include <emscripten.h>

// The worker replaces this import with the invocation's SafeFS capability.
// Without that bridge, fail closed instead of Emscripten's EMLINK stub.
EM_JS(int, safe_fs_link, (const char *from, const char *to), {
  return -52;
});

int link(const char *from, const char *to)
{
  int result = safe_fs_link(from, to);
  if (result >= 0)
    return result;
  errno = -result;
  return -1;
}
