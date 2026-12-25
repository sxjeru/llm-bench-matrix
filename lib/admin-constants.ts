export const ADMIN_COOKIE_NAME = "bench_admin_auth";
export const ADMIN_PASSWORD_SETTING_KEY = "admin_password_hash";
export const DEFAULT_ADMIN_PASSWORD_FALLBACK = "change-me";
export const ADMIN_SESSION_MAX_AGE_SECONDS = 60 * 60 * 24 * 14;

export const SENSITIVE_SETTING_KEYS = new Set([
  ADMIN_PASSWORD_SETTING_KEY,
  "admin_login_guard",
  "admin_sessions"
]);

export const ADMIN_EDITABLE_SETTING_KEYS = new Set([
  "export_footnote_text",
  "model_dedupe_rule"
]);

const UNSAFE_OBJECT_KEYS = new Set(["__proto__", "constructor", "prototype"]);

export function isUnsafeSettingKey(key: string): boolean {
  return UNSAFE_OBJECT_KEYS.has(key);
}

export function isRestrictedSettingKey(key: string): boolean {
  return (
    isUnsafeSettingKey(key)
    || SENSITIVE_SETTING_KEYS.has(key)
    || key.startsWith("cache_version:")
  );
}
