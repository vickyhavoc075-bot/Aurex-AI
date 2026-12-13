import test from 'node:test';
import assert from 'node:assert/strict';
import { createDocumentStorage, isDocumentStorageConfigured } from '../storage/neon-object-storage.js';

class FakeS3Client {
  static instances=[];
  constructor(config) { this.config=config; this.commands=[]; FakeS3Client.instances.push(this); }
  async send(command) {
    this.commands.push(command);
    if (command.constructor.name === 'GetObjectCommand') {
      return { Body: { transformToByteArray: async () => new Uint8Array([1,2,3]) } };
    }
    return {};
  }
  destroy() {}
}

const env = {
  AWS_ENDPOINT_URL_S3:'https://example.storage.neon.tech',
  AWS_REGION:'ap-southeast-1',
  AWS_ACCESS_KEY_ID:'test-access',
  AWS_SECRET_ACCESS_KEY:'test-secret'
};

test('Neon document storage requires all branch credentials', () => {
  assert.equal(isDocumentStorageConfigured({}), false);
  assert.equal(isDocumentStorageConfigured(env), true);
  assert.throws(() => createDocumentStorage({ env:{}, S3ClientClass:FakeS3Client }), /not configured/);
});

test('Neon document storage uploads, downloads and deletes private tenant-scoped objects', async () => {
  const storage=createDocumentStorage({env,S3ClientClass:FakeS3Client,bucket:'aurex-documents'});
  const saved=await storage.upload({
    companyId:'company-1',documentId:'123e4567-e89b-12d3-a456-426614174000',
    fileName:'invoice.pdf',mimeType:'application/pdf',bytes:Buffer.from([1,2,3])
  });
  assert.equal(saved.provider,'neon-object-storage');
  assert.equal(saved.bucket,'aurex-documents');
  assert.match(saved.key,/^companies\/company-1\/documents\//);
  assert.deepEqual(await storage.download(saved.key),Buffer.from([1,2,3]));
  await storage.remove(saved.key);
  const client=FakeS3Client.instances.at(-1);
  assert.equal(client.config.forcePathStyle,true);
  assert.equal(client.config.region,'ap-southeast-1');
  assert.deepEqual(client.commands.map(command=>command.constructor.name),['PutObjectCommand','GetObjectCommand','DeleteObjectCommand']);
  storage.close();
});
