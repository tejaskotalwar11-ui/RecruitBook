import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { buildPublicCandidateFilter, formTenantFilter, publicTokenDigest, responseTenantFilter, validateAnswers } from "./validation";

test("tenant filters always require the authenticated tenant and form", () => {
  assert.deepEqual(formTenantFilter("tenant-a", "form-1"), { tenantId: "tenant-a", _id: "form-1" });
  assert.deepEqual(responseTenantFilter("tenant-a", "form-1", "response-1"), { tenantId: "tenant-a", formId: "form-1", _id: "response-1" });
});
test("public tokens reject malformed values before lookup", () => {
  assert.equal(publicTokenDigest("a".repeat(43)), createHash("sha256").update("a".repeat(43)).digest("hex"));
  assert.equal(publicTokenDigest("short"), null);
  assert.equal(publicTokenDigest("x".repeat(43) + "/"), null);
});
test("required questions and allowed choices are checked on the server", () => {
  const questions = [{ key: "skill", label: "Primary skill", type: "dropdown" as const, required: true, options: ["React", "Node"], order: 0 }];
  assert.equal(validateAnswers(questions, {}, new Set()).error, "Primary skill is required.");
  assert.equal(validateAnswers(questions, { skill: "Rails" }, new Set()).error, "Choose a valid answer for Primary skill.");
  assert.deepEqual(validateAnswers(questions, { skill: "React" }, new Set()).answers?.[0]?.value, "React");
});
test("file questions require an uploaded file and checkbox values must be allowed", () => {
  const questions = [{ key: "resume", label: "Resume", type: "file" as const, required: true, options: [], order: 0 }, { key: "areas", label: "Areas", type: "checkbox" as const, required: true, options: ["Frontend", "Backend"], order: 1 }];
  assert.equal(validateAnswers(questions, { areas: ["Frontend"] }, new Set()).error, "Resume is required.");
  assert.equal(validateAnswers(questions, { areas: ["Other"] }, new Set(["resume"])).error, "Choose valid options for Areas.");
  assert.equal(validateAnswers(questions, { areas: ["Backend"] }, new Set(["resume"])).answers?.length, 2);
});
test("public candidate duplicate lookup always includes tenantId", () => {
  assert.deepEqual(buildPublicCandidateFilter("tenant-a", "A@Example.com", "+15551234"), { tenantId: "tenant-a", status: { $ne: "archived" }, $or: [{ email: "a@example.com" }, { mobile: "+15551234" }] });
});
