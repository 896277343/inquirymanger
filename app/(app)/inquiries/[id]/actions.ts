"use server";import { revalidatePath } from "next/cache";import { redirect } from "next/navigation";import { requireSession,requireLeader,requireIntake } from "@/lib/auth";import { audit,db,row } from "@/lib/db";import { decryptSecret } from "@/lib/secrets";import { isWhatsAppOnly } from "@/lib/contact";import { syncToWukong } from "@/lib/wukong";
async function canAccess(id:number){const s=await requireSession();const q=row<any>("SELECT owner_id FROM inquiries WHERE id=?",id);if(!q||s.role==="INTAKE"||(s.role==="SALES"&&q.owner_id!==s.id))throw new Error("无权访问");return s}
export async function setIntakePriority(formData:FormData){
  const s=await requireIntake(),id=Number(formData.get("id"));
  if(!Number.isSafeInteger(id)||id<=0)throw new Error("询盘编号不正确");
  const inquiry=row<{created_by:number;intake_priority:number;status:string}>("SELECT created_by,intake_priority,status FROM inquiries WHERE id=?",id);
  if(!inquiry||(s.role==="INTAKE"&&(inquiry.created_by!==s.id||inquiry.status==="REPORTED")))throw new Error("无权修改该询盘标记");
  const priority=formData.get("priority")==="1"?1:0;
  if(inquiry.intake_priority!==priority){
    db.prepare("UPDATE inquiries SET intake_priority=?,updated_at=datetime('now','localtime') WHERE id=?").run(priority,id);
    audit(s.id,"UPDATE","INQUIRY",id,priority?"标记内部重点跟进":"取消内部重点跟进",{before:{intake_priority:inquiry.intake_priority},after:{intake_priority:priority}});
  }
  revalidatePath(`/inquiries/${id}`);revalidatePath("/inquiries");revalidatePath("/dashboard");
}
export async function assignInquiry(formData:FormData){const s=await requireIntake(),id=Number(formData.get("id")),ownerValue=String(formData.get("owner")||"");const inquiry=row<{created_by:number;status:string}>("SELECT created_by,status FROM inquiries WHERE id=?",id);if(!inquiry||(s.role==="INTAKE"&&(inquiry.created_by!==s.id||inquiry.status==="REPORTED")))throw new Error("业务上报询盘仅领导可以重新分配");if(ownerValue==="PUBLIC_POOL"){db.prepare("UPDATE inquiries SET owner_id=NULL,status='PUBLIC_POOL',assigned_at=NULL,accepted_at=NULL,accept_method=NULL,next_follow_up_at=NULL,reminder_overdue_at=NULL,updated_at=datetime('now','localtime') WHERE id=?").run(id);audit(s.id,"ASSIGN","INQUIRY",id,"调整至公海",{owner_id:null,status:"PUBLIC_POOL"});revalidatePath(`/inquiries/${id}`);revalidatePath("/inquiries");revalidatePath("/dashboard");revalidatePath("/reports");return}const owner=Number(ownerValue),u=row<any>("SELECT display_name FROM users WHERE id=? AND role='SALES' AND active=1 AND assignable=1",owner);if(!u)throw new Error("业务员不存在");db.prepare("UPDATE inquiries SET owner_id=?,status='NEW',assigned_at=datetime('now','localtime'),accepted_at=NULL,accept_method=NULL,next_follow_up_at=NULL,reminder_overdue_at=NULL,updated_at=datetime('now','localtime') WHERE id=?").run(owner,id);audit(s.id,"ASSIGN","INQUIRY",id,`分配给 ${u.display_name}`,{ownerId:owner,before:{status:inquiry.status},after:{status:"NEW",owner_id:owner}});revalidatePath(`/inquiries/${id}`);revalidatePath("/inquiries");revalidatePath("/dashboard");revalidatePath("/reports")}
export async function reportInquiry(formData:FormData){
  const s=await requireSession();
  if(s.role!=="SALES")throw new Error("仅业务员可以上报询盘");
  const id=Number(formData.get("id")),reason=String(formData.get("reason")||"").trim();
  if(!Number.isSafeInteger(id)||id<=0||reason.length<5||reason.length>1000)throw new Error("请填写5至1000字的上报原因");
  db.exec("BEGIN IMMEDIATE");
  try{
    const inquiry=row<{owner_id:number|null;status:string;accepted_at:string|null}>("SELECT owner_id,status,accepted_at FROM inquiries WHERE id=?",id);
    if(!inquiry||inquiry.owner_id!==s.id||["REPORTED","PUBLIC_POOL","NO_REPLY","WON","LOST"].includes(inquiry.status))throw new Error("只能上报自己当前负责且未结束的询盘");
    const pending=row("SELECT 1 FROM email_send_events WHERE inquiry_id=? AND status IN ('SENDING','UNKNOWN','PARTIAL') UNION ALL SELECT 1 FROM email_repeat_events WHERE inquiry_id=? AND status IN ('SENDING','UNKNOWN','PARTIAL') LIMIT 1",id,id);
    if(pending)throw new Error("该询盘有待核查的发信记录，请先联系领导核查");
    const result=db.prepare("UPDATE inquiries SET owner_id=NULL,status='REPORTED',assigned_at=NULL,accepted_at=NULL,accept_method=NULL,next_follow_up_at=NULL,reminder_overdue_at=NULL,updated_at=datetime('now','localtime') WHERE id=? AND owner_id=?").run(id,s.id);
    if(result.changes!==1)throw new Error("询盘负责人已变化，请刷新后重试");
    audit(s.id,"REPORT","INQUIRY",id,`业务员上报领导：${reason}`,{reason,fromOwnerId:s.id,before:{status:inquiry.status,accepted_at:inquiry.accepted_at},after:{status:"REPORTED",owner_id:null}});
    db.exec("COMMIT");
  }catch(error){db.exec("ROLLBACK");throw error}
  revalidatePath("/inquiries");revalidatePath("/dashboard");revalidatePath("/reports");revalidatePath(`/inquiries/${id}`);
  redirect("/inquiries");
}
export async function transferInquiry(formData:FormData){const s=await requireSession();if(s.role!=="SALES")throw new Error("仅业务员可以内部转交询盘");const id=Number(formData.get("id")),targetId=Number(formData.get("target"));if(!Number.isInteger(id)||!Number.isInteger(targetId)||targetId===s.id)throw new Error("请选择其他业务员");const current=row<any>("SELECT owner_id,status,accepted_at FROM inquiries WHERE id=?",id);if(!current||current.owner_id!==s.id)throw new Error("只能转交自己负责的询盘");const target=row<any>("SELECT id,display_name FROM users WHERE id=? AND role='SALES' AND active=1 AND assignable=1",targetId);if(!target)throw new Error("接收业务员不存在或已停用");const result=db.prepare("UPDATE inquiries SET owner_id=?,status='NEW',assigned_at=datetime('now','localtime'),accepted_at=NULL,accept_method=NULL,next_follow_up_at=NULL,reminder_overdue_at=NULL,updated_at=datetime('now','localtime') WHERE id=? AND owner_id=?").run(targetId,id,s.id);if(result.changes!==1)throw new Error("询盘负责人已变化，请刷新后重试");audit(s.id,"TRANSFER","INQUIRY",id,`内部转交：${s.name} → ${target.display_name}`,{fromOwnerId:s.id,toOwnerId:targetId,before:{status:current.status,accepted_at:current.accepted_at},after:{status:"NEW",accepted_at:null}});revalidatePath("/inquiries");revalidatePath("/dashboard");revalidatePath(`/inquiries/${id}`);redirect("/inquiries")}
export async function updateInquiryDetails(formData:FormData){
  const s=await requireLeader(),id=Number(formData.get("id"));
  const email=String(formData.get("email")||"").trim().toLowerCase();
  const source=String(formData.get("source")||"");
  const product=String(formData.get("product")||"");
  const requirement=String(formData.get("requirement")||"").trim();
  if(!email.includes("@"))throw new Error("邮箱格式不正确");
  if(!requirement)throw new Error("客户需求不能为空");
  db.exec("BEGIN IMMEDIATE");
  try {
    const current=row<{customer_id:number;source:string;product_category:string;requirement:string;primary_email:string}>(
      "SELECT i.customer_id,i.source,i.product_category,i.requirement,c.primary_email FROM inquiries i JOIN customers c ON c.id=i.customer_id WHERE i.id=?",id);
    if(!current)throw new Error("询盘不存在");
    let customerId=current.customer_id;
    if(email!==current.primary_email.toLowerCase()){
      const duplicate=row<{id:number}>("SELECT id FROM customers WHERE primary_email=? COLLATE NOCASE AND id<>?",email,current.customer_id);
      if(duplicate)throw new Error("该邮箱已属于另一个客户，请先进行客户合并或使用关联邮箱");
      const linked=row<{count:number}>("SELECT COUNT(*) count FROM inquiries WHERE customer_id=?",current.customer_id);
      if((linked?.count||0)>1){
        const created=db.prepare(`INSERT INTO customers(primary_email,name,company,country,phone,alternate_emails,note,created_at,updated_at)
          SELECT ?,name,company,country,phone,alternate_emails,note,datetime('now','localtime'),datetime('now','localtime')
          FROM customers WHERE id=?`).run(email,current.customer_id);
        customerId=Number(created.lastInsertRowid);
        audit(s.id,"CREATE","CUSTOMER",customerId,`为询盘 #${id} 新建客户邮箱 ${email}`,{fromCustomerId:current.customer_id});
      }else{
        db.prepare("UPDATE customers SET primary_email=?,updated_at=datetime('now','localtime') WHERE id=?").run(email,customerId);
      }
    }
    db.prepare("UPDATE inquiries SET customer_id=?,source=?,product_category=?,requirement=?,updated_at=datetime('now','localtime') WHERE id=?")
      .run(customerId,source,product,requirement,id);
    audit(s.id,"UPDATE","INQUIRY",id,"修改询盘核心资料",{before:current,after:{customer_id:customerId,primary_email:email,source,product_category:product,requirement}});
    db.exec("COMMIT");
  }catch(error){db.exec("ROLLBACK");throw error}
  revalidatePath(`/inquiries/${id}`);
  revalidatePath("/inquiries");
  revalidatePath("/dashboard");
}
export async function updateCustomer(formData:FormData){const id=Number(formData.get("inquiryId")),s=await canAccess(id),linked=row<{customer_id:number}>("SELECT customer_id FROM inquiries WHERE id=?",id);if(!linked)throw new Error("询盘不存在");const customerId=linked.customer_id;const before=row<any>("SELECT * FROM customers WHERE id=?",customerId);const values=["name","company","country","phone","alternate_emails","note"].map(k=>String(formData.get(k)||"").trim()||null);db.prepare("UPDATE customers SET name=?,company=?,country=?,phone=?,alternate_emails=?,note=?,updated_at=datetime('now','localtime') WHERE id=?").run(...values,customerId);audit(s.id,"UPDATE","CUSTOMER",customerId,"修改客户资料",{before,after:Object.fromEntries(["name","company","country","phone","alternate_emails","note"].map((k,i)=>[k,values[i]]))});revalidatePath(`/inquiries/${id}`)}
export async function syncInquiryToCrm(formData:FormData){const id=Number(formData.get("id")),s=await canAccess(id);const q=row<any>("SELECT i.*,c.primary_email,c.name contact_name,c.company,c.country,c.phone,m.crm_username,m.crm_password,a.value base_url,cs.crm_customer_id,cs.crm_contact_created FROM inquiries i JOIN customers c ON c.id=i.customer_id LEFT JOIN crm_user_mappings m ON m.user_id=i.owner_id LEFT JOIN app_settings a ON a.key='crm_base_url' LEFT JOIN crm_syncs cs ON cs.inquiry_id=i.id WHERE i.id=?",id);if(!q)return;if(isWhatsAppOnly(q.primary_email))throw new Error("请先由领导补充真实客户邮箱，再同步悟空CRM");const isPublicPool=q.status==="NO_REPLY"||q.status==="PUBLIC_POOL";if(!q.owner_id){if(s.role!=="LEADER"||!isPublicPool)return;const leaderCrm=row<any>("SELECT crm_username,crm_password FROM crm_user_mappings WHERE user_id=?",s.id);q.crm_username=leaderCrm?.crm_username;q.crm_password=leaderCrm?.crm_password}if(q.crm_contact_created){return}let errorMessage="";let crmCustomerId=q.crm_customer_id||null;try{if(!q.base_url||!q.crm_username||!q.crm_password)throw new Error(isPublicPool?"领导尚未配置悟空CRM账号":"负责人尚未配置悟空CRM账号");const result=await syncToWukong({base:q.base_url,username:q.crm_username,password:decryptSecret(q.crm_password),customerId:crmCustomerId,name:q.company||q.contact_name||q.primary_email,contactName:q.contact_name||q.primary_email,email:q.primary_email,phone:q.phone||"",country:q.country||"",source:q.source,product:q.product_category,requirement:q.requirement,inquiryNo:q.inquiry_no,status:q.status,putInPool:isPublicPool});crmCustomerId=result.customerId;db.prepare("INSERT INTO crm_syncs(inquiry_id,crm_customer_id,crm_contact_created,synced_by,synced_at,last_error) VALUES(?,?,1,?,datetime('now','localtime'),NULL) ON CONFLICT(inquiry_id) DO UPDATE SET crm_customer_id=excluded.crm_customer_id,crm_contact_created=1,synced_by=excluded.synced_by,synced_at=excluded.synced_at,last_error=NULL").run(id,crmCustomerId,s.id);if(isPublicPool)db.prepare("UPDATE crm_syncs SET crm_pool_synced_at=datetime('now','localtime'),crm_pool_last_error=NULL WHERE inquiry_id=?").run(id);audit(s.id,"CRM_SYNC","INQUIRY",id,`同步到悟空CRM${isPublicPool?"公海":"客户"} #${crmCustomerId}`)}catch(error){crmCustomerId=(error as any)?.customerId||crmCustomerId;errorMessage=error instanceof Error?error.message:"同步失败";db.prepare("INSERT INTO crm_syncs(inquiry_id,crm_customer_id,crm_contact_created,synced_by,last_error) VALUES(?,?,0,?,?) ON CONFLICT(inquiry_id) DO UPDATE SET crm_customer_id=excluded.crm_customer_id,synced_by=excluded.synced_by,last_error=excluded.last_error").run(id,crmCustomerId,s.id,errorMessage);audit(s.id,"CRM_SYNC_FAILED","INQUIRY",id,`悟空CRM同步失败：${errorMessage}`)}revalidatePath(`/inquiries/${id}`)}
