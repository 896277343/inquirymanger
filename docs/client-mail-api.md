# 智仪邮件客户端联动接口（精简自动版）

适用于 PC（Aerion）与后续安卓客户端。所有接口通过 HTTPS 访问，使用 `/api/client/auth/login` 获取的 Bearer token；业务员只能操作当前归自己负责的询盘。更改登录密码或停用账号会使原 token 立即失效。

## 设计原则

- **解耦轻量**：询盘系统只提供询盘数据、客户邮箱映射与模板给邮件客户端做本地检索、打标签与提醒；邮件客户端在发信/收信时自动向询盘系统发送轻量回执。
- **不锁业务员邮箱后缀**：业务员可使用任意公司域名后缀或别名发信/收信，无需提前绑定邮箱，也无需领导后台解绑。

## 接口清单（共 13 个）

1. `POST /api/client/auth/login` — 登录获取 30 天 Bearer token（改密立即失效，含失败次数限流）
2. `GET /api/client/me` — 当前账号信息与统计（待接受 `pendingCount`、到期 `dueCount`、逾期 `overdueCount`、未回复客户数 `unansweredCustomerMailCount`）
3. `GET /api/client/email-map` — 返回当前业务员负责询盘的主邮箱与关联邮箱（供客户端本地秒级匹配与检索）
4. `GET /api/client/inquiries` — 询盘列表与搜索（支持询盘号/邮箱/电话/公司/需求搜索；`SALES` 仅可见本人）。支持 `page=1&limit=100` 分页，单页最多 200 条；响应 `data` 中包含 `total`、`page`、`pageSize`、`hasMore` 和 `items`。旧客户端不传分页参数时仍默认返回前 100 条；要获取全部询盘，客户端应在 `hasMore=true` 时继续请求下一页。
5. `GET /api/client/inquiries/[id]` — 询盘详情、跟进时间线、邮件回执列表（含 `bodyText`）及已渲染模板；另返回 `auditLogs`（最近 100 条处理日志）和 `relatedInquiries`（最多 20 条相同客户邮箱或相同企业域名的历史询盘摘要）。普通免费邮箱只按完整地址匹配；业务员看不到公海询盘和内部重点标记。
6. `POST /api/client/inquiries/[id]/accept` — 业务员接受新询盘
7. `POST /api/client/inquiries/[id]/follow-up` — 手动录入跟进记录（仅负责业务员，遵循网页端待核查发信锁）
8. `POST /api/client/inquiries/[id]/mail-event` — 自动发信/收信回执
9. `POST /api/client/inquiries/[id]/report` — 业务员上报领导处理
10. `POST /api/client/me/mailbox` — 当前登录账号上报联系邮箱，JSON 为 `{"mailboxEmail":"jane@sf6relations.com"}`；返回 `data.mailboxEmail`。只用于联系和分配转发，不限制发件别名。
11. `GET /api/client/sales-users` — 仅 LEADER / INTAKE 可查看可分配业务员。返回 `data.items`，每项含 `id,username,displayName,email,pendingCount,overdueCount`；尚未上报邮箱时 `email` 为空字符串。
12. `POST /api/client/inquiries` — 仅 LEADER / INTAKE 可录入并分配，见下方示例。
13. `POST /api/client/inquiries/[id]/crm-sync` — 领导或当前负责业务员同步悟空 CRM，无需请求体。复用网页字段映射和负责人 CRM 凭据；公海使用领导凭据。INTAKE 无权调用。返回 `data.id,crmCustomerId,alreadySynced`，失败返回 `ok:false,error` 并写同步失败日志。

## 客户端录入并分配

```json
{"email":"buyer@company.com","name":"John","company":"ABC Corp","country":"Germany","phone":"+49...","productCategory":"SF6分析仪","source":"ORGANIC","requirement":"主题：产品咨询\n\n正文...","ownerId":5}
```

成功返回 `{"ok":true,"data":{"id":512,"inquiryNo":"INQ-...","ownerId":5,"ownerName":"Jane","ownerEmail":"jane@sf6relations.com","status":"NEW"}}`。`ownerId` 必须来自当前可分配业务员列表；来源使用 `GOOGLE_ADS/ORGANIC/LIVE_CHAT`。产品分类接受系统中文存储值及对应英文显示名。相同邮箱复用客户，不覆盖已有客户资料；每次调用新建一条询盘，客户端提交期间应禁用按钮，超时后先核对结果再重试。接口不处理邮件附件，带编号及原附件的转发窗由客户端创建。

## 上报领导处理

业务员在邮件客户端对自己当前负责且未结束的询盘发起上报：

```http
POST /api/client/inquiries/245/report
Authorization: Bearer <token>
Content-Type: application/json

{"reason":"客户资料有误，需要领导核对并重新分配"}
```

`reason` 为必填的 5–1000 字说明。成功返回 `{"ok":true,"data":{"id":245,"status":"REPORTED"}}`。上报后询盘从业务员当前负责列表中移出，进入领导后台“业务上报询盘”队列；原跟进和邮件记录保留，操作写入处理日志。该询盘若有待核查的网页发信记录，接口会拒绝上报。

## 邮件回执 (`POST /api/client/inquiries/[id]/mail-event`)

```http
POST /api/client/inquiries/245/mail-event
Authorization: Bearer <token>
Content-Type: application/json

{
  "direction": "OUTBOUND",
  "messageId": "<unique-id@example.com>",
  "occurredAt": "2026-12-08T10:30:00+08:00",
  "fromEmail": "jane@any-company-domain.com",
  "toEmail": "buyer@example.com",
  "subject": "Re: SF6 analyzer",
  "snippet": "Quotation attached",
  "bodyText": "纯文本正文（可选，最多 10000 字）",
  "isHistorical": false,
  "advanceStage": true,
  "linkConfirmed": true
}
```

### 服务端校验与自动推进规则

- **归属与客户校验**：必须是该询盘负责人（`SALES`），且发信时 `toEmail` / 收信时 `fromEmail` 精确命中该询盘客户的主邮箱或关联邮箱。
- **不锁业务员后缀**：无论业务员使用哪个公司域名后缀或别名，均如实记录 `fromEmail` / `toEmail`。
- **历史邮件不误推**：`isHistorical: true` 或 `occurredAt` 早于询盘分配时间 `assigned_at`（含 2 分钟时钟容差）的邮件归类为 `HISTORICAL`，仅作记录，不改变阶段和跟进提醒。
- **多询盘防串台**：同一客户在当前业务员名下有多条活跃询盘时，须传 `linkConfirmed: true` 才会写入。
- **自动推进（新发邮件）**：实时新发邮件（`OUTBOUND` + `LIVE` + `advanceStage !== false`）自动接受（若仍为 `NEW`）并按「第一次 → 第二次 → 第三次 → 持续沟通」推进阶段；同一询盘 10 分钟内连续补发多封邮件不会重复连跳阶段；网页一键发信过的同 `messageId` 归类为 `WEB_DUPLICATE` 不重复计次。
- **客户来信（收信）**：`INBOUND` 永远只记录并触发“客户已回复”提醒（更新 `unansweredCustomerMailCount`），不改变询盘阶段。
- **去重**：按 `(user_id, direction, message_id)` 去重，主邮箱和别名同时收到同一封邮件不会重复记录。
