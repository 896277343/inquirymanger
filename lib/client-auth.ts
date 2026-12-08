import { NextRequest, NextResponse } from "next/server";
import { SignJWT, jwtVerify } from "jose";
import type { Session } from "@/lib/auth";
import { row } from "@/lib/db";
import { createHash } from "node:crypto";

const key = new TextEncoder().encode(process.env.AUTH_SECRET || "sf6-inquiry-local-secret-change-me");

function credentialVersion(passwordHash: string) {
  return createHash("sha256").update(passwordHash).digest("hex").slice(0, 24);
}

export async function signClientToken(session: Session, passwordHash: string): Promise<string> {
  return new SignJWT({ ...session, purpose: "desktop_client", credentialVersion: credentialVersion(passwordHash) })
    .setProtectedHeader({ alg: "HS256" })
    .setExpirationTime("30d")
    .sign(key);
}

export async function getClientSession(req: NextRequest): Promise<Session | null> {
  const authHeader = req.headers.get("authorization") || "";
  const match = authHeader.match(/^Bearer\s+(.+)$/i);
  if (!match) return null;
  try {
    const payload = (await jwtVerify(match[1].trim(), key)).payload as unknown as Session & { purpose?: string; credentialVersion?: string };
    if (payload.purpose !== "desktop_client" || !Number.isSafeInteger(payload.id)) return null;
    const user = row<{ id: number; username: string; display_name: string; role: string; level: string; active: number; password_hash: string }>(
      "SELECT id,username,display_name,role,level,active,password_hash FROM users WHERE id=?",
      payload.id
    );
    if (!user || !user.active || payload.credentialVersion !== credentialVersion(user.password_hash)) return null;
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
