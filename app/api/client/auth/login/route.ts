import { NextRequest } from "next/server";
import bcrypt from "bcryptjs";
import { audit, db } from "@/lib/db";
import { jsonError, jsonOk, signClientToken } from "@/lib/client-auth";
import { DEVELOPMENT_CC } from "@/lib/smtp";
import type { Session } from "@/lib/auth";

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
  const user = db.prepare(
    "SELECT id,username,display_name,password_hash,role,level,active FROM users WHERE username=?"
  ).get(username) as {
    id: number; username: string; display_name: string; password_hash: string; role: string; level: string; active: number;
  } | undefined;

  if (!user || !user.active || !bcrypt.compareSync(password, user.password_hash)) {
    return jsonError("账号或密码错误", 401);
  }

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
