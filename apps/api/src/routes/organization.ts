import { Router } from "express";
import { z } from "zod";
import { AuditLog, Organization } from "../models";
import { requireAuth } from "../middleware/auth";

const router = Router();
const profile = z.object({ name: z.string().trim().min(2).max(120), industry: z.string().trim().max(120).optional(), website: z.union([z.string().url().max(200), z.literal("")]).optional(), phone: z.string().trim().max(30).optional(), location: z.string().trim().max(160).optional(), timezone: z.string().trim().min(1).max(80), gstin: z.string().trim().toUpperCase().max(15).optional() });
router.use(requireAuth);
router.get("/", async (req, res, next) => {
  try {
    const organization = await Organization.findById(req.auth!.tenantId).select("name slug status industry website phone location timezone gstin createdAt").lean();
    if (!organization) { res.status(404).json({ error: { code: "WORKSPACE_NOT_FOUND", message: "Workspace not found." } }); return; }
    res.json({ organization });
  } catch (error) { next(error); }
});
router.patch("/", async (req, res, next) => {
  if (req.auth!.role !== "owner") { res.status(403).json({ error: { code: "FORBIDDEN", message: "Only an agency owner can update organization settings." } }); return; }
  const parsed = profile.safeParse(req.body); if (!parsed.success) { res.status(400).json({ error: { code: "VALIDATION_ERROR", message: parsed.error.issues[0]?.message ?? "Check the organization details." } }); return; }
  try {
    const organization = await Organization.findByIdAndUpdate(req.auth!.tenantId, { $set: { ...parsed.data, industry: parsed.data.industry || undefined, website: parsed.data.website || undefined, phone: parsed.data.phone || undefined, location: parsed.data.location || undefined, gstin: parsed.data.gstin || undefined } }, { new: true, runValidators: true }).select("name slug status industry website phone location timezone gstin createdAt");
    if (!organization) { res.status(404).json({ error: { code: "WORKSPACE_NOT_FOUND", message: "Workspace not found." } }); return; }
    await AuditLog.create({ tenantId: req.auth!.tenantId, actorId: req.auth!.userId, action: "organization.profile.updated", resourceType: "organization", resourceId: organization._id, metadata: { changedFields: Object.keys(parsed.data) }, ip: req.ip });
    res.json({ organization });
  } catch (error) { next(error); }
});
export default router;
