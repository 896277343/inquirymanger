import { createHash } from "node:crypto";
import { createReadStream, readFileSync, statSync, openSync, readSync, closeSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const folder = path.join(root, "public", "update");
const manifest = JSON.parse(readFileSync(path.join(folder, "latest.json"), "utf8"));
const name = "询盘邮件软件.exe";
const expectedUrl = `https://xunpan.68988008.xyz/update/${encodeURIComponent(name)}`;
if (!/^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/.test(manifest.version) ||
    manifest.url !== expectedUrl || manifest.downloadUrl !== expectedUrl ||
    !/^[a-f0-9]{64}$/.test(manifest.sha256) || !statSync(path.join(folder, "询盘邮件软件使用教程.html")).size) {
  throw new Error("询盘邮件软件升级清单缺少有效版本、下载地址、SHA256 或教程");
}
const executable = path.join(folder, name);
const file = openSync(executable, "r");
const header = Buffer.alloc(2);
try { readSync(file, header, 0, 2, 0); } finally { closeSync(file); }
if (header.toString("ascii") !== "MZ") throw new Error("询盘邮件软件不是 Windows 可执行文件");
const hash = createHash("sha256");
for await (const chunk of createReadStream(executable)) hash.update(chunk);
if (hash.digest("hex") !== manifest.sha256) throw new Error("安装包与 latest.json 的 SHA256 不一致，请重新生成升级清单");
console.log(`邮件软件 ${manifest.version} 升级清单与安装包一致`);
