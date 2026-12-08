import { NextRequest, NextResponse } from "next/server";
import { SignJWT, jwtVerify } from "jose";
import type { Session } from "@/lib/auth";
import { row } from "@/lib/db";

const key = new TextEncoder().encode(process.env.AUTH_SECRET || "sf6-inquiry-local-secret-change-me");

export async function signClientToken(session: Session): Promise<string> {
  return new SignJWT({ ...session, purpose: "desktop_client" })
    .setProtectedHeader({ alg: "HS256" })
    .setExpirationTime("30d")
    .sign(key);
}

export async function getClientSession(req: NextRequest): Promise<Session | null> {
  const authHeader = req.headers.get("authorization") || "";
  const match = authHeader.match(/^Bearer\s+(.+)$/i);
  if (!match) return null;
  try {
    const payload = (await jwtVerify(match[1].trim(), key)).payload as unknown as Session & { purpose?: string };
    if (payload.purpose !== "desktop_client" || !Number.isSafeInteger(payload.id)) return null;
    const user = row<{ id: number; username: string; display_name: string; role: string; level: string; active: number }>(
      "SELECT id,username,display_name,role,level,active FROM users WHERE id=?",
      payload.id
    );
    if (!user || !user.active) return null;
    return {
      id: user.id,
      username: user.username,
      name: user.display_name,
      role: user.role === "LEADER" && user.level === "INTAKE" ? "INTAKE" : (user.role as Session["role"])
    };
  } catch {
    return null;
  }
}

export function jsonOk(data: unknown, status = 200) {
  return NextResponse.json({ ok: true, data }, { status });
}

export function jsonError(message: string, status = 400) {
  return NextResponse.json({ ok: false, error: message }, { status });
}
