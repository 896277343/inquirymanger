# 智仪邮件客户端联动接口

适用于 PC 与后续安卓客户端。所有接口通过 HTTPS 访问，使用 `/api/client/auth/login` 获取的 Bearer token；业务员只能操作当前归自己负责的询盘。更改登录密码或停用账号会使原 token 失效。

## 首次连接

客户端完成企业邮箱登录后，在扫描历史邮件**之前**调用：

```http
POST /api/client/mailbox/connect
Authorization: Bearer <token>
Content-Type: application/json

{"mailboxEmail":"jane@sf6relations.com"}
```

服务器保存该账号的首次连接时间 `connectedAt`。同一业务账号再次连接（包括安卓端）返回原时间，不重置基线。当前一个智仪业务账号绑定一个企业邮箱；变更邮箱需要后续管理员配置功能，不能通过客户端静默改绑。

## 邮箱匹配

`GET /api/client/email-map` 返回当前业务员负责询盘的主邮箱与关联邮箱。一个客户有多条在跟进的询盘时，客户端须让业务员选定该邮件所属询盘；向邮件事件接口传 `linkConfirmed: true`。不能匹配的邮件保留在本地邮箱中，不向任意询盘写入记录。

## 邮件事件

如果业务员选择“本次推进第一次/第二次/第三次/持续沟通”，客户端须在**发信前**调用
`POST /api/client/inquiries/[id]/mail-intent`，传入 `mailboxEmail`、`toEmail`、`stageIntent`
（同一客户多条询盘时还需 `linkConfirmed: true`）。接口返回 `intentId`，有效期两小时且仅可使用一次。
发送失败时不提交邮件事件；普通补充邮件无需申请凭据。

```http
POST /api/client/inquiries/245/mail-event
Authorization: Bearer <token>
Content-Type: application/json

{
  "mailboxEmail":"jane@sf6relations.com",
  "direction":"OUTBOUND",
  "messageId":"<unique-id@example.com>",
  "occurredAt":"2026-12-08T10:30:00+08:00",
  "fromEmail":"jane@sf6relations.com",
  "toEmail":"buyer@example.com",
  "subject":"Re: SF6 analyzer",
  "snippet":"Quotation attached",
  "stageIntent":"SECOND",
  "stageIntentId":"发信前取得的 intentId",
  "linkConfirmed":true
}
```

- `occurredAt` 是邮件实际收发时间，必须包含时区。首次连接前及当前分配前的邮件分类为 `HISTORICAL`，只供查阅，不改变状态或跟进次数。
- `direction` 为 `INBOUND` 或 `OUTBOUND`。收件必须来自客户邮箱并发至已绑定企业邮箱；发件方向相反。邮箱地址会与询盘主邮箱、关联邮箱精确比较。
- `stageIntent` 仅用于**新发邮件**，可选 `NONE`、`FIRST`、`SECOND`、`THIRD`、`CONTINUED`，默认 `NONE`。`NONE` 表示普通补充邮件，仅记录。客户端必须在发送前让业务员明确选择并取得一次性 `intentId`；服务器再次校验当前阶段与接受状态。不允许用历史邮件或客户来信推进阶段。
- 同一邮箱的同一 `messageId` 重复同步会返回 `deduplicated: true`。已由网页一键发信记录的邮件归类 `WEB_DUPLICATE`，避免重复计入沟通。
- 返回的 `classification` 为 `HISTORICAL`、`WEB_DUPLICATE`、`LIVE` 或 `STAGE_ADVANCED`。`GET /api/client/inquiries/[id]` 的 `mailEvents` 包含该分类和邮件实际时间。
- `GET /api/client/me` 的 `unansweredCustomerMailCount` 是当前负责询盘中有新客户来信、且之后尚无发件回复的询盘数量。

邮件事件只上传收发地址、主题和最多 600 字摘要，不上传附件。客户端邮件账号密码保存在邮件客户端内，不经这些接口上传。
