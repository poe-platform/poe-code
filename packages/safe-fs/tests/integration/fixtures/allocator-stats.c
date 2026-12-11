#include <node_api.h>
#include <malloc.h>

/* Observe live allocations, not RSS or free allocator arenas. */
static napi_value allocated(napi_env env, napi_callback_info info) {
  (void)info;
  malloc_trim(0);
  napi_value result;
  if (napi_create_double(env, (double)mallinfo2().uordblks, &result) != napi_ok) return NULL;
  return result;
}

static napi_value initialize(napi_env env, napi_value exports) {
  napi_value method;
  if (napi_create_function(env, "allocated", NAPI_AUTO_LENGTH, allocated, NULL, &method) != napi_ok
      || napi_set_named_property(env, exports, "allocated", method) != napi_ok) return NULL;
  return exports;
}

NAPI_MODULE(allocator_stats, initialize)
