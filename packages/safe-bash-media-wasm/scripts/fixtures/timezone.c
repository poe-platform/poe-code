#include <stdio.h>
#include <stdlib.h>
#include <time.h>

int main(int argc, char **argv) {
  for (int i = 1; i < argc; i++) {
    time_t input = strtoll(argv[i], NULL, 10);
    struct tm local;
    if (!localtime_r(&input, &local)) return 1;
    struct tm roundtrip = local, unknown = local, positive = local;
    unknown.tm_isdst = -1;
    if (positive.tm_isdst > 0) positive.tm_isdst = 7;
    time_t output = mktime(&roundtrip);
    printf("[%lld,%d,%ld,%lld,%d,%ld,%lld,%lld]\n",
      (long long)input, local.tm_isdst, local.tm_gmtoff,
      (long long)output, roundtrip.tm_isdst, roundtrip.tm_gmtoff,
      (long long)mktime(&unknown), (long long)mktime(&positive));
  }
  return 0;
}
