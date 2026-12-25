import { Router } from "express";
import { z } from "zod";
import { AuditLog, IntegrationConfig } from "../models";
import { requireAuth } from "../middleware/auth";
import { encryptIntegrationCredentials, integrationEncryptionKey } from "../utils/integration-crypto";

const router = Router();
const fields = {
  resend: z.object({ apiKey: z.string().trim().min(10).max(500) }),
  google_calendar: z.object({ clientId: z.string().trim().min(5).max(500), clientSecret: z.string().trim().min(5).max(500), redirectUri: z.string().url().max(500) }),
  aws_s3: z.object({ region: z.string().trim().min(2).max(80), bucket: z.string().trim().min(3).max(180), accessKeyId: z.string().trim().min(8).max(300), secretAccessKey: z.string().trim().min(8).max(500) }),
  whatsapp: z.object({ phoneNumberId: z.string().trim().min(3).max(100), businessAccountId: z.string().trim().min(3).max(100), accessToken: z.string().trim().min(10).max(2000), verifyToken: z.string().trim().min(8).max(200) }),
} as const;
router.use(requireAuth);
router.get("/", async (req, res, next) => {
  try { const configs = await IntegrationConfig.find({ tenantId: req.auth!.tenantId }).select("provider updatedAt").lean(); const providers = ["resend", "google_calendar", "aws_s3", "whatsapp"]; res.json({ encryptionReady: Boolean(integrationEncryptionKey()), integrations: providers.map((provider) => { const config = configs.find((item) => item.provider === provider); return { provider, configured: Boolean(config), updatedAt: config?.updatedAt ?? null, connectionStatus: config ? "credentials_saved" : "not_configured" }; }) }); }
  catch (error) { next(error); }
});
router.put("/:provider", async (req, res, next) => {
  if (req.auth!.role !== "owner") { res.status(403).json({ error: { code: "FORBIDDEN", message: "Only an agency owner can configure integrations." } }); return; }
  const provider = req.params.provider as keyof typeof fields; if (!(provider in fields)) { res.status(404).json({ error: { code: "UNKNOWN_PROVIDER", message: "Integration provider not found." } }); return; }
  const parsed = fields[provider].safeParse(req.body); if (!parsed.success) { res.status(400).json({ error: { code: "VALIDATION_ERROR", message: parsed.error.issues[0]?.message ?? "Check integration details." } }); return; }
  const key = integrationEncryptionKey(); if (!key) { res.status(503).json({ error: { code: "ENCRYPTION_NOT_CONFIGURED", message: "Set INTEGRATION_ENCRYPTION_KEY to a 64 character hexadecimal key before saving provider credentials." } }); return; }
  try {
    const encryptedCredentials = encryptIntegrationCredentials(parsed.data, key);
    const config = await IntegrationConfig.findOneAndUpdate({ tenantId: req.auth!.tenantId, provider }, { $set: { encryptedCredentials, configuredBy: req.auth!.userId } }, { upsert: true, new: true, runValidators: true });
    await AuditLog.create({ tenantId: req.auth!.tenantId, actorId: req.auth!.userId, action: "integration.configured", resourceType: "integration", resourceId: config._id, metadata: { provider }, ip: req.ip });
    res.status(200).json({ provider, configured: true, connectionStatus: "credentials_saved", connectionTested: false, updatedAt: config.updatedAt });
  } catch (error) { next(error); }
});
router.delete("/:provider", async (req, res, next) => {
  if (req.auth!.role !== "owner") { res.status(403).json({ error: { code: "FORBIDDEN", message: "Only an agency owner can remove integrations." } }); return; }
  try { const config = await IntegrationConfig.findOneAndDelete({ tenantId: req.auth!.tenantId, provider: req.params.provider }); if (!config) { res.status(404).json({ error: { code: "NOT_FOUND", message: "Integration configuration not found." } }); return; } await AuditLog.create({ tenantId: req.auth!.tenantId, actorId: req.auth!.userId, action: "integration.removed", resourceType: "integration", resourceId: config._id, metadata: { provider: config.provider }, ip: req.ip }); res.status(204).end(); }
  catch (error) { next(error); }
});
export default router;

