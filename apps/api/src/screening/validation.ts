export type ScreeningQuestionType = "short_text" | "long_text" | "number" | "dropdown" | "radio" | "checkbox" | "date" | "file" | "yes_no";
export type ScreeningQuestion = { key: string; label: string; type: ScreeningQuestionType; required: boolean; options: string[]; order: number };
export type NormalizedAnswer = { questionKey: string; label: string; value: unknown };
import { createHash } from "node:crypto";
export function publicTokenDigest(token: string) { return /^[A-Za-z0-9_-]{40,60}$/.test(token) ? createHash("sha256").update(token).digest("hex") : null; }
export function formTenantFilter(tenantId: string, formId: string) { return { tenantId, _id: formId }; }
export function responseTenantFilter(tenantId: string, formId: string, responseId: string) { return { tenantId, formId, _id: responseId }; }
export function validateAnswers(questions: ScreeningQuestion[], value: unknown, uploadedQuestionKeys: Set<string>): { answers?: NormalizedAnswer[]; error?: string } {
  if (!value || typeof value !== "object" || Array.isArray(value)) return { error: "Answers must be an object." };
  const input = value as Record<string, unknown>; const allowed = new Set(questions.map((question) => question.key));
  if (Object.keys(input).some((key) => !allowed.has(key))) return { error: "This form contains an unknown answer field. Reload the form and try again." };
  const answers: NormalizedAnswer[] = [];
  for (const question of questions) {
    const raw = input[question.key];
    if (question.type === "file") { if (question.required && !uploadedQuestionKeys.has(question.key)) return { error: `${question.label} is required.` }; if (uploadedQuestionKeys.has(question.key)) answers.push({ questionKey: question.key, label: question.label, value: "uploaded" }); continue; }
    const blank = raw === undefined || raw === null || raw === "" || (Array.isArray(raw) && raw.length === 0);
    if (blank) { if (question.required) return { error: `${question.label} is required.` }; continue; }
    if (question.type === "short_text" || question.type === "long_text") { if (typeof raw !== "string" || raw.trim().length > (question.type === "short_text" ? 500 : 10000)) return { error: `${question.label} is not valid.` }; answers.push({ questionKey: question.key, label: question.label, value: raw.trim() }); continue; }
    if (question.type === "number") { const number = typeof raw === "number" ? raw : Number(raw); if (!Number.isFinite(number)) return { error: `${question.label} must be a number.` }; answers.push({ questionKey: question.key, label: question.label, value: number }); continue; }
    if (question.type === "date") { if (typeof raw !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(raw) || Number.isNaN(Date.parse(raw))) return { error: `${question.label} must be a valid date.` }; answers.push({ questionKey: question.key, label: question.label, value: raw }); continue; }
    if (question.type === "checkbox") { if (!Array.isArray(raw) || raw.some((item) => typeof item !== "string" || !question.options.includes(item))) return { error: `Choose valid options for ${question.label}.` }; answers.push({ questionKey: question.key, label: question.label, value: raw }); continue; }
    const accepted = question.type === "yes_no" ? ["yes", "no"] : question.options;
    if (typeof raw !== "string" || !accepted.includes(raw)) return { error: `Choose a valid answer for ${question.label}.` };
    answers.push({ questionKey: question.key, label: question.label, value: raw });
  }
  return { answers };
}
export function buildPublicCandidateFilter(tenantId: string, email: string, mobile?: string) { return { tenantId, status: { $ne: "archived" }, $or: [{ email: email.toLowerCase() }, ...(mobile ? [{ mobile }] : [])] }; }
