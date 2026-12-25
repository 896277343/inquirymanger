import { NextRequest } from "next/server";
import { getClientSession, jsonError, jsonOk } from "@/lib/client-auth";
import { reportInquiryToLeader } from "@/lib/report-inquiry";

export async function POST(req: NextRequest, context: { params: Promise<{ id: string }> }) {
  const session = await getClientSession(req);
  if (!session) return jsonError("未登录或登录已过期", 401);
  if (session.role !== "SALES") return jsonError("仅业务员可以上报询盘", 403);

  const id = Number((await context.params).id);
  if (!Number.isSafeInteger(id) || id <= 0) return jsonError("询盘编号不正确", 400);

  let body: { reason?: unknown };
  try { body = await req.json(); }
  catch { return jsonError("请求格式不正确", 400); }
  if (!body || typeof body.reason !== "string") return jsonError("请填写上报原因", 400);

  try {
    return jsonOk(reportInquiryToLeader(id, session.id, body.reason));
  } catch (error) {
    return jsonError(error instanceof Error ? error.message : "上报询盘失败", 400);
  }
}
