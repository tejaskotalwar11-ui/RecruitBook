import { Router } from "express";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import multer from "multer";
import { z } from "zod";
import { AuditLog, Candidate, Requirement, ScreeningForm, ScreeningResponse } from "../models";
import { requireAuth } from "../middleware/auth";
import { buildPublicCandidateFilter, publicTokenDigest, responseTenantFilter, validateAnswers, type ScreeningQuestion } from "../screening/validation";
import { deleteResume, signedResumeUrl, s3StorageConfigured, uploadResume } from "../utils/s3-storage";

const router = Router();
const roles = ["owner", "admin", "hr_manager", "team_lead", "recruiter"];
const questionTypes = ["short_text", "long_text", "number", "dropdown", "radio", "checkbox", "date", "file", "yes_no"] as const;
const questionInput = z.object({ label: z.string().trim().min(2).max(200), type: z.enum(questionTypes), required: z.boolean().default(false), options: z.array(z.string().trim().min(1).max(100)).max(50).default([]) }).superRefine((question, context) => { if (["dropdown", "radio", "checkbox"].includes(question.type) && question.options.length < 2) context.addIssue({ code: "custom", message: "Choice questions need at least two options." }); if (new Set(question.options).size !== question.options.length) context.addIssue({ code: "custom", message: "Question choices must be unique." }); });
const formInput = z.object({ title: z.string().trim().min(2).max(160), description: z.string().trim().max(2000).optional(), requirementId: z.string().min(1), questions: z.array(questionInput).max(50) });
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 10 * 1024 * 1024, files: 11, fields: 60, parts: 80 } });
type UploadFile = { fieldname: string; originalname: string; mimetype: string; buffer: Buffer; size: number };
function formScope(req: import("express").Request) { return { tenantId: req.auth!.tenantId, ...(["recruiter", "team_lead"].includes(req.auth!.role) ? { createdById: req.auth!.userId } : {}) }; }
function questionsWithKeys(items: z.infer<typeof questionInput>[]): ScreeningQuestion[] { return items.map((item, order) => ({ key: `q_${randomUUID().replaceAll("-", "")}`, label: item.label, type: item.type, required: item.required, options: item.options, order })); }
function csvCell(value: unknown) { let text = Array.isArray(value) ? value.join(" | ") : typeof value === "object" && value !== null ? JSON.stringify(value) : String(value ?? ""); if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`; return `"${text.replaceAll('"', '""')}"`; }
function cleanFileName(name: string) { return name.normalize("NFKC").replace(/[^a-zA-Z0-9._-]/g, "_").slice(-120) || "resume"; }
function fileContentType(file: UploadFile): string | null {
  const name = file.originalname.toLowerCase();
  if (name.endsWith(".pdf") && file.buffer.subarray(0, 5).toString("ascii") === "%PDF-") return "application/pdf";
  if (name.endsWith(".docx") && file.buffer[0] === 0x50 && file.buffer[1] === 0x4b) return "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
  if (name.endsWith(".doc") && file.buffer.subarray(0, 8).equals(Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]))) return "application/msword";
  return null;
}
function csvDownloadName(title: string) { return (title.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "screening-form") + "-responses.csv"; }

// Public candidate access is token based. The token is hashed before the database lookup.
router.get("/public/:token", async (req, res, next) => {
  const tokenHash = publicTokenDigest(req.params.token); if (!tokenHash) { res.status(404).json({ error: { code: "FORM_NOT_FOUND", message: "This screening form link is invalid or closed." } }); return; }
  try {
    const form = await ScreeningForm.findOne({ publicTokenHash: tokenHash, status: "published" }).select("title description requirementId questions tenantId").lean();
    if (!form) { res.status(404).json({ error: { code: "FORM_NOT_FOUND", message: "This screening form link is invalid or closed." } }); return; }
    const [requirement, uploadsAvailable] = await Promise.all([Requirement.findOne({ _id: form.requirementId, tenantId: form.tenantId }).select("title").lean(), s3StorageConfigured(String(form.tenantId))]);
    res.json({ form: { title: form.title, description: form.description, requirementTitle: requirement?.title ?? "Job application", questions: form.questions }, uploadsAvailable });
  } catch (error) { next(error); }
});
router.post("/public/:token", upload.any(), async (req, res, next) => {
  const tokenHash = publicTokenDigest(req.params.token); if (!tokenHash) { res.status(404).json({ error: { code: "FORM_NOT_FOUND", message: "This screening form link is invalid or closed." } }); return; }
  try {
    const form = await ScreeningForm.findOne({ publicTokenHash: tokenHash, status: "published" }).lean();
    if (!form) { res.status(404).json({ error: { code: "FORM_NOT_FOUND", message: "This screening form link is invalid or closed." } }); return; }
    const formFiles = (req.files as UploadFile[] | undefined) ?? []; const names = new Set(["resume", ...form.questions.filter((question) => question.type === "file").map((question) => `file_${question.key}`)]);
    if (formFiles.some((file) => !names.has(file.fieldname))) { res.status(400).json({ error: { code: "INVALID_FILE_FIELD", message: "A file was sent for an unknown form question." } }); return; }
    const uploadedQuestionKeys = new Set(formFiles.filter((file) => file.fieldname.startsWith("file_")).map((file) => file.fieldname.slice(5)));
    const parsedAnswers = (() => { try { return JSON.parse(String(req.body.answers ?? "{}")); } catch { return null; } })();
    const checked = validateAnswers(form.questions as ScreeningQuestion[], parsedAnswers, uploadedQuestionKeys);
    if (checked.error) { res.status(400).json({ error: { code: "INVALID_ANSWERS", message: checked.error } }); return; }
    const candidateInfo = z.object({ fullName: z.string().trim().min(2).max(160), email: z.string().trim().email().max(254), mobile: z.string().trim().max(30).optional(), consent: z.literal("true") }).safeParse({ fullName: req.body.fullName, email: req.body.email, mobile: req.body.mobile, consent: req.body.consent });
    if (!candidateInfo.success) { res.status(400).json({ error: { code: "CANDIDATE_DETAILS_INVALID", message: candidateInfo.error.issues[0]?.message ?? "Enter your details and consent to continue." } }); return; }
    const email = candidateInfo.data.email.toLowerCase(); const mobile = candidateInfo.data.mobile?.replace(/[^+\d]/g, "");
    const existingCandidate = await Candidate.findOne(buildPublicCandidateFilter(String(form.tenantId), email, mobile)).select("_id fullName").lean();
    if (existingCandidate) {
      const existingResponse = await ScreeningResponse.findOne({ tenantId: form.tenantId, formId: form._id, candidateId: existingCandidate._id }).select("submittedAt").lean();
      if (existingResponse) { res.status(409).json({ error: { code: "DUPLICATE_RESPONSE", message: "You already submitted this form. Your answers have not been changed.", submittedAt: existingResponse.submittedAt } }); return; }
    }
    if (formFiles.length && !(await s3StorageConfigured(String(form.tenantId)))) { res.status(503).json({ error: { code: "STORAGE_NOT_CONFIGURED", message: "Resume uploads are unavailable because this agency has not configured S3 storage." } }); return; }
    const typedFiles = formFiles.map((file) => ({ file, contentType: fileContentType(file) }));
    if (typedFiles.some((item) => !item.contentType)) { res.status(415).json({ error: { code: "UNSUPPORTED_FILE", message: "Upload resumes as PDF, DOC, or DOCX files." } }); return; }
    let candidateId = existingCandidate?._id;
    if (!candidateId) { const candidate = await Candidate.create({ tenantId: form.tenantId, fullName: candidateInfo.data.fullName, email, mobile, source: "Screening form", consentStatus: "granted", status: "active", skills: [] }); candidateId = candidate._id; }
    const storedFiles: { fieldname: string; key: string; name: string; contentType: string }[] = [];
    try {
      for (const item of typedFiles) { const objectKey = `${form.tenantId}/screening/${form._id}/${randomUUID()}/${cleanFileName(item.file.originalname)}`; await uploadResume(String(form.tenantId), objectKey, item.file.buffer, item.contentType!); storedFiles.push({ fieldname: item.file.fieldname, key: objectKey, name: cleanFileName(item.file.originalname), contentType: item.contentType! }); }
      const fileAnswers = new Map(storedFiles.filter((file) => file.fieldname.startsWith("file_")).map((file) => [file.fieldname.slice(5), file]));
      const answers = (checked.answers ?? []).map((answer) => { const stored = fileAnswers.get(answer.questionKey); return stored ? { ...answer, value: { fileName: stored.name, contentType: stored.contentType } } : answer; });
      const resume = storedFiles.find((file) => file.fieldname === "resume");
      const response = await ScreeningResponse.create({ tenantId: form.tenantId, formId: form._id, requirementId: form.requirementId, candidateId, candidateName: candidateInfo.data.fullName, candidateEmail: email, candidateMobile: mobile, consentGiven: true, answers, resumeKey: resume?.key, resumeFileName: resume?.name, resumeContentType: resume?.contentType });
      await AuditLog.create({ tenantId: form.tenantId, action: "screening.response.submitted", resourceType: "screening_response", resourceId: response._id, metadata: { formId: String(form._id) }, ip: req.ip });
      res.status(201).json({ message: "Your application was submitted.", submittedAt: response.submittedAt });
    } catch (error) { await Promise.allSettled(storedFiles.map((file) => deleteResume(String(form.tenantId), file.key))); next(error); }
  } catch (error) { next(error); }
});

router.use(requireAuth, (req, res, next) => { if (!roles.includes(req.auth!.role)) { res.status(403).json({ error: { code: "FORBIDDEN", message: "You do not have permission to manage screening forms." } }); return; } next(); });
router.get("/", async (req, res, next) => {
  try {
    const page = Math.max(1, Math.floor(Number(req.query.page) || 1)); const limit = Math.min(100, Math.max(1, Math.floor(Number(req.query.limit) || 25))); const filter: Record<string, unknown> = { ...formScope(req) };
    if (typeof req.query.status === "string" && ["draft", "published", "closed", "revoked"].includes(req.query.status)) filter.status = req.query.status;
    const query = typeof req.query.q === "string" ? req.query.q.trim().slice(0, 120) : ""; if (query) filter.title = new RegExp(query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i");
    const [forms, total] = await Promise.all([ScreeningForm.find(filter).sort({ createdAt: -1 }).skip((page - 1) * limit).limit(limit).populate("requirementId", "title clientName").lean(), ScreeningForm.countDocuments(filter)]);
    const ids = forms.map((form) => form._id); const counts = ids.length ? await ScreeningResponse.aggregate([{ $match: { tenantId: req.auth!.tenantId, formId: { $in: ids } } }, { $group: { _id: "$formId", count: { $sum: 1 } } }]) : [];
    const countMap = new Map(counts.map((item) => [String(item._id), item.count]));
    res.json({ items: forms.map((form) => ({ ...form, responseCount: countMap.get(String(form._id)) ?? 0, questionCount: form.questions.length })), page, limit, total, pages: Math.ceil(total / limit) });
  } catch (error) { next(error); }
});
router.post("/", async (req, res, next) => {
  const parsed = formInput.safeParse(req.body); if (!parsed.success) { res.status(400).json({ error: { code: "VALIDATION_ERROR", message: parsed.error.issues[0]?.message ?? "Check the form details." } }); return; }
  try {
    const requirementFilter: Record<string, unknown> = { _id: parsed.data.requirementId, tenantId: req.auth!.tenantId, status: { $in: ["open", "in_progress", "on_hold"] } }; if (["recruiter", "team_lead"].includes(req.auth!.role)) requirementFilter.recruiterIds = req.auth!.userId;
    const requirement = await Requirement.findOne(requirementFilter).select("_id"); if (!requirement) { res.status(404).json({ error: { code: "REQUIREMENT_NOT_FOUND", message: "Choose an open job requirement in your workspace." } }); return; }
    const form = await ScreeningForm.create({ tenantId: req.auth!.tenantId, requirementId: requirement._id, title: parsed.data.title, description: parsed.data.description, questions: questionsWithKeys(parsed.data.questions), createdById: req.auth!.userId, status: "draft" });
    await AuditLog.create({ tenantId: req.auth!.tenantId, actorId: req.auth!.userId, action: "screening.form.created", resourceType: "screening_form", resourceId: form._id, ip: req.ip });
    res.status(201).json({ form });
  } catch (error) { next(error); }
});
router.get("/:id/responses.csv", async (req, res, next) => {
  try {
    const form = await ScreeningForm.findOne({ ...formScope(req), _id: req.params.id }).select("title questions").lean(); if (!form) { res.status(404).json({ error: { code: "NOT_FOUND", message: "Screening form not found." } }); return; }
    const rows = await ScreeningResponse.find({ tenantId: req.auth!.tenantId, formId: form._id }).sort({ submittedAt: -1 }).limit(50000).lean();
    const headers = ["Candidate name", "Email", "Mobile", "Submitted at", ...form.questions.map((question) => question.label)];
    const csv = [headers.map(csvCell).join(","), ...rows.map((row) => { const answers = new Map(row.answers.map((answer) => [answer.questionKey, answer.value])); return [row.candidateName, row.candidateEmail, row.candidateMobile, row.submittedAt?.toISOString(), ...form.questions.map((question) => answers.get(question.key))].map(csvCell).join(","); })].join("\r\n");
    res.setHeader("Content-Type", "text/csv; charset=utf-8"); res.setHeader("Content-Disposition", `attachment; filename="${csvDownloadName(form.title)}"`); res.send(`\uFEFF${csv}`);
  } catch (error) { next(error); }
});
router.get("/:id/responses/:responseId/resume", async (req, res, next) => {
  try {
    const response = await ScreeningResponse.findOne(responseTenantFilter(req.auth!.tenantId, req.params.id, req.params.responseId)).select("resumeKey resumeFileName").lean();
    if (!response?.resumeKey) { res.status(404).json({ error: { code: "RESUME_NOT_FOUND", message: "No resume is attached to this response." } }); return; }
    res.redirect(302, await signedResumeUrl(req.auth!.tenantId, response.resumeKey, response.resumeFileName ?? "resume"));
  } catch (error) { next(error); }
});
router.get("/:id/responses", async (req, res, next) => {
  try {
    const form = await ScreeningForm.findOne({ ...formScope(req), _id: req.params.id }).select("title questions").lean(); if (!form) { res.status(404).json({ error: { code: "NOT_FOUND", message: "Screening form not found." } }); return; }
    const page = Math.max(1, Math.floor(Number(req.query.page) || 1)); const limit = Math.min(100, Math.max(1, Math.floor(Number(req.query.limit) || 25))); const filter = { tenantId: req.auth!.tenantId, formId: form._id };
    const [items, total] = await Promise.all([ScreeningResponse.find(filter).sort({ submittedAt: -1 }).skip((page - 1) * limit).limit(limit).lean(), ScreeningResponse.countDocuments(filter)]);
    res.json({ form, items, page, limit, total, pages: Math.ceil(total / limit) });
  } catch (error) { next(error); }
});
router.get("/:id", async (req, res, next) => {
  try { const form = await ScreeningForm.findOne({ ...formScope(req), _id: req.params.id }).populate("requirementId", "title clientName").lean(); if (!form) { res.status(404).json({ error: { code: "NOT_FOUND", message: "Screening form not found." } }); return; } const responseCount = await ScreeningResponse.countDocuments({ tenantId: req.auth!.tenantId, formId: form._id }); res.json({ form: { ...form, responseCount } }); }
  catch (error) { next(error); }
});
router.patch("/:id", async (req, res, next) => {
  const parsed = formInput.safeParse(req.body); if (!parsed.success) { res.status(400).json({ error: { code: "VALIDATION_ERROR", message: parsed.error.issues[0]?.message ?? "Check the form details." } }); return; }
  try {
    const filter = { ...formScope(req), _id: req.params.id, status: { $in: ["draft", "closed"] } }; const current = await ScreeningForm.findOne(filter); if (!current) { res.status(404).json({ error: { code: "FORM_NOT_EDITABLE", message: "Only draft or closed forms can be edited." } }); return; }
    if (await ScreeningResponse.exists({ tenantId: req.auth!.tenantId, formId: current._id })) { res.status(409).json({ error: { code: "FORM_HAS_RESPONSES", message: "This form already has responses. Create a new version to change its questions." } }); return; }
    const requirementFilter: Record<string, unknown> = { _id: parsed.data.requirementId, tenantId: req.auth!.tenantId, status: { $in: ["open", "in_progress", "on_hold"] } }; if (["recruiter", "team_lead"].includes(req.auth!.role)) requirementFilter.recruiterIds = req.auth!.userId;
    if (!(await Requirement.exists(requirementFilter))) { res.status(404).json({ error: { code: "REQUIREMENT_NOT_FOUND", message: "Choose an open job requirement in your workspace." } }); return; }
    current.title = parsed.data.title; current.description = parsed.data.description; current.requirementId = parsed.data.requirementId as never; current.questions = questionsWithKeys(parsed.data.questions) as never; await current.save(); res.json({ form: current });
  } catch (error) { next(error); }
});
router.post("/:id/publish", async (req, res, next) => {
  try {
    const form = await ScreeningForm.findOne({ ...formScope(req), _id: req.params.id }); if (!form) { res.status(404).json({ error: { code: "NOT_FOUND", message: "Screening form not found." } }); return; }
    if (!form.questions.length) { res.status(400).json({ error: { code: "EMPTY_FORM", message: "Add at least one question before publishing." } }); return; }
    if (form.questions.some((question) => question.type === "file") && !(await s3StorageConfigured(req.auth!.tenantId))) { res.status(503).json({ error: { code: "STORAGE_NOT_CONFIGURED", message: "Configure AWS S3 in Settings → Integrations before publishing file upload questions." } }); return; }
    const token = randomBytes(32).toString("base64url"); form.status = "published"; form.publicTokenHash = publicTokenDigest(token)!; form.publishedAt = new Date(); form.closedAt = undefined; form.revokedAt = undefined; await form.save();
    await AuditLog.create({ tenantId: req.auth!.tenantId, actorId: req.auth!.userId, action: "screening.form.published", resourceType: "screening_form", resourceId: form._id, ip: req.ip });
    res.json({ status: form.status, shareUrl: `${process.env.WEB_ORIGIN || "http://localhost:3000"}/f/${token}` });
  } catch (error) { next(error); }
});
router.post("/:id/close", async (req, res, next) => {
  try { const form = await ScreeningForm.findOne({ ...formScope(req), _id: req.params.id, status: "published" }); if (!form) { res.status(404).json({ error: { code: "NOT_PUBLISHED", message: "Published form not found." } }); return; } form.status = "closed"; form.publicTokenHash = undefined; form.closedAt = new Date(); await form.save(); await AuditLog.create({ tenantId: req.auth!.tenantId, actorId: req.auth!.userId, action: "screening.form.closed", resourceType: "screening_form", resourceId: form._id, ip: req.ip }); res.json({ status: form.status }); }
  catch (error) { next(error); }
});
router.post("/:id/revoke", async (req, res, next) => {
  try { const form = await ScreeningForm.findOne({ ...formScope(req), _id: req.params.id }); if (!form) { res.status(404).json({ error: { code: "NOT_FOUND", message: "Screening form not found." } }); return; } form.status = "revoked"; form.publicTokenHash = undefined; form.revokedAt = new Date(); await form.save(); await AuditLog.create({ tenantId: req.auth!.tenantId, actorId: req.auth!.userId, action: "screening.form.revoked", resourceType: "screening_form", resourceId: form._id, ip: req.ip }); res.json({ status: form.status }); }
  catch (error) { next(error); }
});
export default router;

