export type MailDirection = "INBOUND" | "OUTBOUND";

const addressPattern = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi;

export function mailAddresses(value: string): string[] {
  return [...new Set((value.match(addressPattern) || []).map(address => address.toLowerCase()))];
}

export function customerAddresses(primary: string, alternates: string | null): string[] {
  return [...new Set([...mailAddresses(primary), ...mailAddresses(alternates || "")])]
    .filter(address => !address.endsWith("@whatsapp.no-email.invalid"));
}

/**
 * Verifies that the counterparty on the email matches this inquiry's customer
 * (primary_email or alternate_emails). Salespeople may send/receive with any
 * of their company domain suffixes/aliases without per-inquiry locking.
 */
export function mailCustomerMatches(input: {
  direction: MailDirection;
  from: string;
  to: string;
  customers: string[];
}): boolean {
  if (input.customers.length === 0) return false;
  const senders = mailAddresses(input.from);
  const recipients = mailAddresses(input.to);
  return input.direction === "OUTBOUND"
    ? input.customers.some(address => recipients.includes(address))
    : input.customers.some(address => senders.includes(address));
}

export function classifyMailEvent(input: {
  occurredAt: string;
  assignedAtGrace: string | null;
  isHistorical?: boolean;
  webSent: boolean;
}): "HISTORICAL" | "WEB_DUPLICATE" | "LIVE" {
  if (input.isHistorical || !input.assignedAtGrace || input.occurredAt < input.assignedAtGrace) {
    return "HISTORICAL";
  }
  return input.webSent ? "WEB_DUPLICATE" : "LIVE";
}

export const autoStageTransitions: Record<string, { to: string; label: string; days: number }> = {
  ACCEPTED: { to: "CONTACTING", label: "第一次沟通", days: 3 },
  CONTACTING: { to: "SECOND_CONTACT", label: "第二次沟通", days: 3 },
  SECOND_CONTACT: { to: "THIRD_CONTACT", label: "第三次沟通", days: 5 },
  THIRD_CONTACT: { to: "ONGOING", label: "持续沟通", days: 5 },
  ONGOING: { to: "ONGOING", label: "持续沟通", days: 5 }
};
