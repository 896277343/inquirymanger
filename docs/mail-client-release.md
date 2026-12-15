# 询盘邮件软件发布

网页左侧菜单“询盘邮件软件下载”向登录用户提供 Windows 安装包和图文教程。客户端自动升级读取公开地址 `https://xunpan.68988008.xyz/update/latest.json`，再下载清单中的安装包。公开地址无需登录，供客户端启动时检查更新。

## 首次部署

安装包、教程和 `latest.json` 已放在 `public/update/`。在编译服务器拉取最新代码后，继续运行原来的 `scripts/build-and-deploy.sh`。脚本会校验安装包 SHA256，并把整个 `public/` 目录放进 standalone 发布包，部署后可访问 `/update/latest.json` 和安装包。

部署后检查：

```bash
curl -fsS https://xunpan.68988008.xyz/update/latest.json
curl -fsSI 'https://xunpan.68988008.xyz/update/%E8%AF%A2%E7%9B%98%E9%82%AE%E4%BB%B6%E8%BD%AF%E4%BB%B6.exe'
```

## 以后发布新版

1. 用新编译的 `询盘邮件软件.exe` 替换本地 `tools/询盘邮件软件.exe`；教程如有变化，一起替换 `tools/询盘邮件软件使用教程1.html`。`tools/` 是本地原文件目录，不需要提交到 Git。
2. 在项目目录运行 `node scripts/prepare-mail-update.mjs 1.0.1 "本次更新说明"`，版本号每次递增。脚本复制两份文件到 `public/update/`，自动计算 SHA256 并更新 `latest.json`。
3. 只提交 `public/update/` 中的三个文件以及需要改动的代码，推送 GitHub。编译服务器照常执行 `scripts/build-and-deploy.sh`；不需要手工在 Nginx 建目录。

软件更新包约 49 MB。当前方案每次把新版安装包提交到 Git，适合发布频率较低的内部软件；频繁发布时可改为独立的安装包存储，以免 Git 仓库持续变大。
