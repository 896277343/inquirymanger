import { requireSession } from "@/lib/auth";

export default async function DownloadsPage() {
  await requireSession();
  return <>
    <div className="topline"><div><div className="title">询盘邮件软件下载</div><p className="subtle">Windows 电脑安装使用；首次设置请先阅读教程。</p></div></div>
    <section className="panel">
      <strong>询盘邮件软件</strong>
      <p>下载后保存到电脑，再按照教程配置腾讯企业邮箱并登录询盘系统。</p>
      <div className="actions">
        <a className="btn btn-primary" href="/update/%E8%AF%A2%E7%9B%98%E9%82%AE%E4%BB%B6%E8%BD%AF%E4%BB%B6.exe" download>下载 Windows 软件</a>
        <a className="btn" href="/update/%E8%AF%A2%E7%9B%98%E9%82%AE%E4%BB%B6%E8%BD%AF%E4%BB%B6%E4%BD%BF%E7%94%A8%E6%95%99%E7%A8%8B.html" target="_blank" rel="noopener noreferrer">打开使用教程</a>
        <a className="btn" href="/update/%E8%AF%A2%E7%9B%98%E9%82%AE%E4%BB%B6%E8%BD%AF%E4%BB%B6%E4%BD%BF%E7%94%A8%E6%95%99%E7%A8%8B.html" download>下载使用教程</a>
      </div>
      <p className="subtle">后续新版可在软件内查看升级提醒并下载更新。</p>
    </section>
  </>;
}
