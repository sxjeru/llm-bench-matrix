import { withApiLogging } from "@/lib/api-logging";
import { NextResponse } from "next/server";
import { z } from "zod";
import {
  getLoginClientKey,
  requireAdmin,
  rotateAdminPasswordAndCreateSession,
  verifyLoginPassword
} from "../../../../lib/admin-auth";
import { ADMIN_COOKIE_NAME, ADMIN_SESSION_MAX_AGE_SECONDS } from "../../../../lib/admin-constants";
import { createRateLimiter } from "@/lib/rate-limit";

const changePasswordLimiter = createRateLimiter(10, 60_000);

const schema = z.object({
  oldPassword: z.string().min(1).max(1024),
  newPassword: z.string().min(8).max(1024)
});

export function POST(request: Request) {
  return withApiLogging(request, "api.admin.change-password", () => handlePOST(request));
}

async function handlePOST(request: Request) {
  const denied = await requireAdmin(request);
  if (denied) return denied;

  const rateLimit = changePasswordLimiter.check(getLoginClientKey(request));
  if (!rateLimit.allowed) {
    return NextResponse.json(
      { error: "操作过于频繁，请稍后再试" },
      {
        status: 429,
        headers: {
          "Retry-After": String(Math.ceil(rateLimit.retryAfterMs / 1000))
        }
      }
    );
  }

  const body = await request.json().catch(() => null);
  const parsed = schema.safeParse(body);

  if (!parsed.success) {
    return NextResponse.json({ error: parsed.error.flatten() }, { status: 400 });
  }

  if (parsed.data.oldPassword === parsed.data.newPassword) {
    return NextResponse.json({ error: "新密码不能与旧密码相同" }, { status: 400 });
  }

  const verify = await verifyLoginPassword(parsed.data.oldPassword);
  if (!verify.ok) {
    return NextResponse.json({ error: "旧密码错误" }, { status: 401 });
  }

  const sessionToken = await rotateAdminPasswordAndCreateSession(parsed.data.newPassword, "admin");

  const response = NextResponse.json({ ok: true });
  response.cookies.set({
    name: ADMIN_COOKIE_NAME,
    value: sessionToken,
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: ADMIN_SESSION_MAX_AGE_SECONDS
  });

  return response;
}
