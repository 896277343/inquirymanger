import { NextRequest } from "next/server";
import { getClientSession, jsonError, jsonOk } from "@/lib/client-auth";
import { syncInquiryCrm } from "@/lib/sync-inquiry-crm";

export async function POST(req: NextRequest, context: { params: Promise<{ id: string }> }) {
  const session=await getClientSession(req);
  if(!session)return jsonError("未登录或登录已过期",401);
  if(session.role==="INTAKE")return jsonError("录入分配人员无权同步 CRM",403);
  const id=Number((await context.params).id);
  if(!Number.isSafeInteger(id)||id<=0)return jsonError("询盘编号不正确",400);
  try{return jsonOk(await syncInquiryCrm(id,session));}
  catch(error){return jsonError(error instanceof Error?error.message:"CRM 同步失败",400);}
}
