import { NextRequest, NextResponse } from "next/server";
import { revalidatePath } from "next/cache";
import { getClientSession, jsonError } from "@/lib/client-auth";
import { assignExistingInquiry, AssignmentError } from "@/lib/assign-inquiry";

export async function POST(req: NextRequest, context: {params: Promise<{id:string}>}) {
  const session = await getClientSession(req);
  if (!session) return jsonError("未登录或登录已过期", 401);
  if (!["LEADER","INTAKE"].includes(session.role)) return jsonError("无权分配询盘", 403);
  const id = Number((await context.params).id);
  if (!Number.isSafeInteger(id) || id <= 0) return jsonError("询盘编号不正确",400);
  let body: {ownerId?:unknown;publicPool?:unknown};
  try { body = await req.json(); } catch { return jsonError("请求格式不正确",400); }
  if (!body || typeof body !== "object" || Array.isArray(body)) return jsonError("请求格式不正确",400);
  try {
    const result=assignExistingInquiry(session,id,body.ownerId,body.publicPool===true);
    for(const path of ["/inquiries","/dashboard","/reports",`/inquiries/${id}`]) revalidatePath(path);
    return NextResponse.json({ok:true,...result});
  } catch(error) {
    if(error instanceof AssignmentError) return jsonError(error.message,error.status);
    console.error("Client assignment failed",error);
    return jsonError("分配失败，请稍后重试",500);
  }
}
