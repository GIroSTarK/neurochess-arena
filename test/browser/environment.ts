import { randomUUID } from "node:crypto";

export const WEB_ORIGIN = "https://localhost:5174";
export const API_ORIGIN = "https://localhost:3101";

export const TEST_CLIENT_COOKIE = "neurochess_test_client";

export function browserClientCookie() {
  return {
    name: TEST_CLIENT_COOKIE,
    value: randomUUID(),
    url: API_ORIGIN,
    secure: true,
    httpOnly: true,
    sameSite: "Lax" as const,
  };
}
