import Link from "next/link";
import { requireSession } from "@/lib/auth";
import { AutoSync } from "@/components/auto-sync";
import { logout } from "./actions";
export const dynamic = "force-dynamic";
export default async function AppLayout({children}:{children:React.ReactNode}){
  const s=await requireSession();
  return <div className="shell"><AutoSync/><aside className="sidebar"><div className="brand">智仪询盘管理系统</div><nav className="nav"><Link href="/dashboard">工作台</Link><Link href="/inquiries">询盘管理</Link>{s.role!=="SALES"&&<Link href="/inbound">网站留言待审核</Link>}{s.role==="LEADER"&&<Link href="/reports">业务上报询盘</Link>}{s.role!=="SALES"&&<Link href="/inquiries/new">录入询盘</Link>}{s.role==="LEADER"&&<><Link href="/team">业务员管理</Link><Link href="/logs">操作日志</Link><Link href="/settings/ai">AI接口配置</Link></>}{s.role==="SALES"&&<Link href="/settings/email">我的开发信设置</Link>}{s.role!=="INTAKE"&&<Link href="/settings/crm">{s.role==="LEADER"?"悟空CRM配置":"我的CRM账号"}</Link>}<Link href="/downloads">询盘邮件软件下载</Link><Link href="/settings/password">账号与密码</Link><a href="https://contracts.68988008.xyz/" target="_blank" rel="noopener noreferrer">合同管理系统</a></nav><div className="userbox"><strong>{s.name}</strong><p className="subtle">{s.role==="LEADER"?"领导账号":s.role==="INTAKE"?"询盘录入分配账号":"业务员账号"}</p><form action={logout}><button className="btn">退出登录</button></form></div></aside><main className="main">{children}</main></div>;
}
