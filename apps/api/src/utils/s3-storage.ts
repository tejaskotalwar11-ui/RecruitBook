import { DeleteObjectCommand, GetObjectCommand, PutObjectCommand, S3Client } from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import { IntegrationConfig } from "../models";
import { decryptIntegrationCredentials, integrationEncryptionKey } from "./integration-crypto";

type S3Credentials = { region: string; bucket: string; accessKeyId: string; secretAccessKey: string };
async function getStorage(tenantId: string) {
  const config = await IntegrationConfig.findOne({ tenantId, provider: "aws_s3" }).select("+encryptedCredentials");
  const key = integrationEncryptionKey();
  if (!config || !key) return null;
  const credentials = decryptIntegrationCredentials<S3Credentials>(config.encryptedCredentials, key);
  return { credentials, client: new S3Client({ region: credentials.region, credentials: { accessKeyId: credentials.accessKeyId, secretAccessKey: credentials.secretAccessKey } }) };
}
export async function s3StorageConfigured(tenantId: string) { return Boolean(await getStorage(tenantId)); }
export async function uploadResume(tenantId: string, objectKey: string, body: Buffer, contentType: string) {
  const storage = await getStorage(tenantId); if (!storage) throw new Error("Resume storage is not configured for this workspace.");
  await storage.client.send(new PutObjectCommand({ Bucket: storage.credentials.bucket, Key: objectKey, Body: body, ContentType: contentType, ServerSideEncryption: "AES256", Metadata: { tenant: tenantId } }));
}
export async function signedResumeUrl(tenantId: string, objectKey: string, downloadName: string) {
  const storage = await getStorage(tenantId); if (!storage) throw new Error("Resume storage is not configured for this workspace.");
  return getSignedUrl(storage.client, new GetObjectCommand({ Bucket: storage.credentials.bucket, Key: objectKey, ResponseContentDisposition: `attachment; filename="${downloadName.replace(/["\r\n]/g, "_")}"` }), { expiresIn: 300 });
}
export async function deleteResume(tenantId: string, objectKey: string) {
  const storage = await getStorage(tenantId); if (!storage) return;
  await storage.client.send(new DeleteObjectCommand({ Bucket: storage.credentials.bucket, Key: objectKey }));
}
