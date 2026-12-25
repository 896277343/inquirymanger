import Link from "next/link";
import { requireLeader } from "@/lib/auth";
import { row, rows } from "@/lib/db";
import { contactLabel } from "@/lib/contact";
import { productLabel } from "@/lib/labels";

const PAGE_SIZE = 30;

type ReportedInquiry = {
  id: number; inquiry_no: string; primary_email: string; phone: string | null;
  company: string | null; product_category: string; updated_at: string;
  report_summary: string | null; reporter: string | null; reported_at: string | null;
};

export default async function Reports({ searchParams }: { searchParams: Promise<{ page?: string }> }) {
  await requireLeader();
  const requested = Number((await searchParams).page || 1);
  const page = Number.isSafeInteger(requested) && requested > 0 ? requested : 1;
  const total = row<{ count: number }>("SELECT COUNT(*) count FROM inquiries WHERE status='REPORTED' AND owner_id IS NULL")?.count || 0;
  const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const currentPage = Math.min(page, pages);
  const list = rows<ReportedInquiry>(`
    SELECT i.id,i.inquiry_no,c.primary_email,c.phone,c.company,i.product_category,i.updated_at,
      a.summary report_summary,u.display_name reporter,a.created_at reported_at
    FROM inquiries i JOIN customers c ON c.id=i.customer_id
    LEFT JOIN audit_logs a ON a.id=(
      SELECT id FROM audit_logs WHERE entity_type='INQUIRY' AND entity_id=i.id AND action='REPORT'
      ORDER BY id DESC LIMIT 1)
    LEFT JOIN users u ON u.id=a.user_id
    WHERE i.status='REPORTED' AND i.owner_id IS NULL
    ORDER BY i.updated_at DESC,i.id DESC LIMIT ? OFFSET ?`, PAGE_SIZE, (currentPage - 1) * PAGE_SIZE);

  return <>
    <div className="topline"><div><div className="title">业务上报询盘</div><p className="subtle">共 {total} 条待领导处理。点击询盘查看原因、修改资料，再重新分配或转入公海。</p></div></div>
    <section className="panel"><div style={{ overflowX: "auto" }}><table className="table"><thead><tr><th>编号</th><th>客户</th><th>产品</th><th>上报人</th><th>上报时间</th><th>上报原因</th></tr></thead><tbody>
      {list.map(item => <tr key={item.id}><td><Link href={`/inquiries/${item.id}`}><strong>{item.inquiry_no}</strong></Link></td><td>{item.company || contactLabel(item.primary_email,item.phone)}</td><td>{productLabel(item.product_category)}</td><td>{item.reporter || "—"}</td><td>{item.reported_at || item.updated_at}</td><td>{item.report_summary || "—"}</td></tr>)}
    </tbody></table></div>{list.length===0&&<p className="subtle">目前没有待处理的业务上报询盘。</p>}
      {pages>1&&<nav className="actions" aria-label="上报询盘分页" style={{justifyContent:"center",marginTop:18}}>{currentPage>1&&<Link className="btn" href={`/reports?page=${currentPage-1}`}>上一页</Link>}<span>第 {currentPage} / {pages} 页</span>{currentPage<pages&&<Link className="btn" href={`/reports?page=${currentPage+1}`}>下一页</Link>}</nav>}
    </section>
  </>;
}
