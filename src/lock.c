#include <errno.h>
#include <node_api.h>
#include <sys/file.h>

static napi_value try_lock(napi_env env, napi_callback_info info)
{
    size_t count = 1;
    napi_value arg, result;
    int32_t fd;
    int status;

    if (napi_get_cb_info(env, info, &count, &arg, NULL, NULL) != napi_ok ||
        count != 1 || napi_get_value_int32(env, arg, &fd) != napi_ok || fd < 0) {
        napi_throw_type_error(env, NULL, "Expected an open file descriptor");
        return NULL;
    }

    do {
        status = flock(fd, LOCK_EX | LOCK_NB);
    } while (status == -1 && errno == EINTR);

    if (napi_create_int32(env, status == 0 ? 0 : errno, &result) != napi_ok) {
        napi_throw_error(env, NULL, "Cannot return flock result");
        return NULL;
    }
    return result;
}

static napi_value init(napi_env env, napi_value exports)
{
    napi_value fn;

    if (napi_create_function(env, "tryLock", NAPI_AUTO_LENGTH, try_lock, NULL, &fn) != napi_ok) {
        napi_throw_error(env, NULL, "Cannot initialize flock");
        return NULL;
    }
    return fn;
}

NAPI_MODULE(mkpidfile_lock, init)
