import { Router } from "express";
import { randomBytes } from "node:crypto";
import { z } from "zod";
import { AuditLog, Candidate } from "../models";
import { requireAuth, requireCandidateAccess } from "../middleware/auth";

const router = Router();
const bodySchema = z.object({ fullName: z.string().trim().min(2).max(160), email: z.union([z.string().trim().email().max(254), z.literal("")]).optional(), mobile: z.string().trim().max(30).optional(), location: z.string().trim().max(120).optional(), skills: z.array(z.string().trim().min(1).max(60)).max(40).optional(), experienceYears: z.coerce.number().min(0).max(80).optional(), currentCompany: z.string().trim().max(160).optional(), designation: z.string().trim().max(160).optional(), currentCtc: z.coerce.number().min(0).optional(), expectedCtc: z.coerce.number().min(0).optional(), noticePeriodDays: z.coerce.number().int().min(0).max(3650).optional(), source: z.string().trim().max(100).optional(), status: z.enum(["active", "inactive", "placed", "archived"]).optional(), consentStatus: z.enum(["unknown", "granted", "withdrawn"]).optional(), notes: z.string().trim().max(5000).optional() });
router.use(requireAuth, requireCandidateAccess);
function scope(req: Parameters<typeof requireAuth>[0]) { return { tenantId: req.auth!.tenantId, ...(["recruiter", "team_lead"].includes(req.auth!.role) ? { recruiterId: req.auth!.userId } : {}) }; }
function duplicateMatch(input: z.infer<typeof bodySchema>) { const terms: Record<string, string>[] = []; if (input.email) terms.push({ email: input.email.toLowerCase() }); if (input.mobile) terms.push({ mobile: input.mobile }); return terms.length ? { $or: terms } : null; }
function listFilter(req: Parameters<typeof requireAuth>[0]) {
  const filter: Record<string, unknown> = { ...scope(req) };
  const q = typeof req.query.q === "string" ? req.query.q.trim().slice(0, 120) : "";
  if (q) { const regex = new RegExp(q.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i"); filter.$or = [{ fullName: regex }, { email: regex }, { mobile: regex }, { location: regex }, { skills: regex }, { currentCompany: regex }]; }
  if (typeof req.query.status === "string" && ["active", "inactive", "placed", "archived"].includes(req.query.status)) filter.status = req.query.status;
  else filter.status = { $ne: "archived" };
  if (typeof req.query.location === "string" && req.query.location.trim()) filter.location = new RegExp(req.query.location.trim().slice(0, 80).replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i");
  if (typeof req.query.source === "string" && req.query.source.trim()) filter.source = req.query.source.trim().slice(0, 100);
  if (typeof req.query.skill === "string" && req.query.skill.trim()) filter.skills = { $in: [new RegExp(req.query.skill.trim().slice(0, 80).replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i")] };
  return filter;
}

router.get("/", async (req, res, next) => {
  try {
    const page = Math.max(1, Math.floor(Number(req.query.page) || 1)); const limit = Math.min(100, Math.max(1, Math.floor(Number(req.query.limit) || 25)));
    const filter = listFilter(req);
    const [items, total] = await Promise.all([Candidate.find(filter).sort({ createdAt: -1 }).skip((page - 1) * limit).limit(limit).lean(), Candidate.countDocuments(filter)]);
    res.json({ items, page, limit, total, pages: Math.ceil(total / limit) });
  } catch (error) { next(error); }
});
router.get("/export.csv", async (req, res, next) => {
  try {
    const rows = await Candidate.find(listFilter(req)).sort({ createdAt: -1 }).limit(50000).lean();
    const keys = ["candidateCode", "fullName", "email", "mobile", "location", "skills", "experienceYears", "currentCompany", "designation", "currentCtc", "expectedCtc", "noticePeriodDays", "source", "status"] as const;
    const cell = (value: unknown) => { let text = Array.isArray(value) ? value.join(" | ") : String(value ?? ""); if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`; return `"${text.replaceAll('"', '""')}"`; };
    const csv = [keys.join(","), ...rows.map((row) => keys.map((key) => cell(row[key])).join(","))].join("\r\n");
    res.setHeader("Content-Type", "text/csv; charset=utf-8"); res.setHeader("Content-Disposition", "attachment; filename=\"recruitbook-candidates.csv\""); res.send(`\uFEFF${csv}`);
  } catch (error) { next(error); }
});
router.post("/", async (req, res, next) => {
  const parsed = bodySchema.safeParse(req.body); if (!parsed.success) { res.status(400).json({ error: { code: "VALIDATION_ERROR", message: parsed.error.issues[0]?.message ?? "Check the candidate details." } }); return; }
  try {
    const data = parsed.data; const dupe = duplicateMatch(data);
    if (dupe) { const existing = await Candidate.findOne({ ...scope(req), ...dupe, status: { $ne: "archived" } }).select("_id fullName email mobile").lean(); if (existing) { res.status(409).json({ error: { code: "DUPLICATE_CANDIDATE", message: "A candidate with this email or mobile already exists.", candidate: existing } }); return; } }
    const created = await Candidate.create({ ...data, email: data.email?.toLowerCase() || undefined, skills: data.skills ?? [], tenantId: req.auth!.tenantId, recruiterId: req.auth!.userId, candidateCode: `CAN-${randomBytes(4).toString("hex").toUpperCase()}` });
    await AuditLog.create({ tenantId: req.auth!.tenantId, actorId: req.auth!.userId, action: "candidate.created", resourceType: "candidate", resourceId: created._id, ip: req.ip });
    res.status(201).json({ item: created });
  } catch (error) { next(error); }
});
router.post("/import", async (req, res, next) => {
  const itemsSchema = z.array(bodySchema).min(1).max(200); const parsed = itemsSchema.safeParse(req.body?.items);
  if (!parsed.success) { res.status(400).json({ error: { code: "VALIDATION_ERROR", message: "Import must contain 1 to 200 valid candidate records." } }); return; }
  try {
    let imported = 0; let duplicates = 0; const errors: { row: number; message: string }[] = [];
    for (const [index, data] of parsed.data.entries()) {
      const dupe = duplicateMatch(data);
      if (dupe && await Candidate.exists({ ...scope(req), ...dupe, status: { $ne: "archived" } })) { duplicates++; continue; }
      try { await Candidate.create({ ...data, email: data.email?.toLowerCase() || undefined, skills: data.skills ?? [], tenantId: req.auth!.tenantId, recruiterId: req.auth!.userId, candidateCode: `CAN-${randomBytes(4).toString("hex").toUpperCase()}` }); imported++; }
      catch { errors.push({ row: index + 1, message: "This row could not be saved." }); }
    }
    if (imported) await AuditLog.create({ tenantId: req.auth!.tenantId, actorId: req.auth!.userId, action: "candidate.imported", resourceType: "candidate", metadata: { imported, duplicates, errors: errors.length }, ip: req.ip });
    res.status(200).json({ imported, duplicates, errors });
  } catch (error) { next(error); }
});
router.patch("/:id", async (req, res, next) => {
  const parsed = bodySchema.partial().safeParse(req.body); if (!parsed.success) { res.status(400).json({ error: { code: "VALIDATION_ERROR", message: parsed.error.issues[0]?.message ?? "Check the candidate details." } }); return; }
  try {
    const update = { ...parsed.data } as Record<string, unknown>; if (update.email) update.email = String(update.email).toLowerCase();
    const item = await Candidate.findOneAndUpdate({ _id: req.params.id, ...scope(req) }, { $set: update }, { new: true, runValidators: true });
    if (!item) { res.status(404).json({ error: { code: "NOT_FOUND", message: "Candidate not found." } }); return; }
    await AuditLog.create({ tenantId: req.auth!.tenantId, actorId: req.auth!.userId, action: "candidate.updated", resourceType: "candidate", resourceId: item._id, ip: req.ip });
    res.json({ item });
  } catch (error) { next(error); }
});
router.delete("/:id", async (req, res, next) => {
  try {
    const item = await Candidate.findOneAndUpdate({ _id: req.params.id, ...scope(req) }, { $set: { status: "archived" } }, { new: true });
    if (!item) { res.status(404).json({ error: { code: "NOT_FOUND", message: "Candidate not found." } }); return; }
    await AuditLog.create({ tenantId: req.auth!.tenantId, actorId: req.auth!.userId, action: "candidate.archived", resourceType: "candidate", resourceId: item._id, ip: req.ip });
    res.status(204).end();
  } catch (error) { next(error); }
});
export default router;
