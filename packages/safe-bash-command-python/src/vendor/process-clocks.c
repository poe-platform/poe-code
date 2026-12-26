#define _WASI_EMULATED_PROCESS_CLOCKS
#include <sys/times.h>
#include <time.h>
#include <unistd.h>
#include <wasi/api.h>

// Use libc's emulated clock, including its startup origin. It measures elapsed
// monotonic time, not CPU consumption. SDK 20's times() incorrectly returns its
// nanoseconds unchanged, while callers interpret them using _SC_CLK_TCK (100).
clock_t __clock(void);

clock_t times(struct tms *buffer) {
    const long ticks_per_second = sysconf(_SC_CLK_TCK);
    const clock_t user = __clock() / (CLOCKS_PER_SEC / ticks_per_second);
    *buffer = (struct tms){
        .tms_utime = user,
        .tms_cutime = user
    };

    __wasi_timestamp_t monotonic = 0;
    (void)__wasi_clock_time_get(__WASI_CLOCKID_MONOTONIC, 0, &monotonic);
    return monotonic / (1000000000 / ticks_per_second);
}
