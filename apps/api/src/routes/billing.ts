import { Router } from "express";
import { z } from "zod";
import { AuditLog, Subscription } from "../models";
import { requireAuth } from "../middleware/auth";

const router = Router();
const updateSchema = z.object({ plan: z.enum(["starter", "professional", "business", "enterprise"]), billingCycle: z.enum(["monthly", "annual"]), billingName: z.string().trim().min(2).max(160), billingEmail: z.string().email().max(254), billingAddress: z.string().trim().min(5).max(500), gstin: z.string().trim().toUpperCase().max(15).optional() });
router.use(requireAuth);
router.get("/", async (req, res, next) => {
  try { const subscription = await Subscription.findOne({ tenantId: req.auth!.tenantId }).lean(); res.json({ subscription: subscription ?? null, paymentProvider: "not_configured", checkoutAvailable: false }); }
  catch (error) { next(error); }
});
router.put("/", async (req, res, next) => {
  if (req.auth!.role !== "owner") { res.status(403).json({ error: { code: "FORBIDDEN", message: "Only an agency owner can change billing details." } }); return; }
  const parsed = updateSchema.safeParse(req.body); if (!parsed.success) { res.status(400).json({ error: { code: "VALIDATION_ERROR", message: parsed.error.issues[0]?.message ?? "Check billing details." } }); return; }
  try {
    const current = await Subscription.findOne({ tenantId: req.auth!.tenantId }).lean();
    const samePlan = current?.plan === parsed.data.plan && current.billingCycle === parsed.data.billingCycle;
    const status = samePlan && current?.status === "active" ? "active" : "checkout_pending";
    const subscription = await Subscription.findOneAndUpdate({ tenantId: req.auth!.tenantId }, { $set: { ...parsed.data, billingEmail: parsed.data.billingEmail.toLowerCase(), status, selectedAt: new Date() }, $setOnInsert: { tenantId: req.auth!.tenantId } }, { upsert: true, new: true, runValidators: true });
    await AuditLog.create({ tenantId: req.auth!.tenantId, actorId: req.auth!.userId, action: "billing.plan_selected", resourceType: "subscription", resourceId: subscription._id, metadata: { plan: subscription.plan, billingCycle: subscription.billingCycle, status }, ip: req.ip });
    res.json({ subscription, paymentProvider: "not_configured", checkoutAvailable: false });
  } catch (error) { next(error); }
});
export default router;
