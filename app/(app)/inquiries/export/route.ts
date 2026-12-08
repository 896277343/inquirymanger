import { requireLeader } from "@/lib/auth";
import { audit, rows } from "@/lib/db";
import { productLabel, sources, statuses } from "@/lib/labels";
import { isWhatsAppOnly } from "@/lib/contact";

type ExportRow = {
  inquiry_no:string; primary_email:string; name:string|null; company:string|null; country:string|null; phone:string|null;
  source:string; product_category:string; requirement:string; status:string; owner_name:string|null; creator_name:string|null;
  assigned_at:string|null; accepted_at:string|null; next_follow_up_at:string|null; created_at:string;
};

function csvCell(value:unknown){
  let text=String(value??"").replace(/\r?\n/g," ");
  if(/^[=+\-@]/.test(text))text=`'${text}`;
  return `"${text.replace(/"/g,'""')}"`;
}

export async function POST(request:Request){
  const leader=await requireLeader();
  const form=await request.formData();
  const owner=String(form.get("owner")||""),status=String(form.get("status")||""),keyword=String(form.get("q")||"").trim().slice(0,100),createdBy=String(form.get("createdBy")||"");
  const conditions:string[]=[],values:Array<string|number>=[];
  if(owner==="public_pool")conditions.push("i.owner_id IS NULL AND i.status IN ('NO_REPLY','PUBLIC_POOL')");
  else if(owner==="unassigned")conditions.push("i.owner_id IS NULL AND i.status NOT IN ('NO_REPLY','PUBLIC_POOL')");
  else if(/^\d+$/.test(owner)){conditions.push("i.owner_id=?");values.push(Number(owner))}
  if(createdBy==="me"){conditions.push("i.created_by=?");values.push(leader.id)}
  else if(/^\d+$/.test(createdBy)){conditions.push("i.created_by=?");values.push(Number(createdBy))}
  if(status&&status in statuses){conditions.push("i.status=?");values.push(status)}
  if(keyword){conditions.push("(instr(lower(i.inquiry_no),lower(?))>0 OR instr(lower(c.primary_email),lower(?))>0 OR instr(lower(COALESCE(c.name,'')),lower(?))>0 OR instr(lower(COALESCE(c.company,'')),lower(?))>0 OR instr(lower(i.product_category),lower(?))>0 OR instr(lower(i.requirement),lower(?))>0)");values.push(...Array(6).fill(keyword))}
  const where=conditions.length?`WHERE ${conditions.join(" AND ")}`:"";
  const data=rows<ExportRow>(`SELECT i.inquiry_no,c.primary_email,c.name,c.company,c.country,c.phone,i.source,i.product_category,i.requirement,i.status,u.display_name owner_name,creator.display_name creator_name,i.assigned_at,i.accepted_at,i.next_follow_up_at,i.created_at FROM inquiries i JOIN customers c ON c.id=i.customer_id LEFT JOIN users u ON u.id=i.owner_id LEFT JOIN users creator ON creator.id=i.created_by ${where} ORDER BY i.created_at DESC`,...values);
  const header=["询盘编号","客户邮箱","联系人","公司名称","国家/地区","电话/WhatsApp","询盘来源","产品分类","客户需求","录入人","负责人","当前状态","分配时间","接受时间","下次跟进","录入时间"];
  const body=data.map(item=>[
    item.inquiry_no,isWhatsAppOnly(item.primary_email)?"":item.primary_email,item.name,item.company,item.country,item.phone,sources[item.source]||item.source,productLabel(item.product_category),item.requirement,item.creator_name,
    item.status==="NO_REPLY"||item.status==="PUBLIC_POOL"?"公海":item.owner_name||"待分配",statuses[item.status]||item.status,item.assigned_at,item.accepted_at,item.next_follow_up_at,item.created_at,
  ].map(csvCell).join(","));
  const csv=`\uFEFF${header.map(csvCell).join(",")}\r\n${body.join("\r\n")}`;
  const stamp=new Date().toISOString().slice(0,10).replace(/-/g,"");
  audit(leader.id,"EXPORT","INQUIRY",null,`主动发起 CSV 导出，共 ${data.length} 条`,{owner,status,keyword,createdBy,count:data.length});
  return new Response(csv,{headers:{"Content-Type":"text/csv; charset=utf-8","Content-Disposition":`attachment; filename="inquiries-${stamp}.csv"`,"Cache-Control":"no-store"}});
}
