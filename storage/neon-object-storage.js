import crypto from 'node:crypto';
import {
  S3Client, PutObjectCommand, GetObjectCommand, DeleteObjectCommand
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';

const BUCKET = process.env.AUREX_DOCUMENTS_BUCKET || 'aurex-documents';

export function isDocumentStorageConfigured(env=process.env) {
  return Boolean(env.AWS_ENDPOINT_URL_S3 && env.AWS_REGION &&
    env.AWS_ACCESS_KEY_ID && env.AWS_SECRET_ACCESS_KEY);
}

export function createDocumentStorage({
  env=process.env,
  S3ClientClass=S3Client,
  bucket=BUCKET
}={}) {
  if (!isDocumentStorageConfigured(env)) {
    throw new Error('Neon Object Storage is not configured. Set AWS_ENDPOINT_URL_S3, AWS_REGION, AWS_ACCESS_KEY_ID and AWS_SECRET_ACCESS_KEY.');
  }
  const client = new S3ClientClass({
    endpoint: env.AWS_ENDPOINT_URL_S3,
    region: env.AWS_REGION,
    forcePathStyle: true,
    credentials: {
      accessKeyId: env.AWS_ACCESS_KEY_ID,
      secretAccessKey: env.AWS_SECRET_ACCESS_KEY
    }
  });
  const keyFor = (companyId,documentId) => {
    const tenant=String(companyId||'').replace(/[^a-zA-Z0-9_-]/g,'_').slice(0,120);
    const id=String(documentId||'');
    if(!tenant||!/^[a-f0-9-]{16,64}$/i.test(id)) throw new Error('Invalid document storage identity.');
    return 'companies/'+tenant+'/documents/'+id;
  };
  return {
    bucket,
    async upload({companyId,documentId,fileName,mimeType,bytes}) {
      if(!Buffer.isBuffer(bytes)||bytes.length===0) throw new Error('Document bytes are required.');
      const key=keyFor(companyId,documentId);
      await client.send(new PutObjectCommand({
        Bucket:bucket,Key:key,Body:bytes,ContentType:String(mimeType||'application/octet-stream'),
        Metadata:{originalname:crypto.createHash('sha256').update(String(fileName||'document')).digest('hex')}
      }));
      return {provider:'neon-object-storage',bucket,key};
    },
    async download(key) {
      const response=await client.send(new GetObjectCommand({Bucket:bucket,Key:key}));
      if(!response.Body) throw new Error('Stored document has no content.');
      return Buffer.from(await response.Body.transformToByteArray());
    },
    async remove(key) {
      await client.send(new DeleteObjectCommand({Bucket:bucket,Key:key}));
    },
    async signedDownloadUrl(key,{expiresIn=300}={}) {
      const safeExpiry=Math.max(60,Math.min(3600,Number(expiresIn)||300));
      return getSignedUrl(client,new GetObjectCommand({Bucket:bucket,Key:key}),{expiresIn:safeExpiry});
    },
    close() { client.destroy(); }
  };
}
