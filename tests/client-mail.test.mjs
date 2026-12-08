import test from "node:test";
import assert from "node:assert/strict";
import { classifyMailEvent, customerAddresses, mailParticipantsMatch, mailStageTransitions } from "../lib/client-mail.ts";

const customers = customerAddresses("Buyer@Example.com", "purchasing@example.net");

test("only the assigned customer's address and salesperson mailbox can be linked", () => {
  assert.deepEqual(customers, ["buyer@example.com", "purchasing@example.net"]);
  assert.equal(mailParticipantsMatch({ direction: "INBOUND", mailbox: "jane@company.com", from: "Buyer <buyer@example.com>", to: "Jane <jane@company.com>", customers }), true);
  assert.equal(mailParticipantsMatch({ direction: "OUTBOUND", mailbox: "jane@company.com", from: "jane@company.com", to: "purchasing@example.net", customers }), true);
  assert.equal(mailParticipantsMatch({ direction: "INBOUND", mailbox: "jane@company.com", from: "stranger@example.com", to: "jane@company.com", customers }), false);
  assert.equal(mailParticipantsMatch({ direction: "OUTBOUND", mailbox: "jane@company.com", from: "other@company.com", to: "buyer@example.com", customers }), false);
});

test("initial history and mail before the current assignment never advance", () => {
  const base = { mailboxConnectedAt: "2026-12-08 10:00:00", assignedAt: "2026-12-08 09:00:00", webSent: false };
  assert.equal(classifyMailEvent({ ...base, occurredAt: "2026-12-08 09:59:59" }), "HISTORICAL");
  assert.equal(classifyMailEvent({ ...base, occurredAt: "2026-12-08 10:00:01" }), "LIVE");
  assert.equal(classifyMailEvent({ ...base, assignedAt: "2026-12-08 11:00:00", occurredAt: "2026-12-08 10:30:00" }), "HISTORICAL");
  assert.equal(classifyMailEvent({ ...base, occurredAt: "2026-12-08 10:30:00", webSent: true }), "WEB_DUPLICATE");
});

test("a selected communication stage must match the current stage", () => {
  assert.deepEqual(mailStageTransitions.FIRST.from, ["ACCEPTED"]);
  assert.deepEqual(mailStageTransitions.SECOND.from, ["CONTACTING"]);
  assert.deepEqual(mailStageTransitions.THIRD.from, ["SECOND_CONTACT"]);
  assert.deepEqual(mailStageTransitions.CONTINUED.from, ["THIRD_CONTACT", "ONGOING"]);
});
