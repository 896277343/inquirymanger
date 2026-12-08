import test from "node:test";
import assert from "node:assert/strict";
import { autoStageTransitions, classifyMailEvent, customerAddresses, mailCustomerMatches } from "../lib/client-mail.ts";

const customers = customerAddresses("Buyer@Example.com", "purchasing@example.net");

test("customer email matching works across any salesperson domain suffix", () => {
  assert.deepEqual(customers, ["buyer@example.com", "purchasing@example.net"]);
  assert.equal(mailCustomerMatches({ direction: "INBOUND", from: "Buyer <buyer@example.com>", to: "Jane <jane@domain-a.com>", customers }), true);
  assert.equal(mailCustomerMatches({ direction: "INBOUND", from: "Buyer <buyer@example.com>", to: "Jane <jane@domain-b.com>", customers }), true);
  assert.equal(mailCustomerMatches({ direction: "OUTBOUND", from: "jane@domain-b.com", to: "purchasing@example.net", customers }), true);
  assert.equal(mailCustomerMatches({ direction: "INBOUND", from: "stranger@example.com", to: "jane@domain-a.com", customers }), false);
  assert.equal(mailCustomerMatches({ direction: "OUTBOUND", from: "jane@domain-a.com", to: "other@example.com", customers }), false);
});

test("historical and web-duplicate mails never advance stage", () => {
  assert.equal(classifyMailEvent({ occurredAt: "2026-12-08 08:50:00", assignedAtGrace: "2026-12-08 08:58:00", webSent: false }), "HISTORICAL");
  assert.equal(classifyMailEvent({ occurredAt: "2026-12-08 09:05:00", assignedAtGrace: "2026-12-08 08:58:00", isHistorical: true, webSent: false }), "HISTORICAL");
  assert.equal(classifyMailEvent({ occurredAt: "2026-12-08 09:05:00", assignedAtGrace: "2026-12-08 08:58:00", webSent: true }), "WEB_DUPLICATE");
  assert.equal(classifyMailEvent({ occurredAt: "2026-12-08 09:05:00", assignedAtGrace: "2026-12-08 08:58:00", webSent: false }), "LIVE");
});

test("auto stage transitions follow inquiry progression", () => {
  assert.equal(autoStageTransitions.ACCEPTED.to, "CONTACTING");
  assert.equal(autoStageTransitions.CONTACTING.to, "SECOND_CONTACT");
  assert.equal(autoStageTransitions.SECOND_CONTACT.to, "THIRD_CONTACT");
  assert.equal(autoStageTransitions.THIRD_CONTACT.to, "ONGOING");
  assert.equal(autoStageTransitions.ONGOING.to, "ONGOING");
});
