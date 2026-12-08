export type MailDirection = "INBOUND" | "OUTBOUND";
export type MailStageIntent = "NONE" | "FIRST" | "SECOND" | "THIRD" | "CONTINUED";

const addressPattern = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi;

export function mailAddresses(value: string): string[] {
  return [...new Set((value.match(addressPattern) || []).map(address => address.toLowerCase()))];
}

export function customerAddresses(primary: string, alternates: string | null): string[] {
  return [...new Set([...mailAddresses(primary), ...mailAddresses(alternates || "")])]
    .filter(address => !address.endsWith("@whatsapp.no-email.invalid"));
}

export function mailParticipantsMatch(input: {
  direction: MailDirection; mailbox: string; from: string; to: string; customers: string[];
}): boolean {
  const senders = mailAddresses(input.from);
  const recipients = mailAddresses(input.to);
  return input.direction === "OUTBOUND"
    ? senders.includes(input.mailbox) && input.customers.some(address => recipients.includes(address))
    : recipients.includes(input.mailbox) && input.customers.some(address => senders.includes(address));
}

export function classifyMailEvent(input: {
  occurredAt: string; mailboxConnectedAt: string; assignedAt: string | null; webSent: boolean;
}): "HISTORICAL" | "WEB_DUPLICATE" | "LIVE" {
  if (input.occurredAt <= input.mailboxConnectedAt || !input.assignedAt || input.occurredAt < input.assignedAt) {
    return "HISTORICAL";
  }
  return input.webSent ? "WEB_DUPLICATE" : "LIVE";
}

export const mailStageTransitions: Record<Exclude<MailStageIntent, "NONE">, { from: string[]; to: string; label: string; days: number }> = {
  FIRST: { from: ["ACCEPTED"], to: "CONTACTING", label: "第一次沟通", days: 3 },
  SECOND: { from: ["CONTACTING"], to: "SECOND_CONTACT", label: "第二次沟通", days: 3 },
  THIRD: { from: ["SECOND_CONTACT"], to: "THIRD_CONTACT", label: "第三次沟通", days: 5 },
  CONTINUED: { from: ["THIRD_CONTACT", "ONGOING"], to: "ONGOING", label: "持续沟通", days: 5 }
};
