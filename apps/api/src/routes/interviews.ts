import { Router } from "express";
import mongoose from "mongoose";
import { z } from "zod";
import { AuditLog, Candidate, Interview, Membership } from "../models";
import { requireAuth } from "../middleware/auth";

const router = Router();
const allowedRoles = ["owner", "admin", "hr_manager", "team_lead", "recruiter"];
const statuses = ["scheduled", "confirmed", "completed", "rescheduled", "cancelled", "no_show"] as const;
const createSchema = z.object({ candidateId: z.string().refine((value) => mongoose.isValidObjectId(value), "Choose a valid candidate."), requirementTitle: z.string().trim().min(2).max(160), round: z.string().trim().min(2).max(100), scheduledAt: z.string().datetime(), durationMinutes: z.coerce.number().int().min(15).max(480).default(60), interviewerId: z.string().refine((value) => mongoose.isValidObjectId(value), "Choose a valid interviewer."), meetingUrl: z.union([z.string().url().max(1000), z.literal("")]).optional(), location: z.string().trim().max(200).optional(), notes: z.string().trim().max(3000).optional() });
const updateSchema = z.object({ status: z.enum(statuses).optional(), scheduledAt: z.string().datetime().optional(), durationMinutes: z.coerce.number().int().min(15).max(480).optional(), feedback: z.string().trim().max(5000).optional(), note: z.string().trim().max(1000).optional() }).refine((value) => value.status || value.feedback !== undefined || value.scheduledAt, "Provide an interview update.");
router.use(requireAuth, (req, res, next) => { if (!allowedRoles.includes(req.auth!.role)) { res.status(403).json({ error: { code: "FORBIDDEN", message: "You do not have permission to manage interviews." } }); return; } next(); });
function scope(req: import("express").Request) { return { tenantId: req.auth!.tenantId, ...(["recruiter", "team_lead"].includes(req.auth!.role) ? { $or: [{ interviewerId: req.auth!.userId }, { createdById: req.auth!.userId }] } : {}) }; }
const transitions: Record<string, string[]> = { scheduled: ["confirmed", "rescheduled", "cancelled"], confirmed: ["completed", "rescheduled", "cancelled", "no_show"], rescheduled: ["confirmed", "cancelled"], completed: [], cancelled: [], no_show: [] };

router.get("/", async (req, res, next) => {
  try {
    const page = Math.max(1, Math.floor(Number(req.query.page) || 1)); const limit = Math.min(100, Math.max(1, Math.floor(Number(req.query.limit) || 25)));
    const filter: Record<string, unknown> = { ...scope(req) };
    if (typeof req.query.status === "string" && statuses.includes(req.query.status as typeof statuses[number])) filter.status = req.query.status;
    if (typeof req.query.from === "string" || typeof req.query.to === "string") { const scheduledAt: Record<string, Date> = {}; if (typeof req.query.from === "string" && !Number.isNaN(Date.parse(req.query.from))) scheduledAt.$gte = new Date(req.query.from); if (typeof req.query.to === "string" && !Number.isNaN(Date.parse(req.query.to))) scheduledAt.$lte = new Date(req.query.to); if (Object.keys(scheduledAt).length) filter.scheduledAt = scheduledAt; }
    const q = typeof req.query.q === "string" ? req.query.q.trim().slice(0, 120) : ""; if (q) filter.requirementTitle = new RegExp(q.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i");
    const [items, total] = await Promise.all([Interview.find(filter).sort({ scheduledAt: 1 }).skip((page - 1) * limit).limit(limit).populate("candidateId", "fullName email mobile location skills").populate("interviewerId", "name email").lean(), Interview.countDocuments(filter)]);
    res.json({ items, page, limit, total, pages: Math.ceil(total / limit) });
  } catch (error) { next(error); }
});
router.post("/", async (req, res, next) => {
  const parsed = createSchema.safeParse(req.body); if (!parsed.success) { res.status(400).json({ error: { code: "VALIDATION_ERROR", message: parsed.error.issues[0]?.message ?? "Check the interview details." } }); return; }
  try {
    const candidateFilter: Record<string, unknown> = { _id: parsed.data.candidateId, tenantId: req.auth!.tenantId, status: { $ne: "archived" } }; if (["recruiter", "team_lead"].includes(req.auth!.role)) candidateFilter.recruiterId = req.auth!.userId;
    const candidate = await Candidate.findOne(candidateFilter).select("_id"); if (!candidate) { res.status(404).json({ error: { code: "CANDIDATE_NOT_FOUND", message: "Candidate not found or not assigned to you." } }); return; }
    const interviewer = await Membership.exists({ tenantId: req.auth!.tenantId, userId: parsed.data.interviewerId, active: true }); if (!interviewer) { res.status(400).json({ error: { code: "INVALID_INTERVIEWER", message: "Choose an active employee from your workspace." } }); return; }
    const created = await Interview.create({ ...parsed.data, candidateId: candidate._id, interviewerId: parsed.data.interviewerId, tenantId: req.auth!.tenantId, createdById: req.auth!.userId, status: "scheduled", events: [{ status: "scheduled", actorId: req.auth!.userId, at: new Date() }] });
    await AuditLog.create({ tenantId: req.auth!.tenantId, actorId: req.auth!.userId, action: "interview.scheduled", resourceType: "interview", resourceId: created._id, ip: req.ip });
    const item = await Interview.findById(created._id).populate("candidateId", "fullName email mobile location skills").populate("interviewerId", "name email").lean(); res.status(201).json({ item });
  } catch (error) { next(error); }
});
router.patch("/:id", async (req, res, next) => {
  const parsed = updateSchema.safeParse(req.body); if (!parsed.success) { res.status(400).json({ error: { code: "VALIDATION_ERROR", message: parsed.error.issues[0]?.message ?? "Check the interview update." } }); return; }
  try {
    const interview = await Interview.findOne({ _id: req.params.id, ...scope(req) }); if (!interview) { res.status(404).json({ error: { code: "NOT_FOUND", message: "Interview not found." } }); return; }
    if (parsed.data.status && parsed.data.status !== interview.status && !transitions[interview.status]?.includes(parsed.data.status)) { res.status(409).json({ error: { code: "INVALID_TRANSITION", message: `An interview cannot move from ${interview.status.replaceAll("_", " ")} to ${parsed.data.status.replaceAll("_", " ")}.` } }); return; }
    if (parsed.data.scheduledAt && parsed.data.status !== "rescheduled") { res.status(400).json({ error: { code: "RESCHEDULE_STATUS_REQUIRED", message: "Set the status to rescheduled when changing the interview time." } }); return; }
    if (parsed.data.feedback !== undefined && interview.status !== "completed" && parsed.data.status !== "completed") { res.status(409).json({ error: { code: "INTERVIEW_NOT_COMPLETED", message: "Mark the interview completed before recording final feedback." } }); return; }
    if (parsed.data.status) { interview.status = parsed.data.status; interview.events.push({ status: parsed.data.status, actorId: new mongoose.Types.ObjectId(req.auth!.userId), at: new Date(), note: parsed.data.note }); }
    if (parsed.data.scheduledAt) interview.scheduledAt = new Date(parsed.data.scheduledAt);
    if (parsed.data.durationMinutes) interview.durationMinutes = parsed.data.durationMinutes;
    if (parsed.data.feedback !== undefined) interview.feedback = parsed.data.feedback;
    await interview.save();
    await AuditLog.create({ tenantId: req.auth!.tenantId, actorId: req.auth!.userId, action: parsed.data.status ? "interview.status_changed" : "interview.feedback_updated", resourceType: "interview", resourceId: interview._id, metadata: parsed.data.status ? { status: parsed.data.status } : {}, ip: req.ip });
    const item = await Interview.findById(interview._id).populate("candidateId", "fullName email mobile location skills").populate("interviewerId", "name email").lean(); res.json({ item });
  } catch (error) { next(error); }
});
export default router;
