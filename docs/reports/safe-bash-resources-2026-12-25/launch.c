#define _GNU_SOURCE
#include <sys/resource.h>
#include <sys/wait.h>
#include <time.h>
#include <unistd.h>
#include <stdio.h>
#include <stdlib.h>
#include <errno.h>

static long long now_ns(void) {
  struct timespec t;
  if (clock_gettime(CLOCK_MONOTONIC, &t)) { perror("clock_gettime"); exit(125); }
  return (long long)t.tv_sec * 1000000000LL + t.tv_nsec;
}

/* A small, freshly exec'd parent keeps a Python supervisor's heap out of the
 * measured child's pre-exec RSS. Only the engine child's wait4 usage is saved. */
int main(int argc, char **argv) {
  if (argc < 4) { fputs("launch PID_FILE USAGE_FILE PROGRAM [ARGS...]\n", stderr); return 125; }
  long long start = now_ns();
  pid_t child = fork();
  if (child < 0) { perror("fork"); return 125; }
  if (!child) {
    execvp(argv[3], &argv[3]);
    perror("execvp"); _exit(127);
  }
  FILE *pid_file = fopen(argv[1], "w");
  if (!pid_file) { perror("pid file"); return 125; }
  fprintf(pid_file, "%d\n", child); fclose(pid_file);
  int status;
  struct rusage usage;
  while (wait4(child, &status, 0, &usage) < 0) {
    if (errno == EINTR) continue;
    perror("wait4"); return 125;
  }
  long long end = now_ns();
  int code = WIFEXITED(status) ? WEXITSTATUS(status) : -WTERMSIG(status);
  FILE *out = fopen(argv[2], "w");
  if (!out) { perror("usage file"); return 125; }
  fprintf(out, "{\"pid\":%d,\"exitCode\":%d,\"peakRssBytes\":%ld,"
    "\"userCpuSeconds\":%.6f,\"systemCpuSeconds\":%.6f,\"wallSeconds\":%.9f,"
    "\"majorFaults\":%ld,\"minorFaults\":%ld,\"voluntarySwitches\":%ld,\"involuntarySwitches\":%ld}\n",
    child, code, usage.ru_maxrss * 1024L,
    usage.ru_utime.tv_sec + usage.ru_utime.tv_usec / 1e6,
    usage.ru_stime.tv_sec + usage.ru_stime.tv_usec / 1e6,
    (end-start) / 1e9, usage.ru_majflt, usage.ru_minflt, usage.ru_nvcsw, usage.ru_nivcsw);
  fclose(out);
  return code < 0 ? 128-code : code;
}
