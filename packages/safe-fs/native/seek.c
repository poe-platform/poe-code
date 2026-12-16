#define _GNU_SOURCE
#include <node_api.h>
#include <errno.h>
#include <limits.h>
#include <stdint.h>
#include <stdlib.h>
#include <sys/types.h>
#include <unistd.h>
#include <fcntl.h>
#include <stdio.h>
#include <string.h>
#include <sys/stat.h>
#include <sys/uio.h>
#include <dirent.h>
#include <stddef.h>
#include <pthread.h>
#if defined(__linux__)
#include <sys/syscall.h>
#include <sys/sysmacros.h>
#ifndef SYS_faccessat2
#error Native Linux filesystem operations require faccessat2 syscall headers
#endif
#elif defined(__APPLE__)
#include <sys/attr.h>
#endif

#if (!defined(__linux__) && !defined(__APPLE__)) || (!defined(__x86_64__) && !defined(__aarch64__))
#error Native filesystem operations require Linux or Darwin on x64 or arm64
#endif

_Static_assert(NAPI_VERSION == 6, "Node-API 6 required");
_Static_assert(sizeof(off_t) == sizeof(int64_t), "64-bit off_t required");

static bool checked(napi_env env, napi_status status) {
  if (status == napi_ok) return true;
  if (status != napi_pending_exception) napi_throw_error(env, NULL, "Node-API call failed");
  return false;
}

#define CHECK(call) do { if (!checked(env, (call))) return NULL; } while (0)

static napi_value native_failure(napi_env env, const char* message, napi_status primary, napi_status cleanup) {
  bool pending = false;
  napi_value error;
  napi_value text;
  napi_value status_value;
  napi_status status = napi_is_exception_pending(env, &pending);
  if (status == napi_ok && pending) status = napi_get_and_clear_last_exception(env, &error);
  else if (status == napi_ok) {
    status = napi_create_string_utf8(env, message, NAPI_AUTO_LENGTH, &text);
    if (status == napi_ok) status = napi_create_error(env, NULL, text, &error);
    if (status == napi_ok) status = napi_create_int32(env, (int32_t)primary, &status_value);
    if (status == napi_ok) status = napi_set_named_property(env, error, "napiStatus", status_value);
    if (status == napi_ok) status = napi_create_int32(env, (int32_t)cleanup, &status_value);
    if (status == napi_ok) status = napi_set_named_property(env, error, "cleanupStatus", status_value);
  }
  if (!checked(env, status)) return NULL;
  return error;
}

/* Retained vnode operations. The JS owner drains admitted work before
 * closing a descriptor; namespace names are copied before queueing any work. */
typedef enum { REAL_ROOT, REAL_LOOKUP, REAL_STAT, REAL_ACCESS, REAL_OPEN,
               REAL_READ, REAL_READLINK, REAL_CLOSE, REAL_OPENDIR, REAL_READDIR, REAL_RELEASEDIR,
               REAL_WRITE, REAL_APPEND, REAL_SETATTR, REAL_FSYNC, REAL_CREATE, REAL_MKDIR, REAL_UNLINK,
               REAL_RENAME, REAL_LINK, REAL_SYMLINK, REAL_RETAIN, REAL_CREATE_ANONYMOUS, REAL_GETPATH, REAL_FSYNCDIR, REAL_SEEK, REAL_IO_FLAGS, REAL_ADVISE } RealOperation;

typedef struct RealDescriptor {
  int descriptor;
  DIR* directory;
#if defined(__APPLE__)
  uint64_t directory_position;
  uint64_t directory_issued;
#else
  long directory_start;
#endif
  pthread_mutex_t directory_lock;
  bool directory_lock_ready;
  bool retired;
  bool direct_io;
  size_t users;
  struct RealDescriptor* next;
} RealDescriptor;

typedef struct {
  napi_env env;
  RealDescriptor** descriptors;
  size_t descriptor_capacity;
  size_t descriptor_count;
  size_t pending;
  bool closing;
  pthread_mutex_t queue_lock;
  pthread_cond_t queue_ready;
  pthread_t workers[4];
  size_t worker_count;
  bool stopping;
  struct RealRequest* queued;
  struct RealRequest* queued_tail;
  struct RealRequest* completed;
  napi_threadsafe_function completion;
} RealState;

/* Directory stream pointers remain allocated until all admitted native users
 * complete. The stream lock serializes seek/page/close even for direct callers;
 * the JS owner additionally drains admitted reads before releasedir. */
static int close_real_descriptor(RealDescriptor* entry) {
  if (entry->directory_lock_ready) pthread_mutex_lock(&entry->directory_lock);
  int result = 0;
  if (entry->descriptor >= 0)
    result = entry->directory ? closedir(entry->directory) : close(entry->descriptor);
  entry->descriptor = -1;
  entry->directory = NULL;
  if (entry->directory_lock_ready) pthread_mutex_unlock(&entry->directory_lock);
  return result;
}

static void destroy_real_descriptor(RealDescriptor* entry) {
  if (!entry) return;
  close_real_descriptor(entry);
  if (entry->directory_lock_ready) pthread_mutex_destroy(&entry->directory_lock);
  free(entry);
}

static void release_real_descriptor_use(RealDescriptor* entry) {
  if (entry && --entry->users == 0 && entry->retired) destroy_real_descriptor(entry);
}

/* Only the environment thread touches this ledger. Async execute callbacks use
 * request-owned storage; cleanup cannot retire any fd until all requests settle. */
static void finish_real_state(RealState* state) {
  if (!state->closing || state->pending || state->completion) return;
  for (size_t index = 0; index < state->descriptor_capacity; index++) {
    RealDescriptor* entry = state->descriptors[index];
    while (entry) {
      RealDescriptor* next = entry->next;
      destroy_real_descriptor(entry);
      entry = next;
    }
  }
  free(state->descriptors);
  pthread_cond_destroy(&state->queue_ready);
  pthread_mutex_destroy(&state->queue_lock);
  free(state);
}

static void drain_real_completions(napi_env env, napi_value callback, void* context, void* data);

static void cleanup_real_state(void* data) {
  RealState* state = data;
  state->closing = true;
  pthread_mutex_lock(&state->queue_lock);
  state->stopping = true;
  pthread_cond_broadcast(&state->queue_ready);
  pthread_mutex_unlock(&state->queue_lock);
  // Environment teardown runs after JS has stopped. Join only here; ordinary
  // filesystem destruction continues to drain requests asynchronously.
  for (size_t index = 0; index < state->worker_count; index++) pthread_join(state->workers[index], NULL);
  drain_real_completions(NULL, NULL, state, NULL);
  if (state->completion) napi_release_threadsafe_function(state->completion, napi_tsfn_abort);
  else finish_real_state(state);
}

/* Mix sparse host fd values too, rather than relying on consecutive allocation.
 * Buckets grow at load 1; entries themselves never move while requests hold them. */
static size_t real_descriptor_bucket(int descriptor, size_t capacity) {
  uint32_t hash = (uint32_t)descriptor;
  hash ^= hash >> 16;
  hash *= UINT32_C(0x7feb352d);
  hash ^= hash >> 15;
  hash *= UINT32_C(0x846ca68b);
  hash ^= hash >> 16;
  return hash & (capacity - 1);
}

static bool reserve_real_descriptor(RealState* state) {
  if (state->descriptor_count < state->descriptor_capacity) return true;
  if (state->descriptor_capacity > SIZE_MAX / 2 / sizeof(*state->descriptors)) return false;
  const size_t capacity = state->descriptor_capacity ? state->descriptor_capacity * 2 : 64;
  RealDescriptor** buckets = calloc(capacity, sizeof(*buckets));
  if (!buckets) return false;
  for (size_t index = 0; index < state->descriptor_capacity; index++) {
    RealDescriptor* entry = state->descriptors[index];
    while (entry) {
      RealDescriptor* next = entry->next;
      const size_t bucket = real_descriptor_bucket(entry->descriptor, capacity);
      entry->next = buckets[bucket];
      buckets[bucket] = entry;
      entry = next;
    }
  }
  free(state->descriptors);
  state->descriptors = buckets;
  state->descriptor_capacity = capacity;
  return true;
}

static RealDescriptor* find_real_descriptor(RealState* state, int descriptor) {
  if (!state->descriptor_capacity) return NULL;
  for (RealDescriptor* entry = state->descriptors[real_descriptor_bucket(descriptor, state->descriptor_capacity)]; entry; entry = entry->next)
    if (entry->descriptor == descriptor) return entry;
  return NULL;
}

static RealDescriptor* remove_real_descriptor(RealState* state, int descriptor) {
  if (!state->descriptor_capacity) return NULL;
  RealDescriptor** previous = &state->descriptors[real_descriptor_bucket(descriptor, state->descriptor_capacity)];
  while (*previous) {
    RealDescriptor* entry = *previous;
    if (entry->descriptor == descriptor) {
      *previous = entry->next;
      state->descriptor_count--;
      entry->next = NULL;
      return entry;
    }
    previous = &entry->next;
  }
  return NULL;
}

static void return_real_descriptor(RealState* state, RealDescriptor* entry) {
  const size_t bucket = real_descriptor_bucket(entry->descriptor, state->descriptor_capacity);
  entry->next = state->descriptors[bucket];
  state->descriptors[bucket] = entry;
  state->descriptor_count++;
}
typedef struct {
  uint64_t next_offset;
  uint32_t mode;
  size_t length;
  unsigned char name[sizeof(((struct dirent*)0)->d_name)];
} RealDirectoryEntry;

_Static_assert(sizeof(long) == sizeof(uint64_t), "directory cookies require 64-bit native long");

typedef struct RealRequest {
  RealOperation operation;
  RealState* state;
  RealDescriptor* acquired;
  RealDescriptor* closing;
  RealDescriptor* directory;
  RealDirectoryEntry* entries;
  bool eof;
  uint64_t directory_offset;
  bool executed;
  bool descriptor_owned;
  int descriptor;
  int descriptor2;
  bool descriptor2_owned;
  unsigned char* bytes2;
  int opened;
  int mask;
  unsigned attributes;
  uint32_t mode, uid, gid;
  int64_t size, atime, mtime;
  int captured_errno;
  int64_t offset;
  bool position_available;
  size_t length;
  size_t count;
  unsigned char* bytes;
  struct stat metadata;
  bool birthtime_available;
  int64_t birthtime_sec;
  uint32_t birthtime_nsec;
  struct RealRequest* next;
  napi_ref callback;
} RealRequest;

static int retained_stat(int descriptor, struct stat* metadata) {
#if defined(__linux__)
  /* Both supported Linux ABIs use the kernel stat layout. Avoid newer glibc
   * fstat64 symbol versions while the asset minimum remains 2.31. */
  return (int)syscall(SYS_fstat, descriptor, metadata);
#else
  return fstat(descriptor, metadata);
#endif
}

static int retained_child_stat(int descriptor, const char* name, struct stat* metadata) {
#if defined(__linux__)
  return (int)syscall(SYS_newfstatat, descriptor, name, metadata, AT_SYMLINK_NOFOLLOW);
#else
  return fstatat(descriptor, name, metadata, AT_SYMLINK_NOFOLLOW);
#endif
}

static int retained_access(int descriptor, int mask) {
#if defined(__linux__) && defined(SYS_faccessat2)
  const int result = (int)syscall(SYS_faccessat2, descriptor, "", mask,
                                AT_EMPTY_PATH | AT_EACCESS | AT_SYMLINK_NOFOLLOW);
  if (result < 0 && errno == ENOSYS) errno = ENOTSUP;
  return result;
#elif defined(__APPLE__)
  struct attrlist attributes = { .bitmapcount = ATTR_BIT_MAP_COUNT,
                                 .commonattr = ATTR_CMN_USERACCESS };
  struct { uint32_t length; uint32_t access; } result;
  if (fgetattrlist(descriptor, &attributes, &result, sizeof(result), 0) < 0) return -1;
  if (result.length != sizeof(result)) { errno = EIO; return -1; }
  if ((result.access & (uint32_t)mask) != (uint32_t)mask) { errno = EACCES; return -1; }
  return 0;
#else
  (void)descriptor; (void)mask;
  errno = ENOTSUP;
  return -1;
#endif
}

#if defined(__APPLE__)
/* Darwin duplicates the retained open description. Serialize flag changes and
 * positioned writes so O_APPEND never leaks into another native write. */
static pthread_mutex_t retained_write_lock = PTHREAD_MUTEX_INITIALIZER;
#endif

static void execute_real(RealRequest* request) {
  request->executed = true;
  if (!request->descriptor_owned || ((request->operation == REAL_CLOSE || request->operation == REAL_RELEASEDIR) && !request->closing)) {
    request->captured_errno = EBADF;
    return;
  }
  if ((request->operation == REAL_RENAME || request->operation == REAL_LINK) && !request->descriptor2_owned) {
    request->captured_errno = EBADF; return;
  }
  int result = 0;
  errno = 0;
  switch (request->operation) {
    case REAL_SEEK:
      request->offset = (int64_t)lseek(request->descriptor, 0, SEEK_END);
      result = request->offset == -1 ? -1 : 0;
      break;
    case REAL_ROOT:
#if defined(__linux__)
      request->opened = open((char*)request->bytes, O_PATH | O_DIRECTORY | O_CLOEXEC);
#else
      request->opened = open((char*)request->bytes, O_RDONLY | O_DIRECTORY | O_CLOEXEC);
      if (request->opened < 0 && errno == EACCES)
        request->opened = open((char*)request->bytes, O_SEARCH | O_DIRECTORY | O_CLOEXEC);
#endif
      result = request->opened;
      break;
    case REAL_LOOKUP: {
#if defined(__linux__)
      request->opened = openat(request->descriptor, (char*)request->bytes, O_PATH | O_NOFOLLOW | O_CLOEXEC);
#else
      struct stat expected;
      if (retained_child_stat(request->descriptor, (char*)request->bytes, &expected) < 0) { result = -1; break; }
      if (!S_ISREG(expected.st_mode) && !S_ISDIR(expected.st_mode) && !S_ISLNK(expected.st_mode)) {
        result = -1; errno = ENOTSUP; break;
      }
      /* Darwin has no public O_PATH. Reject known special nodes before opening
       * and detect namespace changes afterwards. A concurrent replacement with
       * a special node can still cause open side effects; O_EVTONLY also does. */
      int flags = O_RDONLY | O_NONBLOCK | O_NOCTTY | O_CLOEXEC;
      flags |= S_ISLNK(expected.st_mode) ? O_SYMLINK : O_NOFOLLOW;
      if (S_ISDIR(expected.st_mode)) flags |= O_DIRECTORY;
      request->opened = openat(request->descriptor, (char*)request->bytes,
                               S_ISREG(expected.st_mode) ? flags | O_RDWR : flags);
      if (request->opened < 0 && S_ISREG(expected.st_mode)
          && (errno == EACCES || errno == EPERM || errno == EROFS || errno == ETXTBSY)) {
        request->opened = openat(request->descriptor, (char*)request->bytes, flags);
        if (request->opened < 0 && errno == EACCES)
          request->opened = openat(request->descriptor, (char*)request->bytes, flags | O_WRONLY);
      }
      if (request->opened < 0 && errno == EACCES && S_ISDIR(expected.st_mode))
        request->opened = openat(request->descriptor, (char*)request->bytes,
                                 O_SEARCH | O_DIRECTORY | O_NOFOLLOW | O_NOCTTY | O_CLOEXEC);
      if (request->opened >= 0) {
        if (retained_stat(request->opened, &request->metadata) < 0) { result = -1; break; }
        if (expected.st_dev != request->metadata.st_dev || expected.st_ino != request->metadata.st_ino
            || (expected.st_mode & S_IFMT) != (request->metadata.st_mode & S_IFMT)) {
          result = -1; errno = EAGAIN; break;
        }
      }
#endif
      result = request->opened;
      break;
    }
    case REAL_STAT:
      result = retained_stat(request->descriptor, &request->metadata);
      break;
    case REAL_ACCESS:
      result = retained_access(request->descriptor, request->mask);
      break;
    case REAL_OPEN: {
      struct stat pinned;
      if (retained_stat(request->descriptor, &pinned) < 0) { result = -1; break; }
      if (!S_ISREG(pinned.st_mode) && !(S_ISDIR(pinned.st_mode) && request->mask == O_RDONLY)) {
        result = -1;
        errno = S_ISDIR(pinned.st_mode) ? EISDIR : S_ISLNK(pinned.st_mode) ? ELOOP : ENOTSUP;
        break;
      }
#if defined(__linux__)
      char path[64];
      const int length = snprintf(path, sizeof(path), "/proc/self/fd/%d", request->descriptor);
      if (length < 0 || (size_t)length >= sizeof(path)) { result = -1; errno = EINVAL; break; }
      /* This trusted procfs magic link names the held vnode, including unlinked
       * files. It never re-resolves the inode's former namespace pathname. */
      request->opened = open(path, request->mask | O_NONBLOCK | O_CLOEXEC);
      if (request->opened < 0) {
        result = -1;
        if (errno == ENOENT || errno == ENOTDIR) errno = ENOTSUP;
        break;
      }
#else
      const int retained_flags = fcntl(request->descriptor, F_GETFL);
      if (retained_flags < 0) { result = -1; break; }
      const int retained_mode = retained_flags & O_ACCMODE;
      const int requested_access = request->mask == O_RDONLY ? R_OK
        : request->mask == O_WRONLY ? W_OK : R_OK | W_OK;
      /* /dev/fd bypasses explicit deny ACLs on Darwin. Check current effective
       * access on the held vnode before duplicating its open description. */
      if (retained_access(request->descriptor, requested_access) < 0) { result = -1; break; }
      if ((retained_mode == O_RDONLY && (requested_access & W_OK))
          || (retained_mode == O_WRONLY && (requested_access & R_OK))) {
        result = -1; errno = ENOTSUP; break;
      }
      request->opened = fcntl(request->descriptor, F_DUPFD_CLOEXEC, 0);
      if (request->opened < 0) { result = -1; break; }
#endif
      if (retained_stat(request->opened, &request->metadata) < 0) { result = -1; break; }
      if (pinned.st_dev != request->metadata.st_dev || pinned.st_ino != request->metadata.st_ino
          || (pinned.st_mode & S_IFMT) != (request->metadata.st_mode & S_IFMT)) { result = -1; errno = EIO; }
      break;
    }
    case REAL_IO_FLAGS: {
      int flags = fcntl(request->descriptor, F_GETFL);
      if (flags < 0) { result = -1; break; }
#ifndef O_DIRECT
      if (request->mask & 1) { result = -1; errno = ENOTSUP; break; }
#else
      if (request->mask & 1) flags |= O_DIRECT;
#endif
#ifndef O_CIO
      if (request->mask & 2) { result = -1; errno = ENOTSUP; break; }
#else
      if (request->mask & 2) flags |= O_CIO;
#endif
#ifndef O_NOATIME
      if (request->mask & 4) { result = -1; errno = ENOTSUP; break; }
#else
      if (request->mask & 4) flags |= O_NOATIME;
#endif
      if (request->mask & 16) flags |= O_NONBLOCK;
#if defined(__APPLE__)
      if ((request->mask & 8) && fcntl(request->descriptor, F_NOCACHE, 1) < 0) { result = -1; break; }
#endif
      result = fcntl(request->descriptor, F_SETFL, flags);
      break;
    }
    case REAL_ADVISE:
#if defined(__linux__)
      {
        const int error = posix_fadvise(request->descriptor, (off_t)request->offset, (off_t)request->length, POSIX_FADV_DONTNEED);
        if (error) { result = -1; errno = error; }
      }
#else
      result = fcntl(request->descriptor, F_NOCACHE, 1);
#endif
      break;
    case REAL_READ: {
      const ssize_t count = pread(request->descriptor, request->bytes, request->length, (off_t)request->offset);
      if (count < 0) result = -1;
      else request->count = (size_t)count;
      break;
    }
    case REAL_CREATE:
      /* A newly created Darwin inode retains a read/write description so later
       * opens can request either right after current ACLs have been checked.
       * Public handle rights remain constrained by the requested access. */
      request->opened = openat(request->descriptor, (char*)request->bytes,
        O_CREAT | O_EXCL | O_NOFOLLOW | O_CLOEXEC |
#if defined(__APPLE__)
        O_RDWR,
#else
        request->mask,
#endif
        request->mode);
      result = request->opened;
      break;
    case REAL_CREATE_ANONYMOUS:
#if defined(__linux__)
      request->opened = openat(request->descriptor, ".", O_TMPFILE | O_RDWR | O_CLOEXEC, request->mode);
      result = request->opened;
      if (result < 0 && (errno == EOPNOTSUPP || errno == EISDIR || errno == ENOENT)) errno = ENOTSUP;
#else
      result = -1; errno = ENOTSUP;
#endif
      break;
    case REAL_MKDIR:
      result = mkdirat(request->descriptor, (char*)request->bytes, request->mode);
      if (result == 0) {
#if defined(__linux__)
        request->opened = openat(request->descriptor, (char*)request->bytes, O_PATH | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC);
#else
        request->opened = openat(request->descriptor, (char*)request->bytes, O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC);
#endif
        result = request->opened;
      }
      break;
    case REAL_UNLINK:
      result = unlinkat(request->descriptor, (char*)request->bytes, request->mask ? AT_REMOVEDIR : 0);
      break;
    case REAL_RENAME:
#if defined(__linux__)
      result = syscall(SYS_renameat2, request->descriptor, request->bytes, request->descriptor2, request->bytes2, request->mask ? 1 : 0);
#else
      result = renameatx_np(request->descriptor, (char*)request->bytes, request->descriptor2, (char*)request->bytes2, request->mask ? RENAME_EXCL : 0);
#endif
      break;
    case REAL_LINK: {
#if defined(__linux__)
      char path[64];
      const int length = snprintf(path, sizeof(path), "/proc/self/fd/%d", request->descriptor);
      if (length < 0 || (size_t)length >= sizeof(path)) { result = -1; errno = EINVAL; break; }
      result = linkat(AT_FDCWD, path, request->descriptor2, (char*)request->bytes, AT_SYMLINK_FOLLOW);
#else
      result = -1; errno = ENOTSUP;
#endif
      break;
    }
    case REAL_SYMLINK:
      result = symlinkat((char*)request->bytes2, request->descriptor, (char*)request->bytes);
      if (result == 0) {
#if defined(__linux__)
        request->opened = openat(request->descriptor, (char*)request->bytes, O_PATH | O_NOFOLLOW | O_CLOEXEC);
#else
        request->opened = openat(request->descriptor, (char*)request->bytes, O_SYMLINK | O_CLOEXEC);
#endif
        result = request->opened;
      }
      break;
    case REAL_RETAIN: {
#if defined(__linux__)
      char path[64];
      const int length = snprintf(path, sizeof(path), "/proc/self/fd/%d", request->descriptor);
      if (length < 0 || (size_t)length >= sizeof(path)) { result = -1; errno = EINVAL; break; }
      request->opened = open(path, O_PATH | O_CLOEXEC);
      if (request->opened < 0 && (errno == ENOENT || errno == ENOTDIR)) errno = ENOTSUP;
#else
      request->opened = fcntl(request->descriptor, F_DUPFD_CLOEXEC, 0);
#endif
      result = request->opened;
      break;
    }
    case REAL_WRITE:
    case REAL_APPEND: {
      ssize_t count;
#if defined(__APPLE__)
      pthread_mutex_lock(&retained_write_lock);
      const int original_flags = fcntl(request->descriptor, F_GETFL);
      const int write_flags = request->operation == REAL_APPEND
        ? original_flags | O_APPEND : original_flags & ~O_APPEND;
      if (original_flags < 0 || (write_flags != original_flags
          && fcntl(request->descriptor, F_SETFL, write_flags) < 0)) {
        const int failure = errno;
        pthread_mutex_unlock(&retained_write_lock);
        result = -1; errno = failure; break;
      }
#endif
      if (request->operation == REAL_WRITE) {
        count = pwrite(request->descriptor, request->bytes, request->length, (off_t)request->offset);
      } else {
#if defined(__linux__)
        struct iovec vector = { .iov_base = request->bytes, .iov_len = request->length };
        /* Offset -1 updates only this held open description's cursor. The JS
         * owner serializes append calls on a handle through this observation;
         * other handles may append or truncate without changing its receipt. */
        count = pwritev2(request->descriptor, &vector, 1, -1, RWF_APPEND);
        if (count >= 0) {
          off_t position;
          do { position = lseek(request->descriptor, 0, SEEK_CUR); } while (position < 0 && errno == EINTR);
          if (position >= 0) { request->offset = (int64_t)position; request->position_available = true; }
          /* A failed cursor observation must not discard a completed write. */
        }
#else
        count = write(request->descriptor, request->bytes, request->length);
        if (count >= 0) {
          off_t position;
          do { position = lseek(request->descriptor, 0, SEEK_CUR); } while (position < 0 && errno == EINTR);
          if (position >= 0) { request->offset = (int64_t)position; request->position_available = true; }
        }
#endif
      }
#if defined(__APPLE__)
      const int failure = errno;
      if (write_flags != original_flags) {
        int restored;
        do { restored = fcntl(request->descriptor, F_SETFL, original_flags); } while (restored < 0 && errno == EINTR);
        /* Preserve a committed write even if restoring flags fails. Every
         * subsequent native write establishes its own required flag state. */
      }
      pthread_mutex_unlock(&retained_write_lock);
      errno = failure;
#endif
      if (count < 0) result = -1;
      else request->count = (size_t)count;
      break;
    }
    case REAL_SETATTR: {
#if defined(__linux__)
      struct stat pinned;
      if (retained_stat(request->descriptor, &pinned) < 0) { result = -1; break; }
      /* chmod follows a procfs fd link. Never let it follow a held symlink's
       * target; Linux has no symlink mode mutation. Check before any changes. */
      if ((request->attributes & 2) && S_ISLNK(pinned.st_mode)) { result = -1; errno = ENOTSUP; break; }
      char path[64];
      const int length = snprintf(path, sizeof(path), "/proc/self/fd/%d", request->descriptor);
      if (length < 0 || (size_t)length >= sizeof(path)) { result = -1; errno = EINVAL; break; }
#endif
      if (request->attributes & 1) result = ftruncate(request->descriptor, (off_t)request->size);
#if defined(__linux__)
      if (result == 0 && (request->attributes & 2)) {
        result = chmod(path, request->mode);
        if (result < 0 && (errno == ENOENT || errno == ENOTDIR)) errno = ENOTSUP;
      }
      if (result == 0 && (request->attributes & 12)) result = fchownat(request->descriptor, "",
        request->attributes & 4 ? request->uid : (uid_t)-1, request->attributes & 8 ? request->gid : (gid_t)-1,
        AT_EMPTY_PATH | AT_SYMLINK_NOFOLLOW);
#else
      if (result == 0 && (request->attributes & 2)) result = fchmod(request->descriptor, request->mode);
      if (result == 0 && (request->attributes & 12)) result = fchown(request->descriptor,
        request->attributes & 4 ? request->uid : (uid_t)-1, request->attributes & 8 ? request->gid : (gid_t)-1);
#endif
      if (result == 0 && (request->attributes & 48)) {
        const int64_t times[] = { request->atime, request->mtime };
        struct timespec stamps[2];
        for (int index = 0; index < 2; index++) {
          stamps[index].tv_sec = times[index] / 1000000000;
          stamps[index].tv_nsec = times[index] % 1000000000;
          if (stamps[index].tv_nsec < 0) { stamps[index].tv_sec--; stamps[index].tv_nsec += 1000000000; }
          if (!(request->attributes & (16u << index))) stamps[index].tv_nsec = UTIME_OMIT;
        }
#if defined(__linux__)
        result = utimensat(request->descriptor, "", stamps, AT_EMPTY_PATH | AT_SYMLINK_NOFOLLOW);
        if (result < 0 && errno == EINVAL) {
          /* AT_EMPTY_PATH for utimensat arrived in Linux 5.8. A procfs link
           * still targets the retained inode on older kernels; it must never
           * follow a retained symlink's target. */
          if (S_ISLNK(pinned.st_mode)) errno = ENOTSUP;
          else {
            result = utimensat(AT_FDCWD, path, stamps, 0);
            if (result < 0 && (errno == ENOENT || errno == ENOTDIR)) errno = ENOTSUP;
          }
        }
#else
        result = futimens(request->descriptor, stamps);
#endif
      }
      if (result == 0) result = retained_stat(request->descriptor, &request->metadata);
      break;
    }
    case REAL_FSYNC:
    case REAL_FSYNCDIR: {
      RealDescriptor* held = request->directory;
      if (held) pthread_mutex_lock(&held->directory_lock);
      if (held && !held->directory) { result = -1; errno = EBADF; }
      else {
#if defined(__APPLE__)
        result = fsync(request->descriptor);
#else
        result = request->mask ? fdatasync(request->descriptor) : fsync(request->descriptor);
#endif
      }
      const int saved_errno = errno;
      if (held) pthread_mutex_unlock(&held->directory_lock);
      errno = saved_errno;
      break;
    }
    case REAL_GETPATH: {
      struct stat metadata;
      if (retained_stat(request->descriptor, &metadata) < 0) { result = -1; break; }
      if (!S_ISDIR(metadata.st_mode)) { result = -1; errno = ENOTDIR; break; }
      if (!metadata.st_nlink) { result = -1; errno = ENOENT; break; }
#if defined(__linux__)
      char path[64];
      snprintf(path, sizeof(path), "/proc/self/fd/%d", request->descriptor);
      const ssize_t count = readlink(path, (char*)request->bytes, request->length);
      if (count < 0) { result = -1; break; }
      if ((size_t)count == request->length) { result = -1; errno = ENAMETOOLONG; break; }
      request->count = (size_t)count;
#else
      if (fcntl(request->descriptor, F_GETPATH, request->bytes) < 0) { result = -1; break; }
      /* Darwin can retain a positive link count and cached path after rmdir.
       * Corroborate the display path against the held vnode without opening it
       * or replacing the descriptor that authorizes retained operations. */
      struct stat named;
      if (lstat((char*)request->bytes, &named) < 0) {
        result = -1;
        if (errno == ENOTDIR) errno = ENOENT;
        break;
      }
      if (!S_ISDIR(named.st_mode) || named.st_dev != metadata.st_dev || named.st_ino != metadata.st_ino) {
        result = -1; errno = ENOENT; break;
      }
      request->count = strlen((char*)request->bytes);
#endif
      if (retained_stat(request->descriptor, &metadata) < 0) result = -1;
      else if (!metadata.st_nlink) { result = -1; errno = ENOENT; }
      break;
    }
    case REAL_READLINK: {
      struct stat metadata;
      if (retained_stat(request->descriptor, &metadata) < 0) { result = -1; break; }
      if (!S_ISLNK(metadata.st_mode)) { result = -1; errno = EINVAL; break; }
#if defined(__linux__)
      const ssize_t count = readlinkat(request->descriptor, "", (char*)request->bytes, request->length);
#else
      const ssize_t count = freadlink(request->descriptor, (char*)request->bytes, request->length);
#endif
      if (count < 0) result = -1;
      else if ((size_t)count == request->length) { result = -1; errno = ENAMETOOLONG; }
      else request->count = (size_t)count;
      break;
    }
    case REAL_OPENDIR: {
      struct stat pinned;
      if (retained_stat(request->descriptor, &pinned) < 0) { result = -1; break; }
      if (!S_ISDIR(pinned.st_mode)) { result = -1; errno = ENOTDIR; break; }
      if (retained_access(request->descriptor, R_OK) < 0) { result = -1; break; }
#if defined(__linux__)
      char path[64];
      const int length = snprintf(path, sizeof(path), "/proc/self/fd/%d", request->descriptor);
      if (length < 0 || (size_t)length >= sizeof(path)) { result = -1; errno = EINVAL; break; }
      request->opened = open(path, O_RDONLY | O_DIRECTORY | O_NONBLOCK | O_CLOEXEC);
      if (request->opened < 0 && (errno == ENOENT || errno == ENOTDIR)) errno = ENOTSUP;
#else
      /* Opening the retained directory's self entry gives an independent cursor.
       * Darwin requires search permission here as well as directory read access. */
      request->opened = openat(request->descriptor, ".", O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_NOCTTY | O_CLOEXEC);
#endif
      if (request->opened < 0) { result = -1; break; }
      if (retained_stat(request->opened, &request->metadata) < 0) { result = -1; break; }
      if (pinned.st_dev != request->metadata.st_dev || pinned.st_ino != request->metadata.st_ino
          || !S_ISDIR(request->metadata.st_mode)) { result = -1; errno = EIO; break; }
      request->acquired->directory = fdopendir(request->opened);
      if (!request->acquired->directory) { result = -1; break; }
#if !defined(__APPLE__)
      errno = 0;
      request->acquired->directory_start = telldir(request->acquired->directory);
      if (request->acquired->directory_start == -1 && errno) result = -1;
#endif
      break;
    }
    case REAL_READDIR: {
      RealDescriptor* held = request->directory;
      pthread_mutex_lock(&held->directory_lock);
      if (!held->directory) { result = -1; errno = EBADF; }
      else if (!request->length) {
        /* A cached kernel page must revalidate its live authority without
         * rewinding, advancing, or changing the set of issued cookies. */
        struct stat metadata;
        const int flags = fcntl(held->descriptor, F_GETFL);
        if (flags < 0 || retained_stat(held->descriptor, &metadata) < 0) result = -1;
        else if (dirfd(held->directory) != held->descriptor || !S_ISDIR(metadata.st_mode)
                 || (flags & O_ACCMODE) != O_RDONLY) { result = -1; errno = EBADF; }
#if defined(__APPLE__)
        else if (request->directory_offset > held->directory_issued) { result = -1; errno = EINVAL; }
#endif
      } else {
        errno = 0;
#if defined(__APPLE__)
        /* Darwin telldir scans an unbounded cookie list per entry. Ordinals
         * retain only the live cursor; older positions rewind and replay without
         * cached names. Namespace changes have native weak visibility. */
        if (request->directory_offset > held->directory_issued) { result = -1; errno = EINVAL; }
        else if (!request->directory_offset || request->directory_offset < held->directory_position) {
          rewinddir(held->directory);
          held->directory_position = 0;
        }
#else
        if (!request->directory_offset) seekdir(held->directory, held->directory_start);
        else {
          long cookie;
          memcpy(&cookie, &request->directory_offset, sizeof(cookie));
          seekdir(held->directory, cookie);
        }
#endif
        if (errno) result = -1;
        size_t dots = 0;
        while (!result && request->count < request->length) {
          errno = 0;
          struct dirent* entry = readdir(held->directory);
          if (!entry) {
            if (errno) result = -1;
#if defined(__APPLE__)
            else if (held->directory_position < request->directory_offset) { result = -1; errno = EAGAIN; }
#endif
            else request->eof = true;
            break;
          }
          if (entry->d_reclen <= offsetof(struct dirent, d_name)) { result = -1; errno = EIO; break; }
          size_t available = entry->d_reclen - offsetof(struct dirent, d_name);
          if (available > sizeof(entry->d_name)) available = sizeof(entry->d_name);
          const size_t length = strnlen(entry->d_name, available);
          if (!length || length >= available || memchr(entry->d_name, '/', length)) { result = -1; errno = EIO; break; }
          if ((length == 1 && entry->d_name[0] == '.')
              || (length == 2 && entry->d_name[0] == '.' && entry->d_name[1] == '.')) {
            if (++dots > 2) { result = -1; errno = EAGAIN; break; }
            continue;
          }
#if defined(__APPLE__)
          if (held->directory_position == UINT64_MAX) { result = -1; errno = EOVERFLOW; break; }
          const uint64_t cookie = ++held->directory_position;
          if (cookie <= request->directory_offset) continue;
#else
          errno = 0;
          const long cookie = telldir(held->directory);
          if (cookie == -1 && errno) { result = -1; break; }
          if (!cookie) { result = -1; errno = ENOTSUP; break; }
#endif
          uint32_t mode;
          switch (entry->d_type) {
            case DT_REG: mode = S_IFREG; break;
            case DT_DIR: mode = S_IFDIR; break;
            case DT_LNK: mode = S_IFLNK; break;
            case DT_CHR: mode = S_IFCHR; break;
            case DT_FIFO: mode = S_IFIFO; break;
            case DT_SOCK: mode = S_IFSOCK; break;
            case DT_UNKNOWN: {
              struct stat metadata;
              if (retained_child_stat(held->descriptor, entry->d_name, &metadata) < 0) {
                result = -1;
                if (errno == ENOENT) errno = EAGAIN;
                break;
              }
              mode = metadata.st_mode & S_IFMT;
              if (!S_ISREG(mode) && !S_ISDIR(mode) && !S_ISLNK(mode) && !S_ISCHR(mode)
                  && !S_ISFIFO(mode) && !S_ISSOCK(mode)) { result = -1; errno = ENOTSUP; }
              break;
            }
            default: result = -1; errno = ENOTSUP; break;
          }
          if (result) break;
          RealDirectoryEntry* copied = &request->entries[request->count++];
          copied->next_offset = (uint64_t)cookie;
          copied->mode = mode;
          copied->length = length;
          memcpy(copied->name, entry->d_name, length);
        }
#if defined(__APPLE__)
        if (!result && held->directory_position > held->directory_issued)
          held->directory_issued = held->directory_position;
#endif
      }
      const int saved_errno = errno;
      pthread_mutex_unlock(&held->directory_lock);
      errno = saved_errno;
      break;
    }
    case REAL_CLOSE:
    case REAL_RELEASEDIR:
      /* Never retry a descriptor number after a close syscall has run. */
      result = close_real_descriptor(request->closing);
      break;
  }
  request->captured_errno = result < 0 ? errno : 0;
  if (!request->captured_errno && (request->operation == REAL_ROOT || request->operation == REAL_LOOKUP || request->operation == REAL_CREATE
      || request->operation == REAL_MKDIR || request->operation == REAL_SYMLINK || request->operation == REAL_RETAIN || request->operation == REAL_CREATE_ANONYMOUS)) {
    if (retained_stat(request->opened, &request->metadata) < 0) request->captured_errno = errno;
  }
  if (!request->captured_errno && (request->opened >= 0 || request->operation == REAL_STAT || request->operation == REAL_SETATTR)) {
#if defined(__linux__) && defined(SYS_statx)
    struct statx extended;
    const int fd = request->opened >= 0 ? request->opened : request->descriptor;
    /* Birthtime is optional. Query the same retained descriptor; unsupported
     * kernels/filesystems do not invalidate otherwise successful metadata. */
    if (syscall(SYS_statx, fd, "", AT_EMPTY_PATH | AT_SYMLINK_NOFOLLOW, STATX_BTIME, &extended) == 0
        && (extended.stx_mask & STATX_BTIME)) {
      request->birthtime_available = true;
      request->birthtime_sec = extended.stx_btime.tv_sec;
      request->birthtime_nsec = extended.stx_btime.tv_nsec;
    }
#elif defined(__APPLE__)
    request->birthtime_available = true;
    request->birthtime_sec = request->metadata.st_birthtimespec.tv_sec;
    request->birthtime_nsec = request->metadata.st_birthtimespec.tv_nsec;
#endif
  }
#if defined(__APPLE__)
  if (!request->captured_errno && request->operation == REAL_LOOKUP && S_ISLNK(request->metadata.st_mode)) {
    /* Darwin freadlink cannot read an unlinked symlink even while its vnode is
     * retained. Capture the immutable target before exposing the lookup. */
    free(request->bytes); free(request->bytes2);
    request->length = 65536;
    request->bytes = malloc(request->length);
    if (!request->bytes) request->captured_errno = ENOMEM;
    else {
      const ssize_t count = freadlink(request->opened, (char*)request->bytes, request->length);
      if (count < 0) request->captured_errno = errno == EINVAL ? EAGAIN : errno;
      else if ((size_t)count == request->length) request->captured_errno = ENAMETOOLONG;
      else request->count = (size_t)count;
    }
  }
#endif
  if (request->opened >= 0) request->acquired->descriptor = request->opened;
  if (request->captured_errno && request->opened >= 0) {
    close_real_descriptor(request->acquired);
    request->opened = -1;
  }
}

static napi_status real_number(napi_env env, napi_value target, const char* name, uint32_t value) {
  napi_value field;
  napi_status status = napi_create_uint32(env, value, &field);
  return status == napi_ok ? napi_set_named_property(env, target, name, field) : status;
}
static napi_status real_signed(napi_env env, napi_value target, const char* name, int64_t value) {
  napi_value field;
  napi_status status = napi_create_bigint_int64(env, value, &field);
  return status == napi_ok ? napi_set_named_property(env, target, name, field) : status;
}
static napi_status real_unsigned(napi_env env, napi_value target, const char* name, uint64_t value) {
  napi_value field;
  napi_status status = napi_create_bigint_uint64(env, value, &field);
  return status == napi_ok ? napi_set_named_property(env, target, name, field) : status;
}

static napi_status real_metadata(napi_env env, napi_value result, const RealRequest* request) {
  const struct stat* metadata = &request->metadata;
  napi_value stat;
  napi_status status = napi_create_object(env, &stat);
#define REAL_FIELD(call) do { if (status == napi_ok) status = (call); } while (0)
  REAL_FIELD(real_unsigned(env, stat, "dev", metadata->st_dev));
  REAL_FIELD(real_unsigned(env, stat, "ino", metadata->st_ino));
  REAL_FIELD(real_number(env, stat, "mode", metadata->st_mode));
  REAL_FIELD(real_number(env, stat, "uid", metadata->st_uid));
  REAL_FIELD(real_number(env, stat, "gid", metadata->st_gid));
  REAL_FIELD(real_signed(env, stat, "size", metadata->st_size));
  REAL_FIELD(real_unsigned(env, stat, "nlink", metadata->st_nlink));
  REAL_FIELD(real_signed(env, stat, "blocks", metadata->st_blocks));
  if (metadata->st_blksize > 0) REAL_FIELD(real_signed(env, stat, "ioBlockSize", metadata->st_blksize));
  REAL_FIELD(real_unsigned(env, stat, "rdevMajor", major(metadata->st_rdev)));
  REAL_FIELD(real_unsigned(env, stat, "rdevMinor", minor(metadata->st_rdev)));
  if (request->birthtime_available) {
    REAL_FIELD(real_signed(env, stat, "birthtimeSec", request->birthtime_sec));
    REAL_FIELD(real_number(env, stat, "birthtimeNsec", request->birthtime_nsec));
  }
#if defined(__APPLE__)
#define st_atim st_atimespec
#define st_mtim st_mtimespec
#define st_ctim st_ctimespec
#endif
  REAL_FIELD(real_signed(env, stat, "atimeSec", metadata->st_atim.tv_sec));
  REAL_FIELD(real_number(env, stat, "atimeNsec", metadata->st_atim.tv_nsec));
  REAL_FIELD(real_signed(env, stat, "mtimeSec", metadata->st_mtim.tv_sec));
  REAL_FIELD(real_number(env, stat, "mtimeNsec", metadata->st_mtim.tv_nsec));
  REAL_FIELD(real_signed(env, stat, "ctimeSec", metadata->st_ctim.tv_sec));
  REAL_FIELD(real_number(env, stat, "ctimeNsec", metadata->st_ctim.tv_nsec));
  REAL_FIELD(napi_set_named_property(env, result, "stat", stat));
#undef REAL_FIELD
  return status;
}

static napi_status real_directory_page(napi_env env, napi_value result, const RealRequest* request) {
  napi_value entries;
  napi_status status = napi_create_array_with_length(env, request->count, &entries);
  for (size_t index = 0; status == napi_ok && index < request->count; index++) {
    const RealDirectoryEntry* copied = &request->entries[index];
    napi_value entry, name;
    status = napi_create_object(env, &entry);
    if (status == napi_ok) status = napi_create_buffer_copy(env, copied->length, copied->name, NULL, &name);
    if (status == napi_ok) status = napi_set_named_property(env, entry, "name", name);
    if (status == napi_ok) status = real_number(env, entry, "mode", copied->mode);
    if (status == napi_ok) status = real_unsigned(env, entry, "nextOffset", copied->next_offset);
    if (status == napi_ok) status = napi_set_element(env, entries, (uint32_t)index, entry);
  }
  if (status == napi_ok) status = napi_set_named_property(env, result, "entries", entries);
  napi_value eof;
  if (status == napi_ok) status = napi_get_boolean(env, request->eof, &eof);
  if (status == napi_ok) status = napi_set_named_property(env, result, "eof", eof);
  return status;
}

/* Promise ownership stays in JS. Unlike napi_deferred, a callback reference
 * can be deleted during teardown without running JS or settling a Promise. */
static napi_status deliver_real(napi_env env, napi_ref reference, napi_value result, napi_status status) {
  napi_value callback, receiver, args[2];
  if (status == napi_ok) status = napi_get_null(env, &args[0]);
  else {
    args[0] = native_failure(env, "Native real operation failed", status, napi_ok);
    if (!args[0]) return napi_pending_exception;
    status = napi_get_undefined(env, &result);
  }
  args[1] = result;
  if (status == napi_ok) status = napi_get_reference_value(env, reference, &callback);
  if (status == napi_ok) status = napi_get_undefined(env, &receiver);
  if (status == napi_ok) status = napi_call_function(env, receiver, callback, 2, args, NULL);
  return status;
}

static void complete_real(napi_env env, RealRequest* request) {
  napi_status status = env && !request->state->closing ? napi_ok : napi_cancelled;
  // Reserve before exposing the fd. Failure leaves it request-owned for cleanup.
  if (status == napi_ok && request->opened >= 0 && !request->state->closing
      && !reserve_real_descriptor(request->state)) status = napi_generic_failure;
  if (status == napi_ok && !request->captured_errno && request->operation == REAL_IO_FLAGS && (request->mask & 1)) {
    RealDescriptor* held = find_real_descriptor(request->state, request->descriptor);
    if (held) held->direct_io = true;
  }
  napi_value result = NULL;
  if (status == napi_ok) status = napi_create_object(env, &result);
  if (status == napi_ok) status = real_number(env, result, "errno", request->captured_errno);
  if (status == napi_ok && request->operation == REAL_SEEK) status = real_signed(env, result, "offset", request->offset);
  if (status == napi_ok && !request->captured_errno) {
    if (request->opened >= 0) status = real_number(env, result, "fd", request->opened);
    if (status == napi_ok && (request->opened >= 0 || request->operation == REAL_STAT || request->operation == REAL_SETATTR))
      status = real_metadata(env, result, request);
    if (status == napi_ok && (request->operation == REAL_WRITE || request->operation == REAL_APPEND))
      status = real_number(env, result, "count", request->count);
    if (status == napi_ok && request->operation == REAL_APPEND && request->position_available)
      status = real_signed(env, result, "position", request->offset);
    if (status == napi_ok && (request->operation == REAL_READ || request->operation == REAL_READLINK || request->operation == REAL_GETPATH
        || (request->operation == REAL_LOOKUP && request->count > 0))) {
      napi_value bytes;
      status = napi_create_buffer_copy(env, request->count, request->bytes, NULL, &bytes);
      if (status == napi_ok) status = napi_set_named_property(env, result, "bytes", bytes);
    }
  }
  if (status == napi_ok && !request->captured_errno && request->operation == REAL_READDIR)
    status = real_directory_page(env, result, request);
  if (env && !request->state->closing) {
    const napi_status delivery = deliver_real(env, request->callback, result, status);
    if (status == napi_ok) status = delivery;
  }
  napi_delete_reference(request->state->env, request->callback);
  if (request->opened >= 0 && status == napi_ok && !request->state->closing) {
    return_real_descriptor(request->state, request->acquired);
    request->acquired = NULL;
  }
  // A canceled close still owns its detached descriptor. Directory storage is
  // retained until queued users retire, even if a direct caller closed early.
  if (request->closing && !request->executed) close_real_descriptor(request->closing);
  release_real_descriptor_use(request->closing);
  release_real_descriptor_use(request->directory);
  destroy_real_descriptor(request->acquired);
  free(request->entries);
  free(request->bytes); free(request->bytes2);
  RealState* state = request->state;
  const bool shutting_down = state->closing;
  state->pending--;
  free(request);
  if (!state->pending && !shutting_down && env) napi_unref_threadsafe_function(env, state->completion);
}

static void drain_real_completions(napi_env env, napi_value callback, void* context, void* data) {
  (void)callback; (void)data;
  RealState* state = context;
  pthread_mutex_lock(&state->queue_lock);
  RealRequest* request = state->completed;
  state->completed = NULL;
  pthread_mutex_unlock(&state->queue_lock);
  while (request) {
    RealRequest* next = request->next;
    complete_real(env, request);
    request = next;
  }
}

static void finalize_real_workers(napi_env env, void* data, void* hint) {
  (void)env; (void)hint;
  RealState* state = data;
  state->completion = NULL;
  finish_real_state(state);
}

static void* run_real_worker(void* data) {
  RealState* state = data;
  bool notify = true;
  for (;;) {
    pthread_mutex_lock(&state->queue_lock);
    while (!state->queued && !state->stopping) pthread_cond_wait(&state->queue_ready, &state->queue_lock);
    RealRequest* request = state->queued;
    const bool stopping = state->stopping;
    if (!request) { pthread_mutex_unlock(&state->queue_lock); return NULL; }
    state->queued = request->next;
    if (!state->queued) state->queued_tail = NULL;
    pthread_mutex_unlock(&state->queue_lock);
    if (!stopping) execute_real(request);
    pthread_mutex_lock(&state->queue_lock);
    request->next = state->completed;
    state->completed = request;
    pthread_mutex_unlock(&state->queue_lock);
    // Keep ownership in the completed list even when Node has stopped accepting
    // callbacks. The cleanup hook joins workers and retires that list itself.
    if (notify && napi_call_threadsafe_function(state->completion, NULL, napi_tsfn_nonblocking) != napi_ok) notify = false;
  }
}

static bool real_integer(napi_env env, napi_value value, int maximum, int* result) {
  napi_valuetype type;
  double number;
  if (!checked(env, napi_typeof(env, value, &type))) return false;
  if (type != napi_number) { napi_throw_type_error(env, NULL, "expected a nonnegative integer"); return false; }
  if (!checked(env, napi_get_value_double(env, value, &number))) return false;
  if (!(number >= 0 && number <= maximum) || number != (int)number) {
    napi_throw_range_error(env, NULL, "integer is outside the supported range"); return false;
  }
  *result = (int)number;
  return true;
}

static bool real_name(napi_env env, napi_value value, unsigned char** output, bool target) {
  napi_typedarray_type type; size_t length, offset; void* input; napi_value buffer; bool typed;
  if (!checked(env, napi_is_typedarray(env, value, &typed))) return false;
  if (!typed) { napi_throw_type_error(env, NULL, "name must be Uint8Array"); return false; }
  if (!checked(env, napi_get_typedarray_info(env, value, &type, &length, &input, &buffer, &offset))) return false;
  if (type != napi_uint8_array || !length || length > (target ? 65536u : 4096u)) {
    napi_throw_range_error(env, NULL, "invalid native name"); return false;
  }
  if (memchr(input, 0, length) || (!target && (memchr(input, '/', length)
      || (length == 1 && !memcmp(input, ".", 1)) || (length == 2 && !memcmp(input, "..", 2))))) {
    napi_throw_range_error(env, NULL, "invalid native name"); return false;
  }
  *output = malloc(length + 1);
  if (!*output) { napi_throw_error(env, NULL, "Unable to allocate native name"); return false; }
  memcpy(*output, input, length); (*output)[length] = 0;
  return true;
}
static napi_value real_operation(napi_env env, napi_callback_info info) {
  size_t count = 7;
  napi_value args[7];
  void* operation;
  CHECK(napi_get_cb_info(env, info, &count, args, NULL, &operation));
  const RealOperation kind = (RealOperation)(uintptr_t)operation;
  const size_t expected = kind == REAL_RENAME ? 5 : kind == REAL_CREATE ? 4
    : kind == REAL_MKDIR || kind == REAL_UNLINK || kind == REAL_LINK || kind == REAL_SYMLINK ? 3 : kind == REAL_LOOKUP || kind == REAL_ACCESS || kind == REAL_IO_FLAGS || kind == REAL_OPEN || kind == REAL_APPEND || kind == REAL_SETATTR || kind == REAL_FSYNC || kind == REAL_FSYNCDIR || kind == REAL_CREATE_ANONYMOUS ? 2 : kind == REAL_READ || kind == REAL_READDIR || kind == REAL_WRITE || kind == REAL_ADVISE ? 3 : 1;
  if (count != expected + 1) { napi_throw_type_error(env, NULL, "invalid native operation arguments"); return NULL; }
  napi_valuetype callback_type;
  CHECK(napi_typeof(env, args[expected], &callback_type));
  if (callback_type != napi_function) { napi_throw_type_error(env, NULL, "expected native completion callback"); return NULL; }
  napi_value undefined;
  CHECK(napi_get_undefined(env, &undefined));
  RealRequest* request = calloc(1, sizeof(*request));
  if (!request) { napi_throw_error(env, NULL, "Unable to allocate native real request"); return NULL; }
  request->operation = kind;
  request->opened = -1;
  if (!checked(env, napi_get_instance_data(env, (void**)&request->state))) goto invalid;
  if (!request->state || request->state->closing) {
    napi_throw_error(env, "EBADF", "Native filesystem environment is closing"); goto invalid;
  }
  if (kind == REAL_ROOT || kind == REAL_LOOKUP || kind == REAL_OPEN || kind == REAL_OPENDIR || kind == REAL_CREATE || kind == REAL_MKDIR || kind == REAL_SYMLINK || kind == REAL_RETAIN || kind == REAL_CREATE_ANONYMOUS) {
    request->acquired = calloc(1, sizeof(*request->acquired));
    if (!request->acquired) { napi_throw_error(env, NULL, "Unable to allocate descriptor ownership"); goto invalid; }
    request->acquired->descriptor = -1;
    if (kind == REAL_OPENDIR) {
      if (pthread_mutex_init(&request->acquired->directory_lock, NULL)) {
        napi_throw_error(env, NULL, "Unable to allocate directory lock"); goto invalid;
      }
      request->acquired->directory_lock_ready = true;
    }
  }
  if (kind == REAL_SEEK) {
    napi_valuetype type;
    double descriptor;
    if (!checked(env, napi_typeof(env, args[0], &type))) goto invalid;
    if (type != napi_number) {
      napi_throw_type_error(env, NULL, "file descriptor must be an int32 number"); goto invalid;
    }
    if (!checked(env, napi_get_value_double(env, args[0], &descriptor))) goto invalid;
    if (!(descriptor >= INT_MIN && descriptor <= INT_MAX) || descriptor != (int)descriptor) {
      napi_throw_type_error(env, NULL, "file descriptor must be an int32 number"); goto invalid;
    }
    request->descriptor = (int)descriptor;
  } else if (kind != REAL_ROOT && !real_integer(env, args[0], INT_MAX, &request->descriptor)) goto invalid;
  RealDescriptor* authority = kind == REAL_ROOT || kind == REAL_SEEK ? NULL : find_real_descriptor(request->state, request->descriptor);
  // seekEnd borrows the caller's descriptor, including descriptors outside our ledger.
  request->descriptor_owned = kind == REAL_ROOT || kind == REAL_SEEK || authority != NULL;
  if (authority && authority->directory_lock_ready != (kind == REAL_READDIR || kind == REAL_FSYNCDIR || kind == REAL_RELEASEDIR))
    request->descriptor_owned = false;
  if (kind == REAL_RENAME || kind == REAL_LINK) {
    if (!real_integer(env, args[kind == REAL_RENAME ? 2 : 1], INT_MAX, &request->descriptor2)) goto invalid;
    RealDescriptor* destination = find_real_descriptor(request->state, request->descriptor2);
    request->descriptor2_owned = destination && !destination->directory_lock_ready;
  }
  if (kind == REAL_CREATE || kind == REAL_MKDIR || kind == REAL_UNLINK || kind == REAL_RENAME || kind == REAL_LINK || kind == REAL_SYMLINK) {
    if (!real_name(env, args[kind == REAL_LINK ? 2 : 1], &request->bytes, false)) goto invalid;
    if (kind == REAL_RENAME && !real_name(env, args[3], &request->bytes2, false)) goto invalid;
    if (kind == REAL_SYMLINK && !real_name(env, args[2], &request->bytes2, true)) goto invalid;
    if (kind == REAL_MKDIR || kind == REAL_CREATE) {
      int mode;
      if (!real_integer(env, args[2], 07777, &mode)) goto invalid;
      request->mode = (uint32_t)mode;
    }
    if (kind == REAL_CREATE && !real_integer(env, args[3], 2, &request->mask)) goto invalid;
    if (kind == REAL_UNLINK && !real_integer(env, args[2], 1, &request->mask)) goto invalid;
    if (kind == REAL_RENAME && !real_integer(env, args[4], 1, &request->mask)) goto invalid;
  } else if (kind == REAL_CREATE_ANONYMOUS) {
    int mode;
    if (!real_integer(env, args[1], 07777, &mode)) goto invalid;
    request->mode = (uint32_t)mode;
  } else if (kind == REAL_ROOT || kind == REAL_LOOKUP) {
    napi_typedarray_type type;
    size_t length, offset;
    void* input;
    napi_value buffer;
    bool typed = false;
    if (!checked(env, napi_is_typedarray(env, args[kind == REAL_ROOT ? 0 : 1], &typed))) goto invalid;
    if (!typed) { napi_throw_type_error(env, NULL, "name must be Uint8Array"); goto invalid; }
    if (!checked(env, napi_get_typedarray_info(env, args[kind == REAL_ROOT ? 0 : 1], &type, &length, &input, &buffer, &offset))) goto invalid;
    if (type != napi_uint8_array || !length || length > 4096u) {
      napi_throw_range_error(env, NULL, "invalid native pathname component"); goto invalid;
    }
    request->bytes = malloc(length + 1);
    if (!request->bytes) { napi_throw_error(env, NULL, "Unable to allocate native name"); goto invalid; }
    memcpy(request->bytes, input, length);
    request->bytes[length] = 0;
    if (memchr(request->bytes, 0, length) || (kind == REAL_ROOT ? request->bytes[0] != '/'
          : memchr(request->bytes, '/', length) || (length == 1 && !memcmp(request->bytes, ".", 1))
            || (length == 2 && !memcmp(request->bytes, "..", 2)))) {
      napi_throw_range_error(env, NULL, "invalid native pathname component"); goto invalid;
    }
  } else if (kind == REAL_ADVISE) {
    bool lossless;
    int64_t length;
    napi_valuetype type;
    if (!checked(env, napi_typeof(env, args[1], &type))) goto invalid;
    if (type != napi_bigint) { napi_throw_type_error(env, NULL, "offset must be bigint"); goto invalid; }
    if (!checked(env, napi_get_value_bigint_int64(env, args[1], &request->offset, &lossless))) goto invalid;
    if (!lossless || request->offset < 0) { napi_throw_range_error(env, NULL, "offset is outside off_t"); goto invalid; }
    if (!checked(env, napi_typeof(env, args[2], &type))) goto invalid;
    if (type != napi_bigint) { napi_throw_type_error(env, NULL, "length must be bigint"); goto invalid; }
    if (!checked(env, napi_get_value_bigint_int64(env, args[2], &length, &lossless))) goto invalid;
    if (!lossless || length < 0) { napi_throw_range_error(env, NULL, "length is outside off_t"); goto invalid; }
    request->length = (size_t)length;
  } else if (kind == REAL_IO_FLAGS) {
    if (!real_integer(env, args[1], 31, &request->mask)) goto invalid;
  } else if (kind == REAL_ACCESS) {
    if (!real_integer(env, args[1], 7, &request->mask)) goto invalid;
  } else if (kind == REAL_OPEN || kind == REAL_FSYNC || kind == REAL_FSYNCDIR) {
    if (kind == REAL_FSYNCDIR && request->descriptor_owned) request->directory = authority;
    if (!real_integer(env, args[1], kind == REAL_OPEN ? 2 : 1, &request->mask)) goto invalid;
  } else if (kind == REAL_SETATTR) {
    napi_valuetype type;
    napi_value keys;
    uint32_t length;
    if (!checked(env, napi_typeof(env, args[1], &type))) goto invalid;
    if (type != napi_object) { napi_throw_type_error(env, NULL, "attributes must be an object"); goto invalid; }
    if (!checked(env, napi_get_property_names(env, args[1], &keys)) || !checked(env, napi_get_array_length(env, keys, &length))) goto invalid;
    for (uint32_t index = 0; index < length; index++) {
      napi_value key, value;
      char name[32]; size_t size;
      if (!checked(env, napi_get_element(env, keys, index, &key)) || !checked(env, napi_get_value_string_utf8(env, key, name, sizeof(name), &size))
          || !checked(env, napi_get_property(env, args[1], key, &value)) || !checked(env, napi_typeof(env, value, &type))) goto invalid;
      if (!strcmp(name, "size") || !strcmp(name, "atimeNs") || !strcmp(name, "mtimeNs")) {
        int64_t exact; bool lossless;
        if (type != napi_bigint) { napi_throw_type_error(env, NULL, "exact attributes must be bigint"); goto invalid; }
        if (!checked(env, napi_get_value_bigint_int64(env, value, &exact, &lossless))) goto invalid;
        if (!lossless || (!strcmp(name, "size") && exact < 0)) { napi_throw_range_error(env, NULL, "attribute out of range"); goto invalid; }
        if (!strcmp(name, "size")) { request->attributes |= 1; request->size = exact; }
        else if (!strcmp(name, "atimeNs")) { request->attributes |= 16; request->atime = exact; }
        else { request->attributes |= 32; request->mtime = exact; }
      } else if (!strcmp(name, "mode") || !strcmp(name, "uid") || !strcmp(name, "gid")) {
        double number;
        if (type != napi_number) { napi_throw_type_error(env, NULL, "attribute must be an integer"); goto invalid; }
        if (!checked(env, napi_get_value_double(env, value, &number))) goto invalid;
        const double maximum = !strcmp(name, "mode") ? 07777 : 4294967294.0;
        if (!(number >= 0 && number <= maximum) || number != (uint32_t)number) { napi_throw_range_error(env, NULL, "attribute out of range"); goto invalid; }
        if (!strcmp(name, "mode")) { request->attributes |= 2; request->mode = (uint32_t)number; }
        else if (!strcmp(name, "uid")) { request->attributes |= 4; request->uid = (uint32_t)number; }
        else { request->attributes |= 8; request->gid = (uint32_t)number; }
      } else { napi_throw_type_error(env, NULL, "unsupported attribute"); goto invalid; }
    }
  } else if (kind == REAL_WRITE || kind == REAL_APPEND) {
    if (kind == REAL_WRITE) {
      napi_valuetype type; bool lossless;
      if (!checked(env, napi_typeof(env, args[1], &type))) goto invalid;
      if (type != napi_bigint) { napi_throw_type_error(env, NULL, "offset must be bigint"); goto invalid; }
      if (!checked(env, napi_get_value_bigint_int64(env, args[1], &request->offset, &lossless))) goto invalid;
      if (!lossless || request->offset < 0) { napi_throw_range_error(env, NULL, "offset is outside off_t"); goto invalid; }
    }
    napi_typedarray_type type; size_t length, offset; void* input; napi_value buffer; bool typed;
    const napi_value value = args[kind == REAL_WRITE ? 2 : 1];
    if (!checked(env, napi_is_typedarray(env, value, &typed))) goto invalid;
    if (!typed) { napi_throw_type_error(env, NULL, "bytes must be Uint8Array"); goto invalid; }
    if (!checked(env, napi_get_typedarray_info(env, value, &type, &length, &input, &buffer, &offset))) goto invalid;
    if (type != napi_uint8_array || length > 65536) { napi_throw_range_error(env, NULL, "invalid native write buffer"); goto invalid; }
    request->length = length;
    if (authority && authority->direct_io) {
      if (posix_memalign((void**)&request->bytes, (size_t)sysconf(_SC_PAGESIZE), length ? length : 1)) request->bytes = NULL;
    } else request->bytes = malloc(length ? length : 1);
    if (!request->bytes) { napi_throw_error(env, NULL, "Unable to allocate native write"); goto invalid; }
    memcpy(request->bytes, input, length);
  } else if (kind == REAL_READDIR) {
    napi_valuetype type;
    bool lossless = false;
    int maximum;
    if (!checked(env, napi_typeof(env, args[1], &type))) goto invalid;
    if (type != napi_bigint) { napi_throw_type_error(env, NULL, "directory cookie must be bigint"); goto invalid; }
    if (!checked(env, napi_get_value_bigint_uint64(env, args[1], &request->directory_offset, &lossless))) goto invalid;
    if (!lossless) { napi_throw_range_error(env, NULL, "directory cookie is outside u64"); goto invalid; }
    if (!real_integer(env, args[2], 256, &maximum)) goto invalid;
    request->length = (size_t)maximum;
    if (maximum) {
      request->entries = calloc(request->length, sizeof(*request->entries));
      if (!request->entries) { napi_throw_error(env, NULL, "Unable to allocate directory page"); goto invalid; }
    }
    if (request->descriptor_owned) request->directory = authority;
  } else if (kind == REAL_READ || kind == REAL_READLINK || kind == REAL_GETPATH) {
    request->length = 65536;
    if (kind == REAL_READ) {
      bool lossless = false;
      int length;
      napi_valuetype type;
      if (!checked(env, napi_typeof(env, args[1], &type))) goto invalid;
      if (type != napi_bigint) { napi_throw_type_error(env, NULL, "offset must be bigint"); goto invalid; }
      if (!checked(env, napi_get_value_bigint_int64(env, args[1], &request->offset, &lossless))) goto invalid;
      if (!lossless || request->offset < 0) { napi_throw_range_error(env, NULL, "offset is outside off_t"); goto invalid; }
      if (!real_integer(env, args[2], 65536, &length)) goto invalid;
      request->length = (size_t)length;
    }
    if (kind == REAL_READ && authority && authority->direct_io) {
      if (posix_memalign((void**)&request->bytes, (size_t)sysconf(_SC_PAGESIZE), request->length ? request->length : 1)) request->bytes = NULL;
    } else request->bytes = malloc(request->length ? request->length : 1);
    if (!request->bytes) { napi_throw_error(env, NULL, "Unable to allocate native read"); goto invalid; }
  }
  napi_status status = napi_create_reference(env, args[expected], 1, &request->callback);
  if (status != napi_ok) { checked(env, status); goto invalid; }
  status = request->state->pending ? napi_ok : napi_ref_threadsafe_function(env, request->state->completion);
  if (status != napi_ok) {
    deliver_real(env, request->callback, NULL, status);
    napi_delete_reference(env, request->callback);
    destroy_real_descriptor(request->acquired); free(request->entries); free(request->bytes); free(request->bytes2); free(request);
    return undefined;
  }
  if ((kind == REAL_CLOSE || kind == REAL_RELEASEDIR) && request->descriptor_owned) {
    request->closing = remove_real_descriptor(request->state, request->descriptor);
    request->closing->retired = true;
    request->closing->users++;
  }
  if (request->directory) request->directory->users++;
  request->state->pending++;
  pthread_mutex_lock(&request->state->queue_lock);
  if (request->state->queued_tail) request->state->queued_tail->next = request;
  else request->state->queued = request;
  request->state->queued_tail = request;
  pthread_cond_signal(&request->state->queue_ready);
  pthread_mutex_unlock(&request->state->queue_lock);
  return undefined;
invalid:
  destroy_real_descriptor(request->acquired); free(request->entries); free(request->bytes); free(request->bytes2); free(request);
  return NULL;
}

#if defined(__linux__)
#define _GNU_SOURCE
#define FUSE_USE_VERSION 31
#include <node_api.h>
#include <fuse_lowlevel.h>
#include <dlfcn.h>
#include <pthread.h>
#include <stdatomic.h>
#include <stdint.h>
#include <stdbool.h>
#include <errno.h>
#include <fcntl.h>
#include <stdlib.h>
#include <string.h>
#include <limits.h>
#include <math.h>
#include <poll.h>
#include <sys/socket.h>
#include <sys/wait.h>
#include <spawn.h>
#include <stdio.h>
#include <unistd.h>

/* Keep the existing addon ABI floor when the build host has glibc >= 2.34. */
#if defined(__GLIBC__)
#if defined(__x86_64__)
#define SAFE_FUSE_GLIBC_ABI "GLIBC_2.2.5"
#elif defined(__aarch64__)
#define SAFE_FUSE_GLIBC_ABI "GLIBC_2.17"
#else
#error Unsupported Linux native architecture
#endif
__asm__(".symver dlopen,dlopen@" SAFE_FUSE_GLIBC_ABI);
__asm__(".symver dlsym,dlsym@" SAFE_FUSE_GLIBC_ABI);
__asm__(".symver dlclose,dlclose@" SAFE_FUSE_GLIBC_ABI);
__asm__(".symver pthread_create,pthread_create@" SAFE_FUSE_GLIBC_ABI);
__asm__(".symver pthread_join,pthread_join@" SAFE_FUSE_GLIBC_ABI);
#endif

#define SYMBOLS(X) \
 X(fuse_version) \
 X(fuse_session_mount) X(fuse_session_fd) X(fuse_session_exited) \
 X(fuse_session_receive_buf) X(fuse_session_process_buf) X(fuse_opt_free_args) \
 X(fuse_session_exit) X(fuse_session_unmount) X(fuse_session_destroy) \
 X(fuse_req_userdata) X(fuse_req_ctx) X(fuse_req_interrupt_func) X(fuse_req_interrupted) \
 X(fuse_reply_err) X(fuse_reply_none) X(fuse_reply_entry) X(fuse_reply_attr) \
 X(fuse_reply_open) X(fuse_reply_buf) X(fuse_reply_readlink) X(fuse_add_direntry)
/* 3.17 restored struct layouts and changed the SONAME. Do not mix header ABIs
 * or resolve the old compatibility constructor through an unversioned alias. */
#if FUSE_MAJOR_VERSION != 3
#error Kernel FUSE requires libfuse 3 headers
#elif FUSE_MINOR_VERSION >= 17
#define SAFE_FUSE_SONAME "libfuse3.so.4"
static __typeof__(&fuse_session_new_versioned) p_fuse_session_new_versioned;
#else
#define SAFE_FUSE_SONAME "libfuse3.so.3"
static __typeof__(&fuse_session_new) p_fuse_session_new;
#endif
#define DECLARE(name) static __typeof__(&name) p_##name;
SYMBOLS(DECLARE)
static pthread_mutex_t library_lock = PTHREAD_MUTEX_INITIALIZER;
static void *library;

typedef enum { READY, STOPPED, INTERRUPT, LOOKUP, FORGET, GETATTR, ACCESS, OPEN,
  READ, RELEASE, READLINK, OPENDIR, READDIR, RELEASEDIR } Operation;
static const char *op_names[] = { "ready", "stopped", "interrupt", "lookup", "forget",
  "getattr", "access", "open", "read", "release", "readlink", "opendir", "readdir", "releasedir" };
typedef struct Mount Mount;
typedef struct Request {
  struct Request *next;
  Mount *mount;
  fuse_req_t req;
  uint64_t id;
  Operation op;
  size_t size;
  atomic_bool interrupted;
} Request;
typedef struct Event {
  Operation op;
  uint64_t id, ino, fh, offset, count;
  int flags, mask, code;
  size_t size, name_length;
  bool has_fh, interrupted;
  char name[];
} Event;
struct Mount {
  struct fuse_session *session;
  pthread_t thread;
  pid_t serving_tid;
  pthread_mutex_t requests_lock;
  Request *requests;
  napi_threadsafe_function callback;
  atomic_uint owners;
  atomic_bool closing;
  bool thread_started, cleanup_hook;
  uint64_t next_id;
  int wake[2];
};

static const char *load_library(void) {
  const char *error = NULL;
  pthread_mutex_lock(&library_lock);
  if (!library) {
    library = dlopen(SAFE_FUSE_SONAME, RTLD_NOW | RTLD_LOCAL);
    if (library) {
#define LOAD(name) do { \
  p_##name = (__typeof__(p_##name))dlsym(library, #name); \
  if (!p_##name) { error = "Unsupported " SAFE_FUSE_SONAME ": missing " #name; goto bad; } \
} while (0);
      SYMBOLS(LOAD)
      /* Even SONAME 3 had incompatible layouts between minor releases. */
      if (p_fuse_version() != FUSE_VERSION) {
        error = "libfuse3 runtime/header version mismatch; rebuild safe-fs with the installed libfuse3 development headers";
        goto bad;
      }
#if FUSE_MINOR_VERSION >= 17
      LOAD(fuse_session_new_versioned)
#else
      LOAD(fuse_session_new)
#endif
#undef LOAD
    } else {
      error = "Kernel FUSE requires " SAFE_FUSE_SONAME " matching its build headers; install that runtime or rebuild safe-fs with the installed libfuse3 development headers";
    }
  }
  pthread_mutex_unlock(&library_lock);
  return error;
bad:
  dlclose(library);
  library = NULL;
  pthread_mutex_unlock(&library_lock);
  return error;
}
static void release_mount(Mount *m) {
  if (atomic_fetch_sub(&m->owners, 1) == 1) {
    pthread_mutex_destroy(&m->requests_lock);
    free(m);
  }
}
static Event *event_new(Operation op, size_t name_length) {
  Event *e = calloc(1, sizeof(*e) + name_length);
  if (e) { e->op = op; e->name_length = name_length; }
  return e;
}
static void send_event(Mount *m, Event *e) {
  if (e && napi_call_threadsafe_function(m->callback, e, napi_tsfn_nonblocking) != napi_ok) free(e);
}
static void on_interrupt(fuse_req_t req, void *data) {
  (void)req;
  Request *r = data;
  atomic_store(&r->interrupted, true);
  Event *e = event_new(INTERRUPT, 0);
  if (e) e->id = r->id;
  send_event(r->mount, e);
}
static void submit(fuse_req_t req, Event *e) {
  Mount *m = p_fuse_req_userdata(req);
  if (!e) { p_fuse_reply_err(req, ENOMEM); return; }
  if (atomic_load(&m->closing)) { free(e); p_fuse_reply_err(req, EINTR); return; }
  /* Linux supplies the requesting task's TID, including libuv pool threads.
   * Never queue a reply onto the JS thread blocked on this very request.
   * Node's async recursive Dir iterator also makes synchronous descent calls. */
  if (p_fuse_req_ctx(req)->pid == m->serving_tid) {
    free(e); p_fuse_reply_err(req, ENOTSUP); return;
  }
  Request *r = calloc(1, sizeof(*r));
  if (!r) { free(e); p_fuse_reply_err(req, ENOMEM); return; }
  atomic_init(&r->interrupted, false);
  r->mount = m; r->req = req; r->op = e->op; r->size = e->size;
  r->id = ++m->next_id;
  e->id = r->id;
  pthread_mutex_lock(&m->requests_lock);
  r->next = m->requests; m->requests = r;
  pthread_mutex_unlock(&m->requests_lock);
  p_fuse_req_interrupt_func(req, on_interrupt, r);
  e->interrupted = p_fuse_req_interrupted(req) != 0;
  send_event(m, e);
}
static void on_init(void *data, struct fuse_conn_info *conn) {
  Mount *m = data;
  conn->want &= ~(FUSE_CAP_READDIRPLUS | FUSE_CAP_READDIRPLUS_AUTO |
                  FUSE_CAP_WRITEBACK_CACHE | FUSE_CAP_PARALLEL_DIROPS | FUSE_CAP_CACHE_SYMLINKS |
                  FUSE_CAP_SPLICE_READ | FUSE_CAP_SPLICE_WRITE | FUSE_CAP_SPLICE_MOVE);
  send_event(m, event_new(READY, 0));
}
static void on_lookup(fuse_req_t r, fuse_ino_t ino, const char *name) {
  size_t n = strlen(name);
  Event *e = event_new(LOOKUP, n);
  if (e) { e->ino = ino; memcpy(e->name, name, n); }
  submit(r, e);
}
static void on_forget(fuse_req_t r, fuse_ino_t ino, uint64_t count) {
  Mount *m = p_fuse_req_userdata(r);
  Event *e = event_new(FORGET, 0);
  if (e) { e->ino = ino; e->count = count; }
  p_fuse_reply_none(r);
  send_event(m, e);
}
static void on_forget_multi(fuse_req_t r, size_t count, struct fuse_forget_data *items) {
  Mount *m = p_fuse_req_userdata(r);
  for (size_t i = 0; i < count; i++) {
    Event *e = event_new(FORGET, 0);
    if (e) { e->ino = items[i].ino; e->count = items[i].nlookup; }
    send_event(m, e);
  }
  p_fuse_reply_none(r);
}
static void on_getattr(fuse_req_t r, fuse_ino_t ino, struct fuse_file_info *fi) {
  Event *e = event_new(GETATTR, 0);
  if (e) { e->ino = ino; if (fi) { e->has_fh = true; e->fh = fi->fh; } }
  submit(r, e);
}
static void on_access(fuse_req_t r, fuse_ino_t ino, int mask) {
  Event *e = event_new(ACCESS, 0);
  if (e) { e->ino = ino; e->mask = mask; }
  submit(r, e);
}
static void open_request(fuse_req_t r, fuse_ino_t ino, struct fuse_file_info *fi, Operation op) {
  Event *e = event_new(op, 0);
  if (e) { e->ino = ino; e->flags = fi->flags; }
  submit(r, e);
}
static void on_open(fuse_req_t r, fuse_ino_t ino, struct fuse_file_info *fi) { open_request(r, ino, fi, OPEN); }
static void on_opendir(fuse_req_t r, fuse_ino_t ino, struct fuse_file_info *fi) { open_request(r, ino, fi, OPENDIR); }
static void read_request(fuse_req_t r, fuse_ino_t ino, size_t size, off_t off, struct fuse_file_info *fi, Operation op) {
  Event *e = event_new(op, 0);
  if (e) { e->ino = ino; e->has_fh = true; e->fh = fi->fh; e->offset = (uint64_t)off; e->size = size; }
  submit(r, e);
}
static void on_read(fuse_req_t r, fuse_ino_t ino, size_t n, off_t off, struct fuse_file_info *fi) { read_request(r, ino, n, off, fi, READ); }
static void on_readdir(fuse_req_t r, fuse_ino_t ino, size_t n, off_t off, struct fuse_file_info *fi) { read_request(r, ino, n, off, fi, READDIR); }
static void release_request(fuse_req_t r, fuse_ino_t ino, struct fuse_file_info *fi, Operation op) {
  Event *e = event_new(op, 0);
  if (e) { e->ino = ino; e->has_fh = true; e->fh = fi->fh; }
  submit(r, e);
}
static void on_release(fuse_req_t r, fuse_ino_t ino, struct fuse_file_info *fi) { release_request(r, ino, fi, RELEASE); }
static void on_releasedir(fuse_req_t r, fuse_ino_t ino, struct fuse_file_info *fi) { release_request(r, ino, fi, RELEASEDIR); }
static void on_readlink(fuse_req_t r, fuse_ino_t ino) {
  Event *e = event_new(READLINK, 0); if (e) e->ino = ino; submit(r, e);
}
static void *session_loop(void *data) {
  Mount *m = data;
  int code = 0;
  int fd = p_fuse_session_fd(m->session);
  int flags = fcntl(fd, F_GETFL);
  if (flags >= 0) fcntl(fd, F_SETFL, flags | O_NONBLOCK);
  struct pollfd descriptors[2] = { { .fd = fd, .events = POLLIN }, { .fd = m->wake[0], .events = POLLIN } };
  struct fuse_buf buffer = {0};
  while (!atomic_load(&m->closing) && !p_fuse_session_exited(m->session)) {
    int ready = poll(descriptors, 2, -1);
    if (ready < 0) { if (errno == EINTR) continue; code = -errno; break; }
    if (descriptors[1].revents || atomic_load(&m->closing)) break;
    if (descriptors[0].revents & (POLLIN | POLLERR | POLLHUP)) {
      int received = p_fuse_session_receive_buf(m->session, &buffer);
      if (received == -EINTR || received == -EAGAIN) continue;
      if (received <= 0) { code = received == -ENODEV ? 0 : received; break; }
      p_fuse_session_process_buf(m->session, &buffer);
    }
  }
  free(buffer.mem);
  Event *e = event_new(STOPPED, 0);
  if (e) e->code = code;
  send_event(m, e);
  napi_release_threadsafe_function(m->callback, napi_tsfn_release);
  return NULL;
}
static Request *take_request(Mount *m, uint64_t id) {
  pthread_mutex_lock(&m->requests_lock);
  Request **at = &m->requests;
  while (*at && (*at)->id != id) at = &(*at)->next;
  Request *r = *at;
  if (r) *at = r->next;
  pthread_mutex_unlock(&m->requests_lock);
  if (r) p_fuse_req_interrupt_func(r->req, NULL, NULL);
  return r;
}
static void stop_mount(Mount *m) {
  if (atomic_exchange(&m->closing, true)) return;
  if (m->session) {
    p_fuse_session_exit(m->session);
    if (m->thread_started) {
      char wake = 1;
      ssize_t sent = write(m->wake[1], &wake, 1);
      (void)sent;
      pthread_join(m->thread, NULL);
    }
    Request *r;
    while ((r = m->requests)) {
      m->requests = r->next;
      p_fuse_req_interrupt_func(r->req, NULL, NULL);
      p_fuse_reply_err(r->req, EINTR);
      free(r);
    }
    p_fuse_session_destroy(m->session);
    m->session = NULL;
  }
  if (m->wake[0] >= 0) { close(m->wake[0]); m->wake[0] = -1; }
  if (m->wake[1] >= 0) { close(m->wake[1]); m->wake[1] = -1; }
}
static void environment_cleanup(void *data) {
  Mount *m = data;
  m->cleanup_hook = false;
  stop_mount(m);
}
static void object_finalize(napi_env env, void *data, void *hint) {
  (void)hint;
  Mount *m = data;
  if (m->cleanup_hook) { napi_remove_env_cleanup_hook(env, environment_cleanup, m); m->cleanup_hook = false; }
  stop_mount(m);
  release_mount(m);
}
static void callback_finalize(napi_env env, void *data, void *hint) {
  (void)env; (void)hint; release_mount(data);
}
static napi_value named(napi_env env, napi_value value, const char *name) {
  napi_value result; if (napi_get_named_property(env, value, name, &result) != napi_ok) return NULL; return result;
}
static bool uint64_value(napi_env env, napi_value value, uint64_t *result) {
  bool lossless; return value && napi_get_value_bigint_uint64(env, value, result, &lossless) == napi_ok && lossless;
}
static bool int64_value(napi_env env, napi_value value, int64_t *result) {
  bool lossless; return value && napi_get_value_bigint_int64(env, value, result, &lossless) == napi_ok && lossless;
}
static bool uint32_value(napi_env env, napi_value value, uint32_t *result) {
  double number;
  if (!value || napi_get_value_double(env, value, &number) != napi_ok || !isfinite(number) || number < 0 || number > UINT32_MAX || number != (uint32_t)number) return false;
  *result = (uint32_t)number; return true;
}
static bool bytes_value(napi_env env, napi_value value, char **bytes, size_t *size) {
  napi_typedarray_type type; void *data; napi_value buffer; size_t offset;
  if (!value || napi_get_typedarray_info(env, value, &type, size, &data, &buffer, &offset) != napi_ok || type != napi_uint8_array) return false;
  *bytes = data; return true;
}
static bool get_stat(napi_env env, napi_value value, struct stat *s) {
  uint64_t ino, links, blocks;
  uint32_t mode, uid, gid, ns;
  int64_t size, seconds;
  memset(s, 0, sizeof(*s));
  if (!value || !uint64_value(env, named(env, value, "ino"), &ino)
      || !uint64_value(env, named(env, value, "nlink"), &links)
      || !uint64_value(env, named(env, value, "blocks"), &blocks)
      || !int64_value(env, named(env, value, "size"), &size)
      || !uint32_value(env, named(env, value, "mode"), &mode)
      || !uint32_value(env, named(env, value, "uid"), &uid)
      || !uint32_value(env, named(env, value, "gid"), &gid)
      || links > UINT32_MAX || blocks > INT64_MAX || size < 0) return false;
  s->st_ino = ino; s->st_nlink = links; s->st_blocks = blocks; s->st_size = size;
  s->st_mode = mode; s->st_uid = uid; s->st_gid = gid; s->st_blksize = 4096;
#define TIME(field, member) \
  if (!int64_value(env, named(env, value, field "Sec"), &seconds) || \
      !uint32_value(env, named(env, value, field "Nsec"), &ns) || ns >= 1000000000) return false; \
  s->member.tv_sec = seconds; s->member.tv_nsec = ns;
  TIME("atime", st_atim) TIME("mtime", st_mtim) TIME("ctime", st_ctim)
  return true;
}
static void set_u64(napi_env env, napi_value object, const char *name, uint64_t number) {
  napi_value value; napi_create_bigint_uint64(env, number, &value); napi_set_named_property(env, object, name, value);
}
static void set_number(napi_env env, napi_value object, const char *name, double number) {
  napi_value value; napi_create_double(env, number, &value); napi_set_named_property(env, object, name, value);
}
static void deliver_event(napi_env env, napi_value callback, void *context, void *data) {
  Mount *m = context;
  Event *e = data;
  if (env && callback) {
    if (e->id) {
      bool found = false;
      pthread_mutex_lock(&m->requests_lock);
      for (Request *r = m->requests; r; r = r->next) {
        if (r->id == e->id) { found = true; e->interrupted |= atomic_load(&r->interrupted); break; }
      }
      pthread_mutex_unlock(&m->requests_lock);
      if (!found) { free(e); return; }
    }
    napi_value object, value, ignored, receiver;
    napi_create_object(env, &object);
    napi_create_string_utf8(env, op_names[e->op], NAPI_AUTO_LENGTH, &value);
    napi_set_named_property(env, object, "op", value);
    set_u64(env, object, "id", e->id); set_u64(env, object, "ino", e->ino);
    if (e->has_fh) set_u64(env, object, "fh", e->fh);
    set_u64(env, object, "offset", e->offset); set_u64(env, object, "count", e->count);
    set_number(env, object, "size", e->size); set_number(env, object, "flags", e->flags);
    set_number(env, object, "mask", e->mask); set_number(env, object, "code", e->code);
    napi_get_boolean(env, e->interrupted, &value); napi_set_named_property(env, object, "interrupted", value);
    if (e->op == LOOKUP) {
      napi_create_buffer_copy(env, e->name_length, e->name, NULL, &value);
      napi_set_named_property(env, object, "name", value);
    }
    napi_get_undefined(env, &receiver);
    napi_call_function(env, receiver, callback, 1, &object, &ignored);
  }
  free(e);
}
static napi_value stop(napi_env env, napi_callback_info info) {
  napi_value self, undefined; Mount *m; size_t argc = 0;
  napi_get_cb_info(env, info, &argc, NULL, &self, NULL);
  if (napi_unwrap(env, self, (void **)&m) != napi_ok) { napi_throw_type_error(env, NULL, "Invalid FUSE session"); return NULL; }
  stop_mount(m);
  napi_get_undefined(env, &undefined); return undefined;
}
static napi_value reply(napi_env env, napi_callback_info info) {
  napi_value args[2], self, output; Mount *m; size_t argc = 2; uint64_t id;
  napi_get_cb_info(env, info, &argc, args, &self, NULL);
  if (argc != 2 || napi_unwrap(env, self, (void **)&m) != napi_ok || !uint64_value(env, args[0], &id)) {
    napi_throw_type_error(env, NULL, "Invalid FUSE reply"); return NULL;
  }
  Request *r = take_request(m, id);
  int result = -EALREADY;
  uint32_t emitted = 0;
  if (r) {
    uint32_t error;
    if (uint32_value(env, named(env, args[1], "errno"), &error) && error > 0 && error < 4096) {
      result = p_fuse_reply_err(r->req, (int)error);
    } else {
      struct stat s; uint64_t fh; char *bytes; size_t length;
      switch (r->op) {
        case LOOKUP: {
          struct fuse_entry_param entry = {0};
          if (!get_stat(env, named(env, args[1], "attr"), &s) || s.st_ino == 0) goto invalid;
          entry.ino = s.st_ino; entry.generation = 1; entry.attr = s;
          result = p_fuse_reply_entry(r->req, &entry); break;
        }
        case GETATTR:
          if (!get_stat(env, named(env, args[1], "attr"), &s)) goto invalid;
          result = p_fuse_reply_attr(r->req, &s, 0); break;
        case OPEN: case OPENDIR: {
          if (!uint64_value(env, named(env, args[1], "fh"), &fh)) goto invalid;
          struct fuse_file_info fi = {0}; fi.fh = fh;
          if (r->op == OPEN) {
            bool nonseekable;
            if (napi_get_value_bool(env, named(env, args[1], "nonseekable"), &nonseekable) != napi_ok) goto invalid;
            fi.direct_io = 1;
            fi.nonseekable = nonseekable;
          }
          result = p_fuse_reply_open(r->req, &fi); break;
        }
        case READ:
          if (!bytes_value(env, named(env, args[1], "bytes"), &bytes, &length) || length > r->size) goto invalid;
          result = p_fuse_reply_buf(r->req, bytes, length); break;
        case READLINK: {
          if (!bytes_value(env, named(env, args[1], "bytes"), &bytes, &length) || memchr(bytes, 0, length)) goto invalid;
          char *name = malloc(length + 1);
          if (!name) { result = p_fuse_reply_err(r->req, ENOMEM); break; }
          memcpy(name, bytes, length); name[length] = 0;
          result = p_fuse_reply_readlink(r->req, name); free(name); break;
        }
        case READDIR: {
          napi_value entries = named(env, args[1], "entries"); uint32_t count;
          if (!entries || napi_get_array_length(env, entries, &count) != napi_ok || count > 4096) goto invalid;
          char *buffer = malloc(r->size ? r->size : 1);
          if (!buffer) { result = p_fuse_reply_err(r->req, ENOMEM); break; }
          size_t used = 0; bool valid = true;
          for (uint32_t i = 0; i < count; i++) {
            napi_value entry; uint64_t offset; uint32_t mode;
            napi_get_element(env, entries, i, &entry);
            if (!bytes_value(env, named(env, entry, "name"), &bytes, &length) || length == 0 || length > 255 ||
                memchr(bytes, 0, length) || memchr(bytes, '/', length) ||
                !uint64_value(env, named(env, entry, "offset"), &offset) || !offset || offset > INT64_MAX ||
                !uint32_value(env, named(env, entry, "mode"), &mode)) { valid = false; break; }
            char name[256]; memcpy(name, bytes, length); name[length] = 0;
            struct stat attr = {0}; attr.st_ino = UINT32_MAX; attr.st_mode = mode;
            off_t cookie; memcpy(&cookie, &offset, sizeof(cookie));
            size_t needed = p_fuse_add_direntry(r->req, buffer + used, r->size - used, name, &attr, cookie);
            if (needed > r->size - used) break;
            used += needed;
            emitted++;
          }
          result = valid ? p_fuse_reply_buf(r->req, buffer, used) : p_fuse_reply_err(r->req, EIO);
          free(buffer); break;
        }
        case ACCESS: case RELEASE: case RELEASEDIR:
          result = p_fuse_reply_err(r->req, 0); break;
        default: goto invalid;
      }
    }
    goto done;
invalid:
    (void)p_fuse_reply_err(r->req, EIO);
    result = -EIO;
done:
    free(r);
  }
  napi_value status, entries;
  napi_create_object(env, &output);
  napi_create_int32(env, result, &status); napi_set_named_property(env, output, "errno", status);
  napi_create_uint32(env, emitted, &entries); napi_set_named_property(env, output, "entries", entries);
  return output;
}
typedef struct KernelDescriptor {
  int fd;
  struct KernelDescriptor *next;
} KernelDescriptor;
typedef struct { KernelDescriptor *descriptors; } KernelState;

// Startup descriptors must survive JS cancellation without escaping their
// environment. Only mount_fs transfers one to the session's cleanup hook.
static bool retain_kernel_descriptor(KernelState *state, int fd) {
  KernelDescriptor *entry = malloc(sizeof(*entry));
  if (!entry) return false;
  *entry = (KernelDescriptor){ .fd = fd, .next = state->descriptors };
  state->descriptors = entry;
  return true;
}
static void detach_kernel_descriptor(KernelState *state, int fd) {
  for (KernelDescriptor **previous = &state->descriptors; *previous; previous = &(*previous)->next) {
    KernelDescriptor *entry = *previous;
    if (entry->fd == fd) { *previous = entry->next; free(entry); return; }
  }
}
static void cleanup_kernel_state(void *data) {
  KernelState *state = data;
  while (state->descriptors) {
    KernelDescriptor *entry = state->descriptors;
    state->descriptors = entry->next;
    close(entry->fd);
    free(entry);
  }
  free(state);
}

static napi_value mount_fs(napi_env env, napi_callback_info info) {
  napi_value args[2], result, resource; size_t argc = 2; int32_t descriptor; napi_valuetype type;
  KernelState *state;
  napi_get_cb_info(env, info, &argc, args, NULL, (void **)&state);
  if (argc != 2 || napi_get_value_int32(env, args[0], &descriptor) != napi_ok || descriptor < 0 ||
      napi_typeof(env, args[1], &type) != napi_ok || type != napi_function) {
    napi_throw_type_error(env, NULL, "Expected owned mount descriptor and callback"); return NULL;
  }
  detach_kernel_descriptor(state, descriptor);
  const char *library_error = load_library();
  if (library_error) { close(descriptor); napi_throw_error(env, "ENOTSUP", library_error); return NULL; }
  Mount *m = calloc(1, sizeof(*m));
  if (!m) { close(descriptor); napi_throw_error(env, "ENOMEM", "FUSE mount allocation failed"); return NULL; }
  m->wake[0] = -1; m->wake[1] = -1;
  m->serving_tid = (pid_t)syscall(SYS_gettid);
  pthread_mutex_init(&m->requests_lock, NULL); atomic_init(&m->owners, 1); atomic_init(&m->closing, false);
  const struct fuse_lowlevel_ops ops = { .init = on_init, .lookup = on_lookup,
    .forget = on_forget, .forget_multi = on_forget_multi, .getattr = on_getattr,
    .access = on_access, .open = on_open, .read = on_read, .release = on_release,
    .readlink = on_readlink, .opendir = on_opendir, .readdir = on_readdir, .releasedir = on_releasedir };
  char *argv[] = { "safe-fs", "-o", "ro,nosuid,nodev" };
  struct fuse_args fuse_args = FUSE_ARGS_INIT(3, argv);
#if FUSE_MINOR_VERSION >= 17
  struct libfuse_version version = {
    .major = FUSE_MAJOR_VERSION, .minor = FUSE_MINOR_VERSION, .hotfix = FUSE_HOTFIX_VERSION
  };
  m->session = p_fuse_session_new_versioned(&fuse_args, &ops, sizeof(ops), &version, m);
#else
  m->session = p_fuse_session_new(&fuse_args, &ops, sizeof(ops), m);
#endif
  p_fuse_opt_free_args(&fuse_args);
  // The documented /dev/fd/N route owns the descriptor without retaining a
  // namespace pathname. Only the external owner unmounts its checked path.
  char attached[64];
  snprintf(attached, sizeof(attached), "/dev/fd/%d", descriptor);
  if (!m->session || pipe2(m->wake, O_NONBLOCK | O_CLOEXEC) != 0 || p_fuse_session_mount(m->session, attached) != 0) {
    close(descriptor); stop_mount(m); release_mount(m);
    napi_throw_error(env, "EIO", "Unable to attach safe-fs mount"); return NULL;
  }
  napi_create_string_utf8(env, "safe-fs kernel requests", NAPI_AUTO_LENGTH, &resource);
  if (napi_create_threadsafe_function(env, args[1], NULL, resource, 0, 1, m, callback_finalize,
        m, deliver_event, &m->callback) != napi_ok) {
    stop_mount(m); release_mount(m); napi_throw_error(env, "EIO", "Unable to dispatch FUSE requests"); return NULL;
  }
  atomic_fetch_add(&m->owners, 1);
  bool wrapped = false;
  napi_status creation = napi_create_object(env, &result);
  if (creation == napi_ok) creation = napi_wrap(env, result, m, object_finalize, NULL, NULL);
  if (creation != napi_ok) goto construction_failed;
  wrapped = true;
  const napi_property_descriptor properties[] = {
    { .utf8name = "reply", .method = reply, .attributes = napi_default },
    { .utf8name = "stop", .method = stop, .attributes = napi_default }
  };
  creation = napi_define_properties(env, result, 2, properties);
  if (creation != napi_ok) goto construction_failed;
  creation = napi_add_env_cleanup_hook(env, environment_cleanup, m);
  if (creation != napi_ok) goto construction_failed;
  m->cleanup_hook = true;
  if (pthread_create(&m->thread, NULL, session_loop, m) != 0) {
    stop_mount(m); napi_release_threadsafe_function(m->callback, napi_tsfn_release);
    napi_throw_error(env, "EIO", "Unable to start FUSE thread"); return NULL;
  }
  m->thread_started = true;
  return result;
construction_failed:
  stop_mount(m);
  napi_release_threadsafe_function(m->callback, napi_tsfn_release);
  if (!wrapped) release_mount(m);
  if (creation != napi_pending_exception) napi_throw_error(env, "EIO", "Unable to create FUSE session object");
  return NULL;
}

static napi_value descriptor_error(napi_env env, const char *message) {
  napi_throw_error(env, "EIO", message); return NULL;
}
static napi_value socket_pair(napi_env env, napi_callback_info info) {
  KernelState *state;
  napi_get_cb_info(env, info, NULL, NULL, NULL, (void **)&state);
  int pair[2];
  if (socketpair(AF_UNIX, SOCK_STREAM | SOCK_CLOEXEC, 0, pair) != 0) return descriptor_error(env, "Socket pair failed");
  if (!retain_kernel_descriptor(state, pair[0]) || !retain_kernel_descriptor(state, pair[1])) {
    detach_kernel_descriptor(state, pair[0]);
    close(pair[0]); close(pair[1]);
    return descriptor_error(env, "Socket ownership allocation failed");
  }
  napi_value array, fd;
  if (napi_create_array_with_length(env, 2, &array) != napi_ok) goto failed;
  for (uint32_t i = 0; i < 2; i++) {
    if (napi_create_int32(env, pair[i], &fd) != napi_ok || napi_set_element(env, array, i, fd) != napi_ok) goto failed;
  }
  return array;
failed:
  for (uint32_t i = 0; i < 2; i++) { detach_kernel_descriptor(state, pair[i]); close(pair[i]); }
  return NULL;
}
static int receive_fd(int socket, bool nonblocking) {
  char byte;
  struct iovec io = { .iov_base = &byte, .iov_len = 1 };
  union { struct cmsghdr align; char bytes[CMSG_SPACE(sizeof(int))]; } control;
  struct msghdr message = { .msg_iov = &io, .msg_iovlen = 1, .msg_control = control.bytes, .msg_controllen = sizeof(control.bytes) };
  ssize_t count;
  do { count = recvmsg(socket, &message, MSG_CMSG_CLOEXEC | (nonblocking ? MSG_DONTWAIT : 0)); } while (count < 0 && errno == EINTR);
  struct cmsghdr *header = CMSG_FIRSTHDR(&message);
  if (count != 1 || !header || header->cmsg_level != SOL_SOCKET || header->cmsg_type != SCM_RIGHTS ||
      header->cmsg_len != CMSG_LEN(sizeof(int))) return -1;
  int descriptor; memcpy(&descriptor, CMSG_DATA(header), sizeof(descriptor));
  if (message.msg_flags & (MSG_TRUNC | MSG_CTRUNC)) { close(descriptor); return -1; }
  return descriptor;
}
static napi_value receive_descriptor(napi_env env, napi_callback_info info) {
  size_t argc = 1; napi_value arg, result; int32_t socket;
  KernelState *state;
  napi_get_cb_info(env, info, &argc, &arg, NULL, (void **)&state);
  if (argc != 1 || napi_get_value_int32(env, arg, &socket) != napi_ok || socket < 0) return descriptor_error(env, "Invalid socket");
  int fd = receive_fd(socket, true);
  if (fd < 0) return descriptor_error(env, "Mount owner did not provide a descriptor");
  if (!retain_kernel_descriptor(state, fd)) { close(fd); return descriptor_error(env, "Descriptor ownership allocation failed"); }
  if (napi_create_int32(env, fd, &result) != napi_ok) { detach_kernel_descriptor(state, fd); close(fd); return NULL; }
  return result;
}
static napi_value close_descriptor(napi_env env, napi_callback_info info) {
  size_t argc = 1; napi_value arg, result; int32_t fd;
  KernelState *state;
  napi_get_cb_info(env, info, &argc, &arg, NULL, (void **)&state);
  if (argc != 1 || napi_get_value_int32(env, arg, &fd) != napi_ok || fd < 0) return descriptor_error(env, "Invalid descriptor");
  detach_kernel_descriptor(state, fd);
  if (close(fd) != 0) return descriptor_error(env, "Descriptor close failed");
  napi_get_undefined(env, &result); return result;
}
static napi_value send_descriptor(napi_env env, napi_callback_info info) {
  size_t argc = 2; napi_value args[2], result; int32_t socket, fd;
  napi_get_cb_info(env, info, &argc, args, NULL, NULL);
  if (argc != 2 || napi_get_value_int32(env, args[0], &socket) != napi_ok || socket < 0 ||
      napi_get_value_int32(env, args[1], &fd) != napi_ok || fd < 0) return descriptor_error(env, "Invalid descriptor handoff");
  char byte = 0;
  struct iovec io = { .iov_base = &byte, .iov_len = 1 };
  union { struct cmsghdr align; char bytes[CMSG_SPACE(sizeof(int))]; } control = {0};
  struct msghdr message = { .msg_iov = &io, .msg_iovlen = 1, .msg_control = control.bytes, .msg_controllen = sizeof(control.bytes) };
  struct cmsghdr *header = CMSG_FIRSTHDR(&message);
  header->cmsg_level = SOL_SOCKET; header->cmsg_type = SCM_RIGHTS; header->cmsg_len = CMSG_LEN(sizeof(int));
  memcpy(CMSG_DATA(header), &fd, sizeof(fd));
  ssize_t sent;
  do { sent = sendmsg(socket, &message, MSG_NOSIGNAL); } while (sent < 0 && errno == EINTR);
  if (sent != 1) return descriptor_error(env, "Mount descriptor handoff failed");
  napi_get_undefined(env, &result); return result;
}
static napi_value mount_descriptor(napi_env env, napi_callback_info info) {
  size_t argc = 2; napi_value args[2], result; char *path, *nonce; size_t path_size, nonce_size;
  napi_get_cb_info(env, info, &argc, args, NULL, NULL);
  if (argc != 2 || !bytes_value(env, args[0], &path, &path_size) || !path_size || path_size >= PATH_MAX || memchr(path, 0, path_size) ||
      !bytes_value(env, args[1], &nonce, &nonce_size) || nonce_size != 32) return descriptor_error(env, "Invalid mount owner arguments");
  for (size_t i = 0; i < nonce_size; i++) if (!((nonce[i] >= '0' && nonce[i] <= '9') || (nonce[i] >= 'a' && nonce[i] <= 'f')))
    return descriptor_error(env, "Invalid mount identity");
  char mountpoint[PATH_MAX], options[128];
  memcpy(mountpoint, path, path_size); mountpoint[path_size] = 0;
  snprintf(options, sizeof(options), "ro,nosuid,nodev,fsname=safe-fs-%.*s", (int)nonce_size, nonce);
  int pair[2];
  if (socketpair(AF_UNIX, SOCK_STREAM | SOCK_CLOEXEC, 0, pair) != 0) return descriptor_error(env, "Mount socket failed");
  posix_spawn_file_actions_t actions;
  int code = posix_spawn_file_actions_init(&actions);
  if (code != 0) { close(pair[0]); close(pair[1]); return descriptor_error(env, "Mount spawn failed"); }
  code = posix_spawn_file_actions_addclose(&actions, 3);
  if (code == 0) code = posix_spawn_file_actions_adddup2(&actions, pair[1], 4);
  if (code == 0 && pair[0] != 4) code = posix_spawn_file_actions_addclose(&actions, pair[0]);
  char *argv[] = { "/usr/bin/fusermount3", "-o", options, "--", mountpoint, NULL };
  char *environment[] = { "_FUSE_COMMFD=4", "PATH=/usr/bin:/bin", NULL };
  pid_t pid = -1;
  if (code == 0) code = posix_spawn(&pid, argv[0], &actions, NULL, argv, environment);
  posix_spawn_file_actions_destroy(&actions);
  close(pair[1]);
  int descriptor = code == 0 ? receive_fd(pair[0], false) : -1;
  close(pair[0]);
  int status = 0;
  if (pid >= 0) while (waitpid(pid, &status, 0) < 0 && errno == EINTR) {}
  if (descriptor < 0 || !WIFEXITED(status) || WEXITSTATUS(status) != 0) {
    if (descriptor >= 0) close(descriptor);
    char message[160]; snprintf(message, sizeof(message), "Unable to create safe-fs mount (spawn %d, helper status %d)", code, status);
    return descriptor_error(env, message);
  }
  if (napi_create_int32(env, descriptor, &result) != napi_ok) { close(descriptor); return NULL; }
  return result;
}
static napi_value initialize_kernel_fuse(napi_env env, napi_value exports) {
  KernelState *state = calloc(1, sizeof(*state));
  if (!state) return descriptor_error(env, "Kernel ownership allocation failed");
  napi_status status = napi_add_env_cleanup_hook(env, cleanup_kernel_state, state);
  if (status != napi_ok) { free(state); checked(env, status); return NULL; }
  napi_value fn;
  napi_create_function(env, "mount", NAPI_AUTO_LENGTH, mount_fs, state, &fn);
  napi_set_named_property(env, exports, "mount", fn);
  const napi_property_descriptor properties[] = {
    { .utf8name = "socketPair", .method = socket_pair, .attributes = napi_default, .data = state },
    { .utf8name = "receiveDescriptor", .method = receive_descriptor, .attributes = napi_default, .data = state },
    { .utf8name = "sendDescriptor", .method = send_descriptor, .attributes = napi_default },
    { .utf8name = "closeDescriptor", .method = close_descriptor, .attributes = napi_default, .data = state },
    { .utf8name = "mountDescriptor", .method = mount_descriptor, .attributes = napi_default }
  };
  napi_define_properties(env, exports, 5, properties);
  return exports;
}


#else
static napi_value unsupported_kernel_fuse(napi_env env, napi_callback_info info) { (void)info; napi_throw_error(env, "ENOTSUP", "Kernel mounts require Linux and libfuse3"); return NULL; }
static napi_value initialize_kernel_fuse(napi_env env, napi_value exports) { napi_value fn; napi_create_function(env, "mount", NAPI_AUTO_LENGTH, unsupported_kernel_fuse, NULL, &fn); napi_set_named_property(env, exports, "mount", fn); return exports; }
#endif

static napi_value initialize(napi_env env, napi_value exports) {
  RealState* state = calloc(1, sizeof(*state));
  if (!state) { napi_throw_error(env, NULL, "Unable to allocate native filesystem state"); return NULL; }
  if (pthread_mutex_init(&state->queue_lock, NULL)) {
    free(state); napi_throw_error(env, NULL, "Unable to allocate native filesystem queue lock"); return NULL;
  }
  if (pthread_cond_init(&state->queue_ready, NULL)) {
    pthread_mutex_destroy(&state->queue_lock); free(state);
    napi_throw_error(env, NULL, "Unable to allocate native filesystem queue condition"); return NULL;
  }
  state->env = env;
  // Host I/O must not use libuv's pool: same-process FUSE clients may occupy
  // every libuv worker while waiting for these operations to reply.
  napi_value resource;
  napi_status status = napi_create_string_utf8(env, "safe-fs:real", NAPI_AUTO_LENGTH, &resource);
  if (status == napi_ok) status = napi_create_threadsafe_function(env, NULL, NULL, resource, 0, 1,
    state, finalize_real_workers, state, drain_real_completions, &state->completion);
  if (status == napi_ok) status = napi_unref_threadsafe_function(env, state->completion);
  if (status != napi_ok) { cleanup_real_state(state); checked(env, status); return NULL; }
  for (size_t index = 0; index < sizeof(state->workers) / sizeof(*state->workers); index++) {
    if (pthread_create(&state->workers[index], NULL, run_real_worker, state)) {
      cleanup_real_state(state); napi_throw_error(env, NULL, "Unable to start native filesystem workers"); return NULL;
    }
    state->worker_count++;
  }
  status = napi_add_env_cleanup_hook(env, cleanup_real_state, state);
  if (status != napi_ok) { cleanup_real_state(state); checked(env, status); return NULL; }
  status = napi_set_instance_data(env, state, NULL, NULL);
  if (status != napi_ok) {
    napi_remove_env_cleanup_hook(env, cleanup_real_state, state);
    cleanup_real_state(state); checked(env, status); return NULL;
  }
  const char* names[] = { "realRoot", "realLookup", "realGetattr", "realAccess", "realOpen", "realRead", "realReadlink", "realClose", "realOpendir", "realReaddir", "realReleasedir", "realWrite", "realAppend", "realSetattr", "realFsync", "realCreate", "realMkdir", "realUnlink", "realRename", "realLink", "realSymlink", "realRetain", "realCreateAnonymous", "realGetpath", "realFsyncdir", "seekEnd", "realSetIoFlags", "realAdvise" };
  for (size_t index = 0; index < sizeof(names) / sizeof(names[0]); index++) {
    napi_value method;
    CHECK(napi_create_function(env, names[index], NAPI_AUTO_LENGTH, real_operation, (void*)(uintptr_t)index, &method));
    CHECK(napi_set_named_property(env, exports, names[index], method));
  }
  return initialize_kernel_fuse(env, exports);
}

NAPI_MODULE(safe_fs_seek, initialize)
