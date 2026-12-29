export const AUTH_BASE_PATH = "/api/auth";
export const AUTH_IP_HEADER = "x-neurochess-client-ip";
export const AUTH_IP_OPTIONS = { ipAddressHeaders: [AUTH_IP_HEADER] };
export const AUTH_COOKIE_PREFIX = "neurochess";
export const ACCOUNT_SESSION_COOKIES = [
  `__Secure-${AUTH_COOKIE_PREFIX}.session_token`,
  `${AUTH_COOKIE_PREFIX}.session_token`,
] as const;
