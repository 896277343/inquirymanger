import { createHash } from "node:crypto";
import { createReadStream, existsSync, mkdirSync, copyFileSync, openSync, readSync, closeSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const version = process.argv[2];
const notes = process.argv[3] || "询盘邮件软件正式版";
if (!/^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/.test(version || "")) {
  throw new Error('用法：node scripts/prepare-mail-update.mjs 1.0.0 "更新说明"');
}

const source = path.join(root, "tools", "询盘邮件软件.exe");
const guide = path.join(root, "tools", "询盘邮件软件使用教程1.html");
if (!existsSync(source) || !existsSync(guide)) throw new Error("tools 目录缺少安装包或教程");
const file = openSync(source, "r");
const header = Buffer.alloc(2);
try { readSync(file, header, 0, 2, 0); } finally { closeSync(file); }
if (header.toString("ascii") !== "MZ") throw new Error("安装包不是 Windows PE 可执行文件");

const target = path.join(root, "public", "update");
mkdirSync(target, { recursive: true });
const executableName = "询盘邮件软件.exe";
const guideName = "询盘邮件软件使用教程.html";
copyFileSync(source, path.join(target, executableName));
copyFileSync(guide, path.join(target, guideName));

const hash = createHash("sha256");
for await (const chunk of createReadStream(path.join(target, executableName))) hash.update(chunk);
const sha256 = hash.digest("hex");
const url = `https://xunpan.68988008.xyz/update/${encodeURIComponent(executableName)}`;
const manifest = { version, url, downloadUrl: url, sha256, notes };
writeFileSync(path.join(target, "latest.json"), JSON.stringify(manifest, null, 2) + "\n", "utf8");
console.log(`已准备 ${version}：${sha256}`);
