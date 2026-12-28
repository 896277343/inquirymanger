import { audit, db, row } from "./db";
import { products, productEnglishLabels, sources } from "./labels";
import { createInquiryNumber } from "./inquiry-number";

export function createClientInquiry(userId: number, body: Record<string, unknown>) {
  const text = (key: string, max: number) => {
    const value = body[key];
    if (value !== undefined && typeof value !== "string") throw new Error(`${key} 必须是文本`);
    const result = (value as string || "").trim();
    if (result.length > max) throw new Error(`${key} 内容过长`);
    return result;
  };
  const email=text("email",254).toLowerCase(), name=text("name",200), company=text("company",300);
  const country=text("country",100),phone=text("phone",100),source=text("source",50);
  const category=text("productCategory",200),requirement=text("requirement",50000);
  const product=products.includes(category)?category:Object.keys(productEnglishLabels).find(key=>productEnglishLabels[key]===category);
  const ownerId=body.ownerId;
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new Error("请填写有效客户邮箱");
  if (!Object.hasOwn(sources,source)||!product||!requirement) throw new Error("请填写有效来源、产品分类和客户需求");
  if (typeof ownerId!=="number"||!Number.isSafeInteger(ownerId)||ownerId<=0) throw new Error("请选择接收业务员");
  db.exec("BEGIN IMMEDIATE");
  try {
    const owner=row<{display_name:string;email:string}>(`SELECT u.display_name,COALESCE(m.email,'') email
      FROM users u LEFT JOIN client_mailboxes m ON m.user_id=u.id
      WHERE u.id=? AND u.role='SALES' AND u.active=1 AND u.assignable=1`,ownerId);
    if(!owner)throw new Error("接收业务员不存在、已停用或不可接收询盘");
    let customer=row<{id:number}>("SELECT id FROM customers WHERE primary_email=? COLLATE NOCASE",email);
    if(!customer){
      const result=db.prepare("INSERT INTO customers(primary_email,name,company,country,phone) VALUES(?,?,?,?,?)").run(email,name,company,country,phone);
      customer={id:Number(result.lastInsertRowid)};
      audit(userId,"CREATE","CUSTOMER",customer.id,`创建客户 ${email}`);
    }
    let inquiryNo=createInquiryNumber();
    while(row("SELECT 1 FROM inquiries WHERE inquiry_no=?",inquiryNo))inquiryNo=createInquiryNumber();
    const result=db.prepare(`INSERT INTO inquiries(inquiry_no,customer_id,source,product_category,requirement,created_by,owner_id,status,assigned_at)
      VALUES(?,?,?,?,?,?,?,'NEW',datetime('now','localtime'))`).run(inquiryNo,customer.id,source,product,requirement,userId,ownerId);
    const id=Number(result.lastInsertRowid);
    audit(userId,"CREATE","INQUIRY",id,`录入询盘 ${inquiryNo}`,{contactChannel:"EMAIL",contact:email,source:"mail_client"});
    audit(userId,"ASSIGN","INQUIRY",id,`分配给 ${owner.display_name}`,{ownerId,source:"mail_client"});
    db.exec("COMMIT");
    return {id,inquiryNo,ownerId,ownerName:owner.display_name,ownerEmail:owner.email,status:"NEW"};
  }catch(error){db.exec("ROLLBACK");throw error;}
}
