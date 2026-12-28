import { NextRequest } from "next/server";
import { getClientSession, jsonError, jsonOk } from "@/lib/client-auth";
import { salesRecommendations } from "@/lib/sales-recommendations";
import { sources } from "@/lib/labels";

export async function GET(req: NextRequest) {
  const session = await getClientSession(req);
  if (!session) return jsonError("未登录或登录已过期",401);
  if (!["LEADER","INTAKE"].includes(session.role)) return jsonError("无权查看可分配业务员",403);
  const source=(req.nextUrl.searchParams.get("source")||"").trim();
  const email=(req.nextUrl.searchParams.get("email")||"").trim().toLowerCase();
  if(source&&!Object.hasOwn(sources,source))return jsonError("询盘来源不正确",400);
  if(email&&(email.length>254||!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)))return jsonError("客户邮箱不正确",400);
  return jsonOk(salesRecommendations(source,email));
}
