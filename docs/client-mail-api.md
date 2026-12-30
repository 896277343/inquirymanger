# 智仪邮件客户端联动接口（精简自动版）

适用于 PC（Aerion）与后续安卓客户端。所有接口通过 HTTPS 访问，使用 `/api/client/auth/login` 获取的 Bearer token；业务员只能操作当前归自己负责的询盘。更改登录密码或停用账号会使原 token 立即失效。

## 设计原则

- **解耦轻量**：询盘系统只提供询盘数据、客户邮箱映射与模板给邮件客户端做本地检索、打标签与提醒；邮件客户端在发信/收信时自动向询盘系统发送轻量回执。
- **不锁业务员邮箱后缀**：业务员可使用任意公司域名后缀或别名发信/收信，无需提前绑定邮箱，也无需领导后台解绑。

## 接口清单（共 14 个）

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
14. `POST /api/client/inquiries/[id]/assign` — LEADER 或 INTAKE 分配已有询盘，规则与网页一致，见下方。

## 分配、改派已有询盘或放入公海

使用 Bearer token 调用 `POST /api/client/inquiries/123/assign`，JSON 为 `{"ownerId":5,"publicPool":false}`；移入公海仅需 `{"publicPool":true}`。

此接口成功响应字段在**顶层**：`{"ok":true,"id":123,"status":"NEW","ownerId":5,"ownerName":"Shana"}`。公海返回 `status:"PUBLIC_POOL",ownerId:0,ownerName:""`。客户端成功后刷新列表和详情，被改派业务员的旧数据应在下一次同步时移除。

未登录 401、SALES 或 INTAKE 操作他人录入/上报询盘 403、不存在询盘 404、非法目标业务员 400。INTAKE 只能分配本人录入且非 REPORTED 的询盘；目标须启用且可接收。存在待核查发信时返回 400。分配后重置接受状态和提醒，新负责人需重新接受；状态与负责人变更均写入日志。失败沿用 `{"ok":false,"error":"具体原因"}`。

## 客户端录入并分配

### 智能推荐分配

调用 `GET /api/client/me` 时服务器更新 `last_client_seen_at`；客户端建议每 5 分钟调用一次。最近 20 分钟内成功调用即在线，不代表业务员正在电脑前。心跳不写操作日志。

`GET /api/client/sales-users?source=ORGANIC&email=buyer@company.com` 保留原 `items` 字段，并增加以下推荐信息：

- 顶层 `matchedOwnerId,matchedOwnerName,matchedBy,matchedInquiryNo`：优先精确邮箱，其次非免费企业域名；各类匹配取最新创建的历史询盘，只匹配仍在职且可分配的当前负责人。无匹配返回 `0` 和空字符串。
- 每项新增 `level,levelLabel,online,lastSeenAt,eligible,ineligibleReason,score,avgResponseMinutes,replyRate,avgReplyCycleDays,winRate,wonCount,todayAssigned`。原字段保持不变。自然流量仅将 SENIOR 标记为符合推荐资格；这是推荐提示，不强制阻止领导分配。
- 排序：老客户负责人最前（仍显示其资格和在线情况），然后符合资格且在线、符合资格离线、不符合资格在线、不符合资格离线；各组按分数降序，同分按账号 ID。
- 邮件指标取近 30 天实际邮件时间，排除历史邮件；包含客户端记录和网页成功发信。`avgResponseMinutes` 是客户来信到该业务员下一封回信的平均分钟数；`replyRate` 是已发信询盘中出现后续客户回信的比例；`avgReplyCycleDays` 是发信到下一封客户回信的平均天数。只统计窗口内已产生回复的配对，尚未回复通过回复率反映。
- `todayAssigned` 统计今天分配及内部转入的次数；`wonCount` 统计近 30 天该账号标记成交且目前仍成交的不同询盘数；`winRate` 是近 30 天收到分配或转交的不同询盘中，该账号在窗口内标记成交且目前仍成交的比例。历史缺少结构化日志的记录不计入。
- 无邮件或分配样本时相应均值/比率为 `null`，表示暂无数据，不代表 0；计数仍为 0。客户端须兼容 null。评分缺失项使用中性 50 分。响应速度 25%、回复率 25%、客户回复周期 15%、成交率 20%、当前负载 15%；速度按 `100/(1+分钟/120)`，周期按 `100/(1+天数/3)`，负载按 `max(0,100-今日分配*5-待接受*8-逾期*12)`，总分四舍五入。

领导可在“业务员管理”修改业务等级。现有账号很多原本即为 SENIOR，请按实际情况配置；不会自动猜测哪两位是主力。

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
