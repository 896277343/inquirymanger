import { notFound } from "next/navigation";
import { requireSession } from "@/lib/auth";
import { row,rows } from "@/lib/db";
import { productLabel,products,sources,statuses } from "@/lib/labels";
import { assignInquiry,reportInquiry,setIntakePriority,syncInquiryToCrm,transferInquiry,updateCustomer,updateInquiryDetails } from "./actions";
import { contactLabel,isWhatsAppOnly } from "@/lib/contact";
import { acceptInquiry,markInquiryWon,moveNoReplyToPool,recordCommunication,reopenWonInquiry } from "./communication-actions";
import { mailContext } from "@/lib/mail-template";
import { EmailSendPanel } from "./email-send-panel";
import { resolveEmailSendAttempt } from "./email-actions";
import { emailStageName, firstCommunicationRecorded, firstEmailSent, nextEmailStage } from "@/lib/email-stage";
import { cleanMailHtml } from "@/lib/mail-html";
import { plainTextToHtml } from "@/lib/mail-template";
import { GoogleSearchField } from "./google-search-field";
import { CopyEmailButton } from "./copy-email-button";

type Inquiry={id:number;inquiry_no:string;customer_id:number;created_by:number;intake_priority:number;primary_email:string;name:string|null;company:string|null;country:string|null;phone:string|null;alternate_emails:string|null;note:string|null;source:string;product_category:string;requirement:string;status:string;owner_id:number|null;owner_name:string|null;assigned_at:string|null;accepted_at:string|null;accept_method:string|null;next_follow_up_at:string|null;reminder_overdue_at:string|null;deal_amount:number|null;currency:string;created_at:string};
type Follow={id:number;user_name:string;method:string;content:string;customer_reply:string|null;next_follow_up_at:string|null;created_at:string};
type AuditEntry={id:number;action:string;entity_type:string;summary:string;details:string|null;created_at:string;user_name:string|null};
const fieldNames:Record<string,string>={primary_email:"客户邮箱",source:"询盘来源",product_category:"产品分类",requirement:"客户需求",status:"当前进度",name:"联系人",company:"公司",country:"国家/地区",phone:"电话",alternate_emails:"关联邮箱",note:"客户备注",next_follow_up_at:"下次提醒"};
function changesFor(log:AuditEntry){
  if(!log.details)return [];
  try{
    const detail=JSON.parse(log.details);
    if(!detail?.before||!detail?.after)return [];
    return Object.entries(detail.after as Record<string,unknown>)
      .filter(([key,value])=>key in fieldNames&&detail.before[key]!==value)
      .map(([key,value])=>{
        const display=(raw:unknown)=>key==="status"?statuses[String(raw)]||String(raw??"—"):key==="source"?sources[String(raw)]||String(raw??"—"):key==="product_category"?productLabel(String(raw??"—")):String(raw??"—");
        return {label:fieldNames[key],before:display(detail.before[key]),after:display(value)};
      });
  }catch{return []}
}
function logSummary(log:AuditEntry){
  if(log.action==="UPDATE"&&log.entity_type==="INQUIRY"){
    const statusChange=changesFor(log).find(change=>change.label==="当前进度");
    if(statusChange)return `更新询盘进度：${statusChange.before} → ${statusChange.after}`;
  }
  return log.entity_type==="CUSTOMER"?`客户资料：${log.summary}`:log.summary;
}

export default async function Detail({params}:{params:Promise<{id:string}>}){
  const s=await requireSession(),id=Number((await params).id);
  const q=row<Inquiry>("SELECT i.*,c.primary_email,c.name,c.company,c.country,c.phone,c.alternate_emails,c.note,u.display_name owner_name FROM inquiries i JOIN customers c ON c.id=i.customer_id LEFT JOIN users u ON u.id=i.owner_id WHERE i.id=?",id);
  if(!q||(s.role==="SALES"&&q.owner_id!==s.id)||(s.role==="INTAKE"&&q.status==="REPORTED"))notFound();
  const staff=rows<any>(`SELECT u.id,u.display_name,u.level,u.last_login_at,
    (SELECT COUNT(DISTINCT al.entity_id) FROM audit_logs al WHERE al.entity_type='INQUIRY' AND ((al.action='ASSIGN' AND (json_extract(al.details,'$.ownerId')=u.id OR (al.details IS NULL AND al.summary='分配给 ' || u.display_name))) OR (al.action='TRANSFER' AND json_extract(al.details,'$.toOwnerId')=u.id))) assigned_total,
    (SELECT i.assigned_at FROM inquiries i WHERE i.owner_id=u.id AND i.assigned_at IS NOT NULL ORDER BY i.assigned_at DESC LIMIT 1) last_assigned_at,
    (SELECT i.product_category FROM inquiries i WHERE i.owner_id=u.id AND i.assigned_at IS NOT NULL ORDER BY i.assigned_at DESC LIMIT 1) last_product
    FROM users u WHERE u.role='SALES' AND u.active=1 AND u.assignable=1 ORDER BY u.id`);
  const follows=rows<Follow>("SELECT f.*,u.display_name user_name FROM follow_ups f JOIN users u ON u.id=f.user_id WHERE inquiry_id=? ORDER BY f.created_at DESC,f.id DESC",id);
  const logs=rows<AuditEntry>(`SELECT l.id,l.action,l.entity_type,l.summary,l.details,l.created_at,u.display_name user_name
    FROM audit_logs l LEFT JOIN users u ON u.id=l.user_id
    WHERE ((l.entity_type='INQUIRY' AND l.entity_id=?)
      OR (l.entity_type='CUSTOMER' AND l.entity_id=? AND l.action='UPDATE'))
      AND (? <> 'SALES' OR l.summary NOT IN ('标记内部重点跟进','取消内部重点跟进'))
    ORDER BY l.created_at DESC,l.id DESC`,id,q.customer_id,s.role);
  const followIds=new Set(follows.map(follow=>follow.id));
  const auditByFollowId=new Map<number,AuditEntry>();
  for(const log of logs){
    if(log.action!=="FOLLOW_UP"||!log.details)continue;
    try{
      const followId=JSON.parse(log.details)?.followUpId;
      if(typeof followId==="number"&&followIds.has(followId))auditByFollowId.set(followId,log);
    }catch{/* Older audit details may not be JSON. */}
  }
  const mergedAuditIds=new Set([...auditByFollowId.values()].map(log=>log.id));
  const timeline=[
    ...logs.filter(log=>!mergedAuditIds.has(log.id)).map(log=>({kind:"log" as const,id:log.id,created_at:log.created_at,log})),
    ...follows.map((follow,index)=>({kind:"follow" as const,id:follow.id,created_at:follow.created_at,follow,audit:auditByFollowId.get(follow.id),sequence:follows.length-index}))
  ].sort((a,b)=>b.created_at.localeCompare(a.created_at)||b.id-a.id);
  const crmSync=row<any>("SELECT * FROM crm_syncs WHERE inquiry_id=?",id);
  const emailStage=s.role==="SALES"?nextEmailStage(id,q.status,q.accepted_at):null;
  const emailAttemptRecord=emailStage?row<{status:string;from_email:string;to_email:string;subject:string;started_at:string;completed_at:string|null;error_message:string|null}>(emailStage===4?"SELECT status,from_email,to_email,subject,started_at,completed_at,error_message FROM email_repeat_events WHERE inquiry_id=? ORDER BY id DESC LIMIT 1":"SELECT status,from_email,to_email,subject,started_at,completed_at,error_message FROM email_send_events WHERE inquiry_id=? AND stage=?",...(emailStage===4?[id]:[id,emailStage])):undefined;
  const emailAttempt=emailAttemptRecord?{...emailAttemptRecord}:null;
  const pendingEmailAttempts=s.role==="LEADER"?rows<{stage:number;repeatId:number;status:string;from_email:string;to_email:string;started_at:string}>(`SELECT stage,0 repeatId,status,from_email,to_email,started_at FROM email_send_events WHERE inquiry_id=? AND status IN ('SENDING','UNKNOWN','PARTIAL')
    UNION ALL SELECT 4 stage,id repeatId,status,from_email,to_email,started_at FROM email_repeat_events WHERE inquiry_id=? AND status IN ('SENDING','UNKNOWN','PARTIAL') ORDER BY stage,started_at`,id,id):[];
  const smtpAccount=s.role==="SALES"?row<{email:string}>("SELECT email FROM smtp_accounts WHERE user_id=?",s.id):null;
  const emailTemplates=s.role==="SALES"&&emailStage?rows<{id:number;name:string;subject:string;body:string;body_html:string|null}>(emailStage===4?"SELECT id,name,subject,body,body_html FROM email_templates WHERE user_id=? ORDER BY stage,id":"SELECT id,name,subject,body,body_html FROM email_templates WHERE user_id=? AND stage=? ORDER BY id",...(emailStage===4?[s.id]:[s.id,emailStage])).map(template=>({id:template.id,name:template.name,subject:template.subject,body:template.body,bodyHtml:cleanMailHtml(template.body_html||plainTextToHtml(template.body))})):[];
  const firstEmailConfirmed=Boolean(q.accepted_at&&firstEmailSent(id));
  const firstManualConfirmed=Boolean(q.accepted_at&&firstCommunicationRecorded(id));
  const isPublicPool=q.status==="NO_REPLY"||q.status==="PUBLIC_POOL";
  return <>
    <div className="topline"><div><div className="title">{q.inquiry_no}</div><p className="subtle">{q.company||q.name||contactLabel(q.primary_email,q.phone)} · {productLabel(q.product_category)}</p></div><span className="badge badge-green">{statuses[q.status]}</span></div>
    <section className="panel"><div className="meta"><div><label>{isWhatsAppOnly(q.primary_email)?"WhatsApp 联系方式":"客户邮箱（唯一标识）"}</label><div className="meta-search-line"><span>{contactLabel(q.primary_email,q.phone)}</span>{!isWhatsAppOnly(q.primary_email)&&<><CopyEmailButton email={q.primary_email}/><a className="btn btn-small" href={`https://www.google.com/search?q=${encodeURIComponent(q.primary_email)}`} target="_blank" rel="noopener noreferrer">谷歌搜索</a></>}</div></div><div><label>询盘来源</label>{sources[q.source]}</div><div><label>当前负责人</label>{isPublicPool?"公海":q.owner_name||"尚未分配"}</div><div><label>收到时间</label>{q.created_at.slice(0,16)}</div><div><label>下次跟进</label>{q.next_follow_up_at||"未设置"}</div><div><label>成交金额</label>{q.deal_amount?`${q.currency} ${q.deal_amount}`:"—"}</div></div><div className="field"><strong>客户需求</strong><div style={{whiteSpace:"pre-wrap"}}>{q.requirement}</div></div></section>
    {s.role==="LEADER"&&q.status==="REPORTED"&&<section className="panel"><strong>业务上报待处理</strong><p className="subtle">这条询盘已从业务员当前负责数量中移出。请核对下方处理时间线中的上报原因，修改资料后重新分配或转入公海。</p></section>}
    {s.role==="LEADER"&&<section className="panel"><div className="toolbar"><strong>编辑询盘资料</strong><span className="subtle">仅领导可修改，保存后写入操作日志</span></div><form action={updateInquiryDetails}><input type="hidden" name="id" value={id}/><div className="grid2"><label className="field">客户主邮箱 *<input name="email" type="email" required defaultValue={isWhatsAppOnly(q.primary_email)?"":q.primary_email}/></label><label className="field">询盘来源<select name="source" defaultValue={q.source}>{Object.entries(sources).map(([v,l])=><option value={v} key={v}>{l}</option>)}</select></label><label className="field">产品分类<select name="product" defaultValue={q.product_category}>{products.map(p=><option key={p} value={p}>{productLabel(p)}</option>)}</select></label></div><label className="field">客户需求 *<textarea name="requirement" required defaultValue={q.requirement}/></label><button className="btn">保存询盘修改</button></form></section>}
    {(s.role==="LEADER"||(s.role==="INTAKE"&&q.created_by===s.id&&q.status!=="REPORTED"))&&<section className="panel"><div className="toolbar"><strong>询盘分配</strong><span className="subtle">分配前可参考登录、累计数量和最近一次接收记录</span></div><table className="table"><thead><tr><th>业务员</th><th>最后登录时间</th><th>累计分配询盘</th><th>上次收到询盘时间</th><th>上次询盘产品</th></tr></thead><tbody>{staff.map(u=><tr key={u.id}><td><strong>{u.display_name}</strong></td><td>{u.last_login_at?.slice(0,16)||"从未登录"}</td><td>{u.assigned_total||0} 条</td><td>{u.last_assigned_at?.slice(0,16)||"尚未分配"}</td><td>{u.last_product?productLabel(u.last_product):"—"}</td></tr>)}</tbody></table><form action={assignInquiry} className="actions" style={{marginTop:18}}><input type="hidden" name="id" value={id}/><select name="owner"><option value="PUBLIC_POOL">公海（仅领导可见）</option>{staff.map(u=><option value={u.id} key={u.id}>{u.display_name}（累计 {u.assigned_total||0} 条）{u.last_product?` · 上次 ${productLabel(u.last_product)}`:" · 尚未分配"}</option>)}</select><button className="btn btn-primary">{q.owner_id||isPublicPool?"重新分配":"确认分配"}</button></form></section>}
    {(s.role==="LEADER"||(s.role==="INTAKE"&&q.created_by===s.id))&&<section className="panel"><strong>内部分配提醒</strong><p className="subtle">此标记只供录入和分配人员参考，不显示给业务员。</p><form action={setIntakePriority} className="actions"><input type="hidden" name="id" value={id}/><input type="hidden" name="priority" value={q.intake_priority?"0":"1"}/><span>{q.intake_priority?"当前：重点跟进":"当前：普通询盘"}</span><button className="btn">{q.intake_priority?"取消重点标记":"标记重点跟进"}</button></form></section>}
    <div className={s.role==="SALES"?"grid2":undefined}>
    {s.role==="SALES"&&<section className="panel"><div className="toolbar"><div><strong>内部转交询盘</strong><p className="subtle">转交后你将无法再查看；原跟进记录保留，接收人需要重新接受询盘</p></div></div><form action={transferInquiry} className="actions"><input type="hidden" name="id" value={id}/><select name="target" required defaultValue=""><option value="" disabled>选择接收业务员</option>{staff.filter(u=>u.id!==s.id).map(u=><option value={u.id} key={u.id}>{u.display_name}</option>)}</select><button className="btn btn-primary" disabled={staff.filter(u=>u.id!==s.id).length===0}>确认转交</button></form></section>}
    <section className="panel"><strong>接受询盘 / 第一次沟通</strong>
      {q.accepted_at?<div style={{marginTop:18}}><span className="badge badge-green">{firstEmailConfirmed?"第一次邮件已通过系统发送":firstManualConfirmed?"第一次沟通已手动记录":"已接受，等待第一次沟通"}</span>
        <p>接受时间：{q.accepted_at.slice(0,16)}</p>
      </div>:s.role==="SALES"?<form action={acceptInquiry}>
        <input type="hidden" name="id" value={id}/>
        <p className="subtle">先接受询盘，再选择第一次开发信模板发送；邮件成功后自动记录沟通。接受后 48 小时内应完成首次发信。</p>
        <button className="btn btn-primary" disabled={!q.owner_id}>接受询盘</button>
      </form>:<p className="subtle" style={{marginTop:18}}>等待业务员接受询盘。分配后 48 小时仍未接受会自动退回待分配。</p>}
    </section>
    </div>
    {s.role==="SALES"&&q.owner_id===s.id&&!["WON","LOST","NO_REPLY","PUBLIC_POOL","REPORTED"].includes(q.status)&&<section className="panel"><strong>上报领导处理</strong><p className="subtle">适用于资料有误、需要领导判断或重新分配的询盘。上报后将从你当前负责的询盘中移出，领导处理前你不能再操作。</p><form action={reportInquiry}><input type="hidden" name="id" value={id}/><label className="field">上报原因<textarea name="reason" minLength={5} maxLength={1000} required placeholder="请说明需要领导处理的问题"/></label><button className="btn">提交上报</button></form></section>}
    {s.role==="INTAKE"&&<section className="panel"><strong>客户资料</strong><div className="meta"><div><label>联系人</label>{q.name||"—"}</div><div><label>公司</label>{q.company||"—"}</div><div><label>国家/地区</label>{q.country||"—"}</div><div><label>电话 / WhatsApp</label>{q.phone||"—"}</div><div><label>关联邮箱</label>{q.alternate_emails||"—"}</div></div>{q.note&&<p className="subtle">备注：{q.note}</p>}</section>}
    {s.role!=="INTAKE"&&<section className="panel"><strong>客户资料</strong><form action={updateCustomer}><input type="hidden" name="inquiryId" value={id}/><div className="grid2"><GoogleSearchField name="name" label="联系人" initialValue={q.name||""}/><GoogleSearchField name="company" label="公司" initialValue={q.company||""}/><label className="field">国家/地区<input name="country" defaultValue={q.country||""}/></label><label className="field">电话 / WhatsApp<input name="phone" defaultValue={q.phone||""}/></label><label className="field">关联邮箱<input name="alternate_emails" defaultValue={q.alternate_emails||""} placeholder="个人邮箱、公司其他邮箱；多个用逗号分隔"/></label></div><label className="field">客户备注<textarea name="note" defaultValue={q.note||""}/></label><button className="btn">保存客户资料</button></form></section>}
    {s.role!=="INTAKE"&&<section className="panel"><div className="toolbar"><div><strong>悟空CRM建档</strong><p className="subtle">{isPublicPool?"使用领导CRM账号建档，并自动放入悟空CRM公海":"使用当前负责人的悟空CRM账号创建客户和联系人"}</p></div>{crmSync?.crm_contact_created?<span className="badge badge-green">已同步 · 客户 #{crmSync.crm_customer_id}</span>:<form action={syncInquiryToCrm}><input type="hidden" name="id" value={id}/><button className="btn btn-primary" disabled={!q.owner_id&&!(s.role==="LEADER"&&isPublicPool)}>{isPublicPool?"导入悟空CRM公海":"一键建档到悟空CRM"}</button></form>}</div>{!q.owner_id&&!isPublicPool&&<p className="subtle">请先分配业务员。</p>}{isPublicPool&&<p className="subtle">该询盘当前属于公海，仅领导可执行公海导入或重新分配。</p>}{crmSync?.last_error&&<div className="error">上次同步失败：{crmSync.last_error}</div>}</section>}
    {s.role==="SALES"&&isWhatsAppOnly(q.primary_email)&&<section className="panel"><strong>WhatsApp 询盘</strong><p className="subtle">当前没有真实客户邮箱，请通过 WhatsApp 联系并在“沟通进度与结果”手动记录。需要一键发信或 CRM 建档时，请联系领导补充客户邮箱。</p></section>}
    {s.role==="SALES"&&emailStage&&!isWhatsAppOnly(q.primary_email)&&<EmailSendPanel id={id} stage={emailStage} fromEmail={smtpAccount?.email||null} toEmail={q.primary_email} templates={emailTemplates} attempt={emailAttempt} context={mailContext({customerName:q.name,company:q.company,product:q.product_category,requirement:q.requirement,senderName:s.name,email:q.primary_email,inquiryNo:q.inquiry_no})}/>}
    {pendingEmailAttempts.map(attempt=><section className="panel" key={`${attempt.stage}-${attempt.repeatId}`}><strong>{emailStageName[attempt.stage]}发送结果待核查</strong><p className="subtle">{attempt.from_email} → {attempt.to_email} · {attempt.started_at?.slice(0,16)}</p><p>请先核对业务员企业邮箱的“已发送”及客户收件情况，再记录核查结论。</p><form action={resolveEmailSendAttempt}><input type="hidden" name="id" value={id}/><input type="hidden" name="stage" value={attempt.stage}/><input type="hidden" name="repeatId" value={attempt.repeatId}/><label className="field">核查结果<select name="resolution"><option value="sent">客户邮件已发送</option><option value="not_sent">确认客户邮件未发送</option></select></label><label className="field">核查说明<textarea name="note" required minLength={5}/></label><button className="btn">保存核查结果</button></form></section>)}
    <div>
      <section className="panel"><strong>沟通进度与结果</strong>
        <p>当前阶段：<strong>{statuses[q.status]||q.status}</strong></p>
        {q.next_follow_up_at&&<p>提醒时间：{q.next_follow_up_at.slice(0,16)}{q.reminder_overdue_at&&` · 逾期时间：${q.reminder_overdue_at.slice(0,16)}`}</p>}
        {s.role==="SALES"&&q.accepted_at&&["ACCEPTED","CONTACTING","SECOND_CONTACT","THIRD_CONTACT","ONGOING"].includes(q.status)&&<form action={recordCommunication}>
          <input type="hidden" name="id" value={id}/>
          {q.status==="ACCEPTED"&&<p className="subtle">如果已在线下完成首次沟通，可在此补录；请在沟通说明中写明实际联系时间。补录时间和操作人会进入处理时间线。</p>}
          <label className="field">本次沟通方式<select name="method"><option>邮件</option><option>WhatsApp</option><option>邮件 + WhatsApp</option><option>电话</option><option>在线聊天</option><option>视频会议</option><option>其他</option></select></label>
          <label className="field">沟通说明{q.status==="ACCEPTED"?"（请写明实际联系时间）":"（可选）"}<textarea name="note" maxLength={2000} required={q.status==="ACCEPTED"} placeholder={q.status==="ACCEPTED"?"例如：11月23日已用企业邮箱发送首次开发信，客户尚未回复":"例如：已发送第二封邮件，等待客户回复"}/></label>
          <button className="btn btn-primary">{q.status==="ACCEPTED"?"确认首次沟通（线下补录）":q.status==="CONTACTING"?"确认第二次沟通":q.status==="SECOND_CONTACT"?"确认第三次沟通":"记录本次持续沟通"}</button>
        </form>}
        {s.role==="SALES"&&["THIRD_CONTACT","ONGOING"].includes(q.status)&&<form action={moveNoReplyToPool} style={{marginTop:18}}>
          <input type="hidden" name="id" value={id}/>
          <label><input type="checkbox" name="confirmed" value="yes" required/> 确认三次沟通后客户仍未回复</label>
          <div style={{marginTop:10}}><button className="btn btn-danger">三次沟通无回复，转入公海</button></div>
        </form>}
        {s.role!=="INTAKE"&&q.accepted_at&&q.owner_id&&q.status!=="WON"&&q.status!=="LOST"&&<form action={markInquiryWon} style={{marginTop:18}}>
          <input type="hidden" name="id" value={id}/>
          <label className="field">成交金额 USD（可选）<input name="amount" type="number" min={0} step="0.01"/></label>
          <button className="btn">标记已成交</button>
        </form>}
        {s.role==="LEADER"&&q.status==="WON"&&<form action={reopenWonInquiry}><input type="hidden" name="id" value={id}/><button className="btn">撤销已成交，恢复跟进</button></form>}
        <div className="reminder-rules"><strong>自动提醒规则</strong>
          <p>分配后 48 小时未接受，自动退回待分配；接受后发送第一封邮件，成功后自动记录沟通。</p>
          <p>第一次、第二次沟通后：第 3 天提醒下一次，第 5 天起算逾期。</p>
          <p>第三次沟通后：可手动确认无回复并转公海；不转公海则每次沟通后第 5 天提醒，逾期持续显示至再次沟通。</p>
          <p>已成交：停止提醒。</p>
        </div>
      </section>
    </div>
    <section className="panel"><strong>询盘处理时间线 · 累计跟进 {follows.length} 次</strong><p className="subtle">按时间展示这条询盘的分配、接受、转交、进度、客户资料、CRM 同步和历史跟进记录。</p>
      <div className="timeline" style={{marginTop:20}}>
        {timeline.map(event=>event.kind==="follow"?<div className="event" key={`follow-${event.id}`}>
          <strong>{event.follow.user_name} · 第 {event.sequence} 次跟进 · {event.follow.method}</strong>
          <p style={{whiteSpace:"pre-wrap"}}>{event.follow.content}</p>
          {event.audit&&changesFor(event.audit).map(change=><p className="subtle" key={change.label}>{change.label}：{change.before} → {change.after}</p>)}
          {event.audit?.user_name&&event.audit.user_name!==event.follow.user_name&&<p className="subtle">操作人：{event.audit.user_name}</p>}
          {event.follow.customer_reply&&<p className="subtle">客户回复：{event.follow.customer_reply}</p>}
          <small>{event.created_at}{event.follow.next_follow_up_at&&` · 下次跟进 ${event.follow.next_follow_up_at}`}</small>
        </div>:<div className="event" key={`log-${event.id}`}>
          <strong>{event.log.action.startsWith("AUTO_")||event.log.action==="CRM_POOL_SYNC"?"系统自动任务":event.log.user_name||"系统"} · {logSummary(event.log)}</strong>
          {changesFor(event.log).length>0&&<details style={{marginTop:6}}><summary>查看变更内容</summary>
            <ul>{changesFor(event.log).map(change=><li key={change.label}>{change.label}：{change.before} → {change.after}</li>)}</ul>
          </details>}
          <small>{event.created_at}</small>
        </div>)}
        {timeline.length===0&&<p className="subtle">暂无处理记录。</p>}
      </div>
    </section>
  </>
}
