/**
 * darwin-keychain-writer — the macOS credentials write path with an
 * explicit trusted-app ACL, value held in memory end to end.
 *
 * Why this exists (see backends/keyring.ts): the native binding writes
 * keychain items without any trusted-app list, so every install/upgrade
 * re-prompts the login password on the first credentials read; the
 * `security` CLI fix (-U -T) passes the secret through argv, briefly
 * visible to local `ps`. This addon does the same write with the same
 * ACL, but the value travels JS string -> napi -> CFData -> SecItemAdd,
 * never leaving process memory.
 *
 * The API is one exported function:
 *   write(service, account, value, trustedPath) -> status (OSStatus, 0 = ok)
 *
 * `trustedPath` is the app binary to anchor in the item's trust list
 * (the Host process's own executable). Write is create-or-replace: a
 * duplicate item is deleted first, because SecItemUpdate cannot change
 * kSecAttrAccess — the delete+add pair keeps every write re-trusting the
 * item (the same self-healing property the CLI's -U provides).
 *
 * Build (universal, both mac arches in one file):
 *   clang -shared -fPIC -undefined dynamic_lookup \
 *     -arch x86_64 -arch arm64 \
 *     -I"$(node -p process.config.variables.node_include_dir)" \
 *     -framework Security -framework CoreFoundation \
 *     -o ../darwin-keychain-writer.node darwin-keychain-writer.c
 */
#include <node_api.h>
#include <Security/Security.h>
#include <CoreFoundation/CoreFoundation.h>
#include <string.h>

/** macOS libc gates explicit_bzero behind _DARWIN_C_SOURCE in some SDKs. */
static void wipe(void* mem, size_t len) { if (memset_s(mem, 0, len, (typeof(len))0) != 0) { volatile unsigned char* p = mem; while (len--) *p++ = 0; } }

/** Read one UTF-8 napi string argument into a NUL-terminated heap copy. */
static char* readUtf8(napi_env env, napi_value value, size_t* length) {
  size_t len = 0;
  if (napi_get_value_string_utf8(env, value, NULL, 0, &len) != napi_ok) return NULL;
  char* out = malloc(len + 1);
  if (out == NULL) return NULL;
  size_t copied = 0;
  if (napi_get_value_string_utf8(env, value, out, len + 1, &copied) != napi_ok) { free(out); return NULL; }
  *length = copied;
  return out;
}

/** Build the class/service/account base query used by delete + add. */
static CFMutableDictionaryRef baseQuery(CFStringRef service, CFStringRef account) {
  CFMutableDictionaryRef query = CFDictionaryCreateMutable(NULL, 0, &kCFTypeDictionaryKeyCallBacks, &kCFTypeDictionaryValueCallBacks);
  CFDictionarySetValue(query, kSecClass, kSecClassGenericPassword);
  CFDictionarySetValue(query, kSecAttrService, service);
  CFDictionarySetValue(query, kSecAttrAccount, account);
  return query;
}

/**
 * write(service, account, value, trustedPath) -> OSStatus.
 * Throws only for argument-shape failures; keychain results come back
 * as the numeric status so the JS caller can map them to messages.
 */
static napi_value Write(napi_env env, napi_callback_info info) {
  size_t argc = 4;
  napi_value argv[4];
  napi_get_cb_info(env, info, &argc, argv, NULL, NULL);
  if (argc != 4) {
    napi_throw_error(env, NULL, "write expects (service, account, value, trustedPath)");
    return NULL;
  }
  char *service = NULL, *account = NULL, *value = NULL, *trusted = NULL;
  size_t serviceLen = 0, accountLen = 0, valueLen = 0, trustedLen = 0;
  service = readUtf8(env, argv[0], &serviceLen);
  account = readUtf8(env, argv[1], &accountLen);
  value = readUtf8(env, argv[2], &valueLen);
  trusted = readUtf8(env, argv[3], &trustedLen);
  if (service == NULL || account == NULL || value == NULL || valueLen == 0 || trusted == NULL) {
    free(service); free(account); free(value); free(trusted);
    napi_throw_error(env, NULL, "write: arguments must be non-empty strings");
    return NULL;
  }
  CFStringRef cfService = CFStringCreateWithBytes(NULL, (const UInt8*)service, serviceLen, kCFStringEncodingUTF8, false);
  CFStringRef cfAccount = CFStringCreateWithBytes(NULL, (const UInt8*)account, accountLen, kCFStringEncodingUTF8, false);
  CFDataRef cfValue = CFDataCreate(NULL, (const UInt8*)value, valueLen);
  wipe(value, valueLen); free(value); value = NULL; service = NULL; account = NULL;
  /* The one SecTrustedApplication anchor: the calling app's own binary. */
  SecTrustedApplicationRef app = NULL;
  OSStatus status = SecTrustedApplicationCreateFromPath(trusted, &app);
  free(trusted);
  CFMutableArrayRef trustedApps = NULL;
  SecAccessRef access = NULL;
  CFMutableDictionaryRef add = NULL;
  if (status == errSecSuccess) {
    trustedApps = CFArrayCreateMutable(NULL, 1, &kCFTypeArrayCallBacks);
    CFArrayAppendValue(trustedApps, app);
    status = SecAccessCreate(CFSTR("AI Shell credentials"), trustedApps, &access);
  }
  if (status == errSecSuccess) {
    CFMutableDictionaryRef del = baseQuery(cfService, cfAccount);
    SecItemDelete(del); /* absent is fine; update cannot change the ACL */
    CFRelease(del);
    add = baseQuery(cfService, cfAccount);
    CFDictionarySetValue(add, kSecValueData, cfValue);
    CFDictionarySetValue(add, kSecAttrAccess, access);
    status = SecItemAdd(add, NULL);
  }
  if (add != NULL) CFRelease(add);
  if (access != NULL) CFRelease(access);
  if (trustedApps != NULL) CFRelease(trustedApps);
  if (app != NULL) CFRelease(app);
  if (cfValue != NULL) CFRelease(cfValue);
  if (cfAccount != NULL) CFRelease(cfAccount);
  if (cfService != NULL) CFRelease(cfService);
  napi_value result;
  napi_create_int32(env, (int32_t)status, &result);
  return result;
}

NAPI_MODULE_INIT() {
  napi_value fn;
  if (napi_create_function(env, "write", NAPI_AUTO_LENGTH, Write, NULL, &fn) != napi_ok) return NULL;
  if (napi_set_named_property(env, exports, "write", fn) != napi_ok) return NULL;
  return exports;
}
