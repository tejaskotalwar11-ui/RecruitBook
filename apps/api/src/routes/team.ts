import { Router } from "express";
import { createHash, randomBytes } from "node:crypto";
import bcrypt from "bcryptjs";
import { z } from "zod";
import { AuditLog, Membership, User } from "../models";
import { requireAuth } from "../middleware/auth";

const router = Router();
const roles = ["admin", "hr_manager", "team_lead", "recruiter", "finance_manager"] as const;
const inviteSchema = z.object({ name: z.string().trim().min(2).max(120), email: z.string().email().max(254), role: z.enum(roles) });
const digest = (token: string) => createHash("sha256").update(token).digest("hex");
router.get("/invite", async (req, res, next) => {
  const raw = typeof req.query.token === "string" ? req.query.token : "";
  if (!/^[A-Za-z0-9_-]{40,60}$/.test(raw)) { res.status(400).json({ error: { code: "INVALID_INVITE", message: "This invitation link is invalid." } }); return; }
  try {
    const membership = await Membership.findOne({ inviteTokenHash: digest(raw), active: false, inviteExpiresAt: { $gt: new Date() } }).populate("userId", "name email status");
    if (!membership) { res.status(404).json({ error: { code: "INVITE_EXPIRED", message: "This invitation has expired or has already been used." } }); return; }
    const user = membership.userId as unknown as { name: string; email: string };
    res.json({ name: user.name, email: user.email, role: membership.role, expiresAt: membership.inviteExpiresAt });
  } catch (error) { next(error); }
});
router.post("/invite/accept", async (req, res, next) => {
  const parsed = z.object({ token: z.string().min(40).max(60), password: z.string().min(10).max(128) }).safeParse(req.body);
  if (!parsed.success) { res.status(400).json({ error: { code: "VALIDATION_ERROR", message: "Use a password with at least 10 characters." } }); return; }
  try {
    const membership = await Membership.findOne({ inviteTokenHash: digest(parsed.data.token), active: false, inviteExpiresAt: { $gt: new Date() } }).select("+inviteTokenHash");
    if (!membership) { res.status(404).json({ error: { code: "INVITE_EXPIRED", message: "This invitation has expired or has already been used." } }); return; }
    const user = await User.findById(membership.userId).select("+passwordHash status name email");
    if (!user) { res.status(404).json({ error: { code: "USER_NOT_FOUND", message: "The invited account is unavailable." } }); return; }
    if (user.status === "disabled") { res.status(403).json({ error: { code: "USER_DISABLED", message: "This account has been disabled. Contact the workspace owner." } }); return; }
    if (user.status === "pending") { user.passwordHash = await bcrypt.hash(parsed.data.password, 12); user.status = "active"; await user.save(); }
    else if (!(await bcrypt.compare(parsed.data.password, user.passwordHash))) { res.status(401).json({ error: { code: "INVALID_PASSWORD", message: "Enter your existing account password to accept this workspace invitation." } }); return; }
    membership.active = true; membership.inviteTokenHash = undefined; membership.inviteExpiresAt = undefined; await membership.save();
    res.status(200).json({ message: "Invitation accepted. Sign in to continue." });
  } catch (error) { next(error); }
});
router.use(requireAuth);
router.get("/", async (req, res, next) => {
  try {
    const memberships = await Membership.find({ tenantId: req.auth!.tenantId }).populate("userId", "name email status").sort({ createdAt: 1 }).lean();
    res.json({ members: memberships.map((membership) => { const user = membership.userId as unknown as { _id: string; name: string; email: string; status: string } | null; return { id: String(membership._id), userId: user ? String(user._id) : "", name: user?.name ?? "Removed user", email: user?.email ?? "", userStatus: user?.status ?? "disabled", role: membership.role, active: membership.active, inviteExpiresAt: membership.inviteExpiresAt ?? null }; }) });
  } catch (error) { next(error); }
});
router.post("/", async (req, res, next) => {
  if (req.auth!.role !== "owner") { res.status(403).json({ error: { code: "FORBIDDEN", message: "Only an agency owner can invite employees." } }); return; }
  const parsed = inviteSchema.safeParse(req.body); if (!parsed.success) { res.status(400).json({ error: { code: "VALIDATION_ERROR", message: parsed.error.issues[0]?.message ?? "Check the invitation details." } }); return; }
  try {
    const email = parsed.data.email.toLowerCase(); let user = await User.findOne({ email });
    if (!user) user = await User.create({ email, name: parsed.data.name, passwordHash: await bcrypt.hash(randomBytes(40).toString("hex"), 12), status: "pending" });
    const existing = await Membership.findOne({ tenantId: req.auth!.tenantId, userId: user._id });
    if (existing?.active) { res.status(409).json({ error: { code: "ALREADY_MEMBER", message: "This person is already an active team member." } }); return; }
    const token = randomBytes(32).toString("base64url"); const expires = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);
    if (existing) { existing.role = parsed.data.role; existing.inviteTokenHash = digest(token); existing.inviteExpiresAt = expires; await existing.save(); }
    else await Membership.create({ tenantId: req.auth!.tenantId, userId: user._id, role: parsed.data.role, active: false, inviteTokenHash: digest(token), inviteExpiresAt: expires });
    await AuditLog.create({ tenantId: req.auth!.tenantId, actorId: req.auth!.userId, action: "team.member.invited", resourceType: "membership", resourceId: existing?._id, metadata: { role: parsed.data.role }, ip: req.ip });
    res.status(201).json({ inviteUrl: `${process.env.WEB_ORIGIN || "http://localhost:3000"}/accept-invite?token=${token}`, expiresAt: expires });
  } catch (error) { next(error); }
});
router.patch("/:id", async (req, res, next) => {
  if (req.auth!.role !== "owner") { res.status(403).json({ error: { code: "FORBIDDEN", message: "Only an agency owner can change employee roles." } }); return; }
  const parsed = z.object({ role: z.enum(roles) }).safeParse(req.body); if (!parsed.success) { res.status(400).json({ error: { code: "VALIDATION_ERROR", message: "Choose an available agency role." } }); return; }
  try {
    const member = await Membership.findOne({ _id: req.params.id, tenantId: req.auth!.tenantId });
    if (!member) { res.status(404).json({ error: { code: "NOT_FOUND", message: "Team member not found." } }); return; }
    member.role = parsed.data.role; await member.save();
    await AuditLog.create({ tenantId: req.auth!.tenantId, actorId: req.auth!.userId, action: "team.member.role_changed", resourceType: "membership", resourceId: member._id, metadata: { role: parsed.data.role }, ip: req.ip });
    res.json({ id: String(member._id), role: member.role });
  } catch (error) { next(error); }
});
router.delete("/:id", async (req, res, next) => {
  if (req.auth!.role !== "owner") { res.status(403).json({ error: { code: "FORBIDDEN", message: "Only an agency owner can revoke employee access." } }); return; }
  try {
    const member = await Membership.findOne({ _id: req.params.id, tenantId: req.auth!.tenantId });
    if (!member) { res.status(404).json({ error: { code: "NOT_FOUND", message: "Team member not found." } }); return; }
    if (member.role === "owner" && member.active && await Membership.countDocuments({ tenantId: req.auth!.tenantId, role: "owner", active: true }) <= 1) { res.status(409).json({ error: { code: "LAST_OWNER", message: "An organization must keep at least one active owner." } }); return; }
    member.active = false; member.inviteTokenHash = undefined; member.inviteExpiresAt = undefined; await member.save();
    await AuditLog.create({ tenantId: req.auth!.tenantId, actorId: req.auth!.userId, action: "team.member.deactivated", resourceType: "membership", resourceId: member._id, ip: req.ip });
    res.status(204).end();
  } catch (error) { next(error); }
});
export default router;
