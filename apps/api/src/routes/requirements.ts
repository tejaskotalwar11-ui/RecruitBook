import { Router } from "express";
import { z } from "zod";
import { AuditLog, Requirement } from "../models";
import { requireAuth } from "../middleware/auth";

const router = Router(); const roles = ["owner", "admin", "hr_manager", "team_lead", "recruiter"];
router.use(requireAuth, (req, res, next) => { if (!roles.includes(req.auth!.role)) { res.status(403).json({ error: { code: "FORBIDDEN", message: "You do not have permission to manage requirements." } }); return; } next(); });
router.get("/", async (req, res, next) => {
  try { const filter: Record<string, unknown> = { tenantId: req.auth!.tenantId, status: { $in: ["open", "in_progress", "on_hold"] } }; if (["recruiter", "team_lead"].includes(req.auth!.role)) filter.recruiterIds = req.auth!.userId; const items = await Requirement.find(filter).select("title clientName status createdAt").sort({ createdAt: -1 }).limit(200).lean(); res.json({ items }); }
  catch (error) { next(error); }
});
router.post("/", async (req, res, next) => {
  const parsed = z.object({ title: z.string().trim().min(2).max(160), clientName: z.string().trim().max(160).optional() }).safeParse(req.body); if (!parsed.success) { res.status(400).json({ error: { code: "VALIDATION_ERROR", message: parsed.error.issues[0]?.message ?? "Enter a job title." } }); return; }
  try { const item = await Requirement.create({ tenantId: req.auth!.tenantId, title: parsed.data.title, clientName: parsed.data.clientName, status: "open", recruiterIds: [req.auth!.userId], vacancies: 1 }); await AuditLog.create({ tenantId: req.auth!.tenantId, actorId: req.auth!.userId, action: "requirement.created", resourceType: "requirement", resourceId: item._id, ip: req.ip }); res.status(201).json({ item }); }
  catch (error) { next(error); }
});
export default router;
