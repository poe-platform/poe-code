#define Py_BUILD_CORE
#include "Python.h"
#include "internal/pycore_runtime.h"
#include "internal/pycore_interp.h"
#include "internal/pycore_pystate.h"
#include <stdint.h>
#include <errno.h>
#include <time.h>

#define THREADS 17
#define STACK (512 * 1024)
typedef struct {
    int used, started, error;
    void *(*run)(void *);
    void *arg;
    uint32_t data[2];
    char *stacks;
    void *tls[128];
    unsigned *condition, generation, *mutex;
    int64_t deadline;
} Fiber;
static Fiber fibers[THREADS];
static int current;
static unsigned keys[128];
__attribute__((import_module("python_threads"), import_name("yield"))) void suspend_thread(void);

static int64_t now(void) {
    struct timespec value;
    clock_gettime(CLOCK_REALTIME, &value);
    return (int64_t)value.tv_sec * 1000000000 + value.tv_nsec;
}

__attribute__((export_name("fiber_data"))) uint32_t *fiber_data(void) { return fibers[current].data; }
__attribute__((export_name("fiber_stack"))) void *fiber_stack(void) { return fibers[current].stacks + STACK; }
__attribute__((export_name("fiber_select"))) int fiber_select(int index) {
    fibers[current].error = errno;
    current = index;
    errno = fibers[current].error;
    return fibers[index].started;
}
static int runnable(Fiber *f, int64_t time) {
    if (!f->used) return 0;
    if (f->deadline && f->deadline <= time) return 1;
    if (f->condition && *f->condition == f->generation) return 0;
    if (f->mutex && *f->mutex) return 0;
    if (f->deadline && !f->condition) return 0;
    return 1;
}
__attribute__((export_name("fiber_next"))) int fiber_next(void) {
    int64_t time = now();
    for (int n = 1; n <= THREADS; ++n) {
        int id = (current + n) % THREADS;
        if (runnable(&fibers[id], time)) return id;
    }
    return -1;
}
// Called at arbitrary Wasm checkpoints: this must stay a leaf with no C stack
// allocation, because the interrupted function may be using the ABI red zone.
__attribute__((export_name("fiber_tick"))) void fiber_tick(int64_t time) {
    if (!_PyRuntime.interpreters.main || !_PyThreadState_GET()) return;
    struct _ceval_state *ceval = &_PyRuntime.interpreters.main->ceval;
    if (!ceval->gil || _Py_atomic_load_relaxed(&ceval->gil->locked) != 1) return;
    for (int n = 0; n < THREADS; ++n) {
        if (n == current || !fibers[n].used) continue;
        if (!runnable(&fibers[n], time) && fibers[n].condition != (unsigned *)&ceval->gil->cond) continue;
        _Py_atomic_store_relaxed(&ceval->gil_drop_request, 1);
        _Py_atomic_store_relaxed(&ceval->eval_breaker, 1);
        break;
    }
}
__attribute__((export_name("fiber_run"))) void fiber_run(void) {
    Fiber *f = &fibers[current];
    f->started = 1;
    f->run(f->arg);
    f->used = 0;
}
static int allocate(Fiber *f) {
    f->stacks = malloc(STACK * 2);
    if (!f->stacks) return EAGAIN;
    f->data[0] = (uint32_t)(f->stacks + STACK);
    f->data[1] = (uint32_t)(f->stacks + STACK * 2);
    f->used = 1;
    return 0;
}

int __wrap_pthread_create(pthread_t *thread, const pthread_attr_t *attr, void *(*run)(void *), void *arg) {
    for (int id = 1; id < THREADS; ++id) {
        Fiber *f = &fibers[id];
        if (f->used) continue;
        if (!f->stacks && allocate(f)) return EAGAIN;
        f->data[0] = (uint32_t)(f->stacks + STACK);
        memset(f->tls, 0, sizeof(f->tls));
        f->used = 1; f->started = 0; f->error = 0; f->run = run; f->arg = arg;
        f->condition = f->mutex = NULL; f->deadline = 0;
        *thread = (pthread_t)(uintptr_t)(id + 1);
        return 0;
    }
    return EAGAIN;
}
pthread_t __wrap_pthread_self(void) { return (pthread_t)(uintptr_t)(current + 1); }
int __wrap_pthread_key_create(pthread_key_t *key, void (*destructor)(void *)) {
    for (int i = 0; i < 128; ++i) if (!keys[i]) { keys[i] = 1; *key = i; return 0; }
    return EAGAIN;
}
int __wrap_pthread_key_delete(pthread_key_t key) {
    if (key >= 128 || !keys[key]) return EINVAL;
    keys[key] = 0;
    for (int i = 0; i < THREADS; ++i) fibers[i].tls[key] = NULL;
    return 0;
}
void *__wrap_pthread_getspecific(pthread_key_t key) { return key < 128 && keys[key] ? fibers[current].tls[key] : NULL; }
int __wrap_pthread_setspecific(pthread_key_t key, const void *value) {
    if (key >= 128 || !keys[key]) return EINVAL;
    fibers[current].tls[key] = (void *)value;
    return 0;
}
int __wrap_pthread_mutex_init(pthread_mutex_t *m, const pthread_mutexattr_t *a) { *(unsigned *)m = 0; return 0; }
int __wrap_pthread_mutex_trylock(pthread_mutex_t *m) {
    if (*(unsigned *)m) return EBUSY;
    *(unsigned *)m = current + 1;
    return 0;
}
int __wrap_pthread_mutex_lock(pthread_mutex_t *m) {
    while (__wrap_pthread_mutex_trylock(m)) {
        fibers[current].mutex = (unsigned *)m;
        suspend_thread();
    }
    fibers[current].mutex = NULL;
    return 0;
}
int __wrap_pthread_mutex_unlock(pthread_mutex_t *m) { *(unsigned *)m = 0; return 0; }
int __wrap_pthread_cond_init(pthread_cond_t *c, const pthread_condattr_t *a) { *(unsigned *)c = 0; return 0; }
int __wrap_pthread_cond_signal(pthread_cond_t *c) { ++*(unsigned *)c; return 0; }
int __wrap_pthread_cond_timedwait(pthread_cond_t *c, pthread_mutex_t *m, const struct timespec *deadline) {
    Fiber *f = &fibers[current];
    f->condition = (unsigned *)c; f->generation = *(unsigned *)c;
    f->deadline = deadline ? (int64_t)deadline->tv_sec * 1000000000 + deadline->tv_nsec : 0;
    __wrap_pthread_mutex_unlock(m);
    suspend_thread();
    int expired = f->deadline && now() >= f->deadline;
    f->condition = NULL; f->deadline = 0;
    __wrap_pthread_mutex_lock(m);
    return expired ? ETIMEDOUT : 0;
}
int __wrap_pthread_cond_wait(pthread_cond_t *c, pthread_mutex_t *m) { return __wrap_pthread_cond_timedwait(c, m, NULL); }
int __wrap_clock_nanosleep(clockid_t clock, int flags, const struct timespec *duration, struct timespec *remaining) {
    struct timespec time;
    clock_gettime(clock, &time);
    int64_t ns = (int64_t)duration->tv_sec * 1000000000 + duration->tv_nsec;
    if (flags & TIMER_ABSTIME) ns -= (int64_t)time.tv_sec * 1000000000 + time.tv_nsec;
    fibers[current].deadline = now() + (ns > 0 ? ns : 0);
    suspend_thread();
    fibers[current].deadline = 0;
    return 0;
}
int main(int argc, char **argv) {
    if (allocate(&fibers[0])) return 1;
    fibers[0].started = 1;
    return Py_BytesMain(argc, argv);
}
