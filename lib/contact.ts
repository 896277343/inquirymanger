export const WHATSAPP_EMAIL_SUFFIX = "@whatsapp.no-email.invalid";

export function isWhatsAppOnly(email: string) {
  return email.toLowerCase().endsWith(WHATSAPP_EMAIL_SUFFIX);
}

export function contactLabel(email: string, phone: string | null) {
  return isWhatsAppOnly(email) ? `WhatsApp：${phone || "未填写号码"}` : email;
}
