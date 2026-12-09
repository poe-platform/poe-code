// Test-only fault injection: emulate absent procfs and pre-5.8 utimensat.
#define _GNU_SOURCE
#include <dlfcn.h>
#include <errno.h>
#include <fcntl.h>
#include <stdarg.h>
#include <string.h>
#include <sys/stat.h>
static int proc(const char *path) { return strncmp(path, "/proc/self/fd/", 14) == 0; }
int openat(int fd, const char *path, int flags, ...) {
    if (proc(path)) { errno = ENOENT; return -1; }
    mode_t mode = 0;
    if ((flags & O_CREAT) || (flags & O_TMPFILE) == O_TMPFILE) {
        va_list args; va_start(args, flags); mode = va_arg(args, unsigned int); va_end(args);
    }
    int (*next)(int, const char *, int, ...) = dlsym(RTLD_NEXT, "openat");
    return next(fd, path, flags, mode);
}
int open(const char *path, int flags, ...) {
    if (proc(path)) { errno = ENOENT; return -1; }
    mode_t mode = 0;
    if ((flags & O_CREAT) || (flags & O_TMPFILE) == O_TMPFILE) {
        va_list args; va_start(args, flags); mode = va_arg(args, unsigned int); va_end(args);
    }
    int (*next)(const char *, int, ...) = dlsym(RTLD_NEXT, "open");
    return next(path, flags, mode);
}
int chmod(const char *path, mode_t mode) {
    if (proc(path)) { errno = ENOENT; return -1; }
    int (*next)(const char *, mode_t) = dlsym(RTLD_NEXT, "chmod");
    return next(path, mode);
}
int utimensat(int fd, const char *path, const struct timespec times[2], int flags) {
    if (flags & AT_EMPTY_PATH) { errno = EINVAL; return -1; }
    if (proc(path)) { errno = ENOENT; return -1; }
    int (*next)(int, const char *, const struct timespec *, int) = dlsym(RTLD_NEXT, "utimensat");
    return next(fd, path, times, flags);
}
int open64(const char *, int, ...) __attribute__((alias("open")));
int openat64(int, const char *, int, ...) __attribute__((alias("openat")));
int __open64_2(const char *path, int flags) { return open(path, flags); }
