#define _GNU_SOURCE
#include <dirent.h>
#include <errno.h>
#include <stdio.h>
#include <string.h>
#include <stdlib.h>
#include <unistd.h>
#include <sys/syscall.h>
#include <fcntl.h>
#include <stdint.h>
#include <signal.h>
static void interrupt_read(int signal) { (void)signal; }
static int dot_name(const char *name) { return strcmp(name, ".") == 0 || strcmp(name, "..") == 0; }
static struct dirent *next_name(DIR *dir) {
  struct dirent *entry;
  do { entry = readdir(dir); } while (entry && dot_name(entry->d_name));
  return entry;
}
struct linux_directory_entry { uint64_t ino; int64_t offset; unsigned short length; unsigned char type; char name[]; };
static int small_scan(const char *path, int size, int pause) {
  if (size < 24 || size > 32768) return 2;
  int fd = open(path, O_RDONLY | O_DIRECTORY); if (fd < 0) return 3;
  char buffer[32768]; size_t count = 0; int code = 0;
  for (;;) {
    ssize_t length = syscall(SYS_getdents64, fd, buffer, size);
    if (length < 0) { if (errno == EINTR) continue; code = errno; break; }
    if (length == 0) break;
    for (ssize_t at = 0; at < length;) {
      struct linux_directory_entry *entry = (void *)(buffer + at);
      if (entry->length < 24 || at + entry->length > length) { close(fd); return 4; }
      if (!dot_name(entry->name)) {
        if (strtoull(entry->name, NULL, 10) != count) { close(fd); return 4; }
        count++;
      }
      at += entry->length;
    }
    if (pause && count) { pause = 0; puts("ready"); fflush(stdout); char byte; if (read(0, &byte, 1) != 1) { close(fd); return 5; } }
  }
  close(fd);
  printf("{\"count\":%zu,\"errno\":%d}\n", count, code);
  return 0;
}
int main(int argc, char **argv) {
  if ((argc == 3 || argc == 4) && atoi(argv[2]) > 0) {
    if (argc == 4 && strcmp(argv[3], "interrupt") == 0) {
      struct sigaction action = {0}; action.sa_handler = interrupt_read;
      if (sigaction(SIGUSR1, &action, NULL) != 0) return 6;
    }
    return small_scan(argv[1], atoi(argv[2]), argc == 4 && strcmp(argv[3], "pause") == 0);
  }
  if (argc != 2 && argc != 3) return 2;
  DIR *dir = opendir(argv[1]); if (!dir) { perror("opendir"); return 2; }
  struct dirent *first = next_name(dir); if (!first) return 3;
  char a[256]; snprintf(a, sizeof(a), "%s", first->d_name);
  long position = telldir(dir);
  struct dirent *second = next_name(dir); if (!second) return 4;
  char b[256]; snprintf(b, sizeof(b), "%s", second->d_name);
  size_t count = 2;
  if (argc == 3) {
    while (next_name(dir)) count++;
  }
  errno = 0;
  seekdir(dir, position);
  int seek_errno = errno;
  struct dirent *again = next_name(dir);
  printf("{\"first\":\"%s\",\"second\":\"%s\",\"again\":\"%s\",\"position\":\"%ld\",\"seekErrno\":%d,\"count\":%zu}\n",
      a, b, again ? again->d_name : "", position, seek_errno, count);
  int result = again && strcmp(b, again->d_name) == 0 && seek_errno == 0 ? 0 : 1;
  closedir(dir);
  return result;
}
