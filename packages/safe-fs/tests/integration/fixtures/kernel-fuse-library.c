/* Exercise the production loader without a FUSE device or installed runtime. */
#define dlopen fake_dlopen
#define dlsym fake_dlsym
#define dlclose fake_dlclose
#include "../../../native/seek.c"
#include <assert.h>

static const char *scenario;
static int opens, closes;

void *fake_dlopen(const char *name, int flags) {
#if FUSE_MINOR_VERSION >= 17
  assert(strcmp(name, "libfuse3.so.4") == 0);
#else
  assert(strcmp(name, "libfuse3.so.3") == 0);
#endif
  assert(flags == (RTLD_NOW | RTLD_LOCAL));
  opens++;
  return strcmp(scenario, "missing") == 0 ? NULL : &opens;
}

static int runtime_version(void) {
  return strcmp(scenario, "version") == 0 ? FUSE_VERSION + 1 : FUSE_VERSION;
}

static void unused_symbol(void) {}

void *fake_dlsym(void *handle, const char *name) {
  assert(handle == &opens);
  if (strcmp(name, "fuse_version") == 0) return (void *)runtime_version;
  if (strcmp(scenario, "symbol") == 0 && strcmp(name, "fuse_reply_buf") == 0) return NULL;
#if FUSE_MINOR_VERSION >= 17
  /* The compatibility symbol may be absent; never depend on its alias. */
  assert(strcmp(name, "fuse_session_new") != 0);
  if (strcmp(scenario, "constructor") == 0 && strcmp(name, "fuse_session_new_versioned") == 0) return NULL;
#else
  assert(strcmp(name, "fuse_session_new_versioned") != 0);
  if (strcmp(scenario, "constructor") == 0 && strcmp(name, "fuse_session_new") == 0) return NULL;
#endif
  return (void *)unused_symbol;
}

int fake_dlclose(void *handle) {
  assert(handle == &opens);
  closes++;
  return 0;
}

int main(int argc, char **argv) {
  assert(argc == 2);
  scenario = argv[1];
  const char *error = load_library();
  if (strcmp(scenario, "matched") == 0) {
    assert(error == NULL);
    assert(load_library() == NULL);
    assert(closes == 0);
  } else {
    assert(error != NULL);
    if (strcmp(scenario, "missing") == 0) {
      assert(strstr(error, "requires libfuse3.so.") != NULL);
      assert(strstr(error, "rebuild") != NULL);
      assert(closes == 0);
    } else {
      assert(closes == 1);
      if (strcmp(scenario, "version") == 0) assert(strstr(error, "runtime/header version mismatch") != NULL);
      else if (strcmp(scenario, "symbol") == 0) assert(strstr(error, "missing fuse_reply_buf") != NULL);
      else assert(strstr(error, "missing fuse_session_new") != NULL);
    }
    assert(library == NULL);
    /* A failed load must neither poison retries nor publish partial symbols. */
    scenario = "matched";
    assert(load_library() == NULL);
    assert(opens == 2);
    assert(load_library() == NULL);
    assert(opens == 2);
    return 0;
  }
  assert(opens == 1);
  return 0;
}
