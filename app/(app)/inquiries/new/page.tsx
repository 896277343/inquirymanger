import { requireIntake } from "@/lib/auth";
import { InquiryForm } from "./inquiry-form";
export default async function NewInquiry(){await requireIntake();return <><div className="topline"><div><div className="title">录入询盘</div><p className="subtle">可选择 AI 识别或手动填写，核对后保存</p></div></div><InquiryForm/></>}
