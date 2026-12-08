import { NextRequest } from "next/server";
import bcrypt from "bcryptjs";
import { audit, db } from "@/lib/db";
import { jsonError, jsonOk, signClientToken } from "@/lib/client-auth";
import { DEVELOPMENT_CC } from "@/lib/smtp";
import type { Session } from "@/lib/auth";

const loginFailures = new Map<string, { count: number; resetAt: number }>();
const MAX_LOGIN_FAILURES = 10;
const LOCK_WINDOW_MS = 15 * 60_000;

function loginThrottleKey(req: NextRequest, username: string): string {
  const fwd = req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || "local";
  return `${username.toLowerCase()}|${fwd}`;
}

function isLoginLocked(key: string): boolean {
  const entry = loginFailures.get(key);
  if (!entry) return false;
  if (Date.now() > entry.resetAt) {
    loginFailures.delete(key);
    return false;
  }
  return entry.count >= MAX_LOGIN_FAILURES;
}

function recordLoginFailure(key: string) {
  const now = Date.now();
  const entry = loginFailures.get(key);
  if (!entry || now > entry.resetAt) {
    loginFailures.set(key, { count: 1, resetAt: now + LOCK_WINDOW_MS });
  } else {
    entry.count += 1;
  }
}

export async function POST(req: NextRequest) {
  let body: { username?: string; password?: string };
  try {
    body = await req.json();
  } catch {
    return jsonError("请求格式不正确", 400);
  }
  const username = String(body.username || "").trim();
  const password = String(body.password || "");
  if (!username || !password) {
    return jsonError("请输入账号和密码", 400);
  }

  const throttleKey = loginThrottleKey(req, username);
  if (isLoginLocked(throttleKey)) {
    return jsonError("登录失败次数过多，请 15 分钟后再试", 429);
  }

  const user = db.prepare(
    "SELECT id,username,display_name,password_hash,role,level,active FROM users WHERE username=?"
  ).get(username) as {
    id: number; username: string; display_name: string; password_hash: string; role: string; level: string; active: number;
  } | undefined;

  if (!user || !user.active || !bcrypt.compareSync(password, user.password_hash)) {
    recordLoginFailure(throttleKey);
    return jsonError("账号或密码错误", 401);
  }

  loginFailures.delete(throttleKey);
  db.prepare("UPDATE users SET last_login_at=datetime('now','localtime') WHERE id=?").run(user.id);
  audit(user.id, "LOGIN", "USER", user.id, "桌面邮件客户端登录系统");

  const session: Session = {
    id: user.id,
    username: user.username,
    name: user.display_name,
    role: user.role === "LEADER" && user.level === "INTAKE" ? "INTAKE" : (user.role as Session["role"])
  };
  const token = await signClientToken(session, user.password_hash);
  return jsonOk({ token, user: session, developmentCc: DEVELOPMENT_CC });
}
