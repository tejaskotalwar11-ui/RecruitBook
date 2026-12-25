# RecruitBook

**Manage Hiring. Simplify Recruitment.** RecruitBook is a multi-tenant recruitment operations platform. This repository establishes the Phase 1 foundation with a Next.js workspace, Express API, shared domain types, tenant-aware Mongoose models, and a polished dashboard shell.

## Requirements

- Node.js 20+
- npm 10+
- MongoDB 7+ (local or Atlas)

## Run locally

1. Copy `.env.example` to `.env`, set a unique `JWT_ACCESS_SECRET` and your MongoDB URI, then generate an integration encryption key with `node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"` and put its 64 hex characters in `INTEGRATION_ENCRYPTION_KEY`.
2. Install dependencies with `npm install`.
3. Start the web and API workspaces in development with `npm run dev`.
4. Open `http://localhost:3000`; API health is at `http://localhost:4000/api/health`.

For production mode, build first with `npm run build`, then run both production servers with `npm start`. The `start` command requires the environment setup above and a reachable MongoDB instance.

Candidate management has tenant-scoped create, edit, archive, search, filtering, pagination, CSV import, and CSV export. Interview scheduling supports candidate/interviewer assignment, time and meeting details, status transitions, rescheduling, and feedback. Settings supports organization profile edits, employee invitations and access revocation, encrypted provider credential storage, and plan/billing profile selection. Create an owner workspace at `/register`, then manage records in the app. Team invites are secure links that the owner shares manually because email delivery is not configured. Provider credentials are encrypted at rest, but live connection tests and service handlers are not yet available. Billing profile and plan selection save as checkout pending; Razorpay checkout and payment webhooks are not connected, so no payment occurs. Authentication currently uses an eight-hour HTTP-only signed session cookie; email verification, refresh-token rotation, password recovery, and 2FA still need implementation before commercial launch. Never expose the API signing secret to the web client.

## Workspaces

- `apps/web`: Next.js 14, TypeScript, Tailwind, React Hook Form, Zod and Lucide.
- `apps/api`: Express, TypeScript, Mongoose, validation, secure cookie/CORS defaults, tenant context middleware, team invitations, integration secret encryption, and billing profile routes.
- `packages/shared`: shared domain types and permission vocabulary.

## Security architecture

All tenant-owned schemas require `tenantId`. Authenticated tenant context belongs to the API session, never a request body or query parameter. Candidate, organization, team, integration, and billing routes check session membership and role before access. This development foundation still needs email verification, refresh rotation, external provider handlers, billing checkout/webhook verification, and broader permission matrix tests before commercial use. Set production cookie security, HTTPS, database backups, file scanning, and secrets management before deployment.

## Next implementation slices

1. Email verification, refresh rotation, password recovery, 2FA and session management.
2. Dynamic custom roles and a complete permission matrix.
3. Tenant-scoped client, requirement and submission CRUD with pagination and duplicate checks.
4. Screening forms, tasks, reports and portal access.
5. Live provider handlers, Razorpay checkout and verified billing webhooks.

Use `npm run typecheck` and `npm run build` to check the workspaces.
