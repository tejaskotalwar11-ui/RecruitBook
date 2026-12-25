import { Router } from "express";
import { randomBytes } from "node:crypto";
import bcrypt from "bcryptjs";
import { z } from "zod";
import { Membership, Organization, User } from "../models";
import { issueSession, requireAuth } from "../middleware/auth";

const router = Router();
const registration = z.object({ organizationName: z.string().trim().min(2).max(120), name: z.string().trim().min(2).max(120), email: z.string().email().max(254), password: z.string().min(10).max(128) });
const login = z.object({ email: z.string().email(), password: z.string().min(1).max(128) });
router.post("/register", async (req, res, next) => {
  const parsed = registration.safeParse(req.body); if (!parsed.success) { res.status(400).json({ error: { code: "VALIDATION_ERROR", message: parsed.error.issues[0]?.message ?? "Check the submitted fields." } }); return; }
  try {
    const email = parsed.data.email.toLowerCase();
    if (await User.exists({ email })) { res.status(409).json({ error: { code: "EMAIL_EXISTS", message: "An account with this email already exists." } }); return; }
    const passwordHash = await bcrypt.hash(parsed.data.password, 12);
    const slug = `${parsed.data.organizationName.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 48) || "agency"}-${randomBytes(3).toString("hex")}`;
    const organization = await Organization.create({ name: parsed.data.organizationName, slug, status: "trial" });
    let userId: string | null = null;
    try {
      const user = await User.create({ email, name: parsed.data.name, passwordHash, status: "active" }); userId = String(user._id);
      await Membership.create({ tenantId: organization._id, userId: user._id, role: "owner", active: true });
      issueSession(res, { sub: String(user._id), tenant: String(organization._id) }, process.env.JWT_ACCESS_SECRET!);
      res.status(201).json({ user: { name: user.name, email: user.email, role: "owner" }, organization: { name: organization.name } });
    } catch (error) { if (userId) await User.deleteOne({ _id: userId }); await Organization.deleteOne({ _id: organization._id }); throw error; }
  } catch (error) { next(error); }
});
router.post("/login", async (req, res, next) => {
  const parsed = login.safeParse(req.body); if (!parsed.success) { res.status(400).json({ error: { code: "VALIDATION_ERROR", message: "Enter a valid email and password." } }); return; }
  try {
    const user = await User.findOne({ email: parsed.data.email.toLowerCase() }).select("+passwordHash name email status");
    if (!user || user.status !== "active" || !(await bcrypt.compare(parsed.data.password, user.passwordHash))) { res.status(401).json({ error: { code: "INVALID_CREDENTIALS", message: "Email or password is incorrect." } }); return; }
    const membership = await Membership.findOne({ userId: user._id, active: true }).sort({ createdAt: 1 });
    if (!membership) { res.status(403).json({ error: { code: "NO_WORKSPACE", message: "No active workspace is linked to this account." } }); return; }
    issueSession(res, { sub: String(user._id), tenant: String(membership.tenantId) }, process.env.JWT_ACCESS_SECRET!);
    res.json({ user: { name: user.name, email: user.email, role: membership.role } });
  } catch (error) { next(error); }
});
router.post("/logout", (_req, res) => { res.clearCookie("rb_session", { httpOnly: true, secure: process.env.COOKIE_SECURE === "true", sameSite: "lax", path: "/" }); res.status(204).end(); });
router.get("/me", requireAuth, (req, res) => res.json({ user: req.auth }));
export default router;
