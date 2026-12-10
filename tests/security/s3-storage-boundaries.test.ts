import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { S3Client } from '@aws-sdk/client-s3';
import { S3StorageStrategy, clearS3ClientCache } from '@/server/storage/s3-storage';
import { StorageTypeEnum } from '@/server/enums/storage-enum';
import { type Storage } from '@/server/entity/storage';

const env = process.env as Record<string, string | undefined>;
const ORIGINAL_NODE_ENV = env.NODE_ENV;

const baseStorage = {
  storageId: 's3-boundary-1',
  name: 'R2',
  type: StorageTypeEnum.S3,
  endpoint: 'https://account.r2.cloudflarestorage.com',
  bucket: 'naypict-boundary-bucket',
  region: 'auto',
  accessKey: 'AKIAIOSFODNN7EXAMPLE',
  secretKey: 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY',
  domain: null,
  userId: null,
  sort: 0,
  status: 1,
} as unknown as Storage;

type ClientFactory = { createClient: (storage: Storage) => S3Client };

// Replace the network client with a recorder so no request leaves the test process.
function stubClient(strategy: S3StorageStrategy) {
  const sent: Array<{ name: string; input: Record<string, unknown> }> = [];
  const client = new S3Client({
    region: 'auto',
    endpoint: 'https://account.r2.cloudflarestorage.com',
    forcePathStyle: true,
    credentials: { accessKeyId: 'AKIAIOSFODNN7EXAMPLE', secretAccessKey: 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY' },
  });
  client.send = (async (command: { constructor: { name: string }; input: Record<string, unknown> }) => {
    sent.push({ name: command.constructor.name, input: command.input });
    return {};
  }) as unknown as S3Client['send'];
  (strategy as unknown as ClientFactory).createClient = () => client;
  return sent;
}

describe('S3 Storage Boundary & Sanitization Suite', () => {
  beforeEach(() => clearS3ClientCache());
  afterEach(() => {
    env.NODE_ENV = ORIGINAL_NODE_ENV;
    clearS3ClientCache();
  });

  describe('createClient endpoint and credential guards', () => {
    const create = (storage: Storage) => (new S3StorageStrategy() as unknown as ClientFactory).createClient(storage);

    it('rejects plaintext http:// remote endpoints in production', () => {
      env.NODE_ENV = 'production';
      assert.throws(
        () => create({ ...baseStorage, endpoint: 'http://s3.us-east-1.amazonaws.com' }),
        (err: Error) => err.message === 's3.httpsRequiredInProduction'
      );
    });

    it('allows http:// only for loopback hosts in production', () => {
      env.NODE_ENV = 'production';
      for (const endpoint of ['http://localhost:9000', 'http://127.0.0.1:9000', 'http://[::1]:9000']) {
        assert.ok(create({ ...baseStorage, endpoint }) instanceof S3Client, `${endpoint} should be allowed`);
      }
    });

    it('throws s3.configIncomplete when endpoint or credentials are missing or blank', () => {
      for (const patch of [{ endpoint: '' }, { accessKey: '  ' }, { secretKey: '' }, { accessKey: null }]) {
        assert.throws(
          () => create({ ...baseStorage, ...patch } as Storage),
          (err: Error) => err.message === 's3.configIncomplete'
        );
      }
    });
  });

  describe('delete key filtering and batching', () => {
    it('drops traversal, null-byte, blank, and duplicate keys before sending', async () => {
      const strategy = new S3StorageStrategy();
      const sent = stubClient(strategy);

      await strategy.delete(
        [
          'thumbnails/a.webp',
          ' thumbnails/a.webp ',
          '../originals/secret.jpg',
          'previews/../../etc/passwd',
          'previews\\..\\x.webp',
          'thumbnails/evil\0.webp',
          '',
          '   ',
          'previews/b.webp',
        ],
        baseStorage
      );

      assert.equal(sent.length, 1);
      assert.equal(sent[0].name, 'DeleteObjectsCommand');
      const objects = (sent[0].input.Delete as { Objects: Array<{ Key: string }> }).Objects.map((o) => o.Key);
      assert.deepEqual(objects, ['thumbnails/a.webp', 'previews/b.webp']);
    });

    it('sends nothing when every key is invalid or the list is empty', async () => {
      const strategy = new S3StorageStrategy();
      const sent = stubClient(strategy);

      await strategy.delete([], baseStorage);
      await strategy.delete(['../x', 'a\0b', ''], baseStorage);
      assert.equal(sent.length, 0);
    });

    it('splits large deletions into batches of at most 1000 keys', async () => {
      const strategy = new S3StorageStrategy();
      const sent = stubClient(strategy);
      const keys = Array.from({ length: 2500 }, (_, i) => `thumbnails/${i}.webp`);

      await strategy.delete(keys, baseStorage);

      const sizes = sent.map((s) => (s.input.Delete as { Objects: unknown[] }).Objects.length);
      assert.deepEqual(sizes, [1000, 1000, 500]);
    });

    it('requires a bucket before deleting', async () => {
      const strategy = new S3StorageStrategy();
      stubClient(strategy);
      await assert.rejects(
        () => strategy.delete('thumbnails/a.webp', { ...baseStorage, bucket: '  ' }),
        (err: Error) => err.message === 's3.bucketRequired'
      );
    });
  });

  describe('presigned PUT expiry clamping', () => {
    const expiresFor = async (expiresIn: number) => {
      const strategy = new S3StorageStrategy();
      stubClient(strategy);
      const url = await strategy.getPresignedPutUrl('originals/x.jpg', 'image/jpeg', baseStorage, expiresIn);
      return Number(new URL(url).searchParams.get('X-Amz-Expires'));
    };

    it('clamps expiry to the 60..900 second window', async () => {
      assert.equal(await expiresFor(5), 60);
      assert.equal(await expiresFor(300), 300);
      assert.equal(await expiresFor(86400), 900);
    });

    it('uses 900 seconds for zero or NaN expiry and the 60 second floor for negatives', async () => {
      assert.equal(await expiresFor(0), 900);
      assert.equal(await expiresFor(Number.NaN), 900);
      assert.equal(await expiresFor(-10), 60);
    });
  });

  describe('bucket CORS bootstrap', () => {
    it('issues one PutBucketCors for concurrent presign requests and skips it once configured', async () => {
      env.NODE_ENV = 'development';
      const strategy = new S3StorageStrategy();
      const sent = stubClient(strategy);
      const corsCalls = () => sent.filter((s) => s.name === 'PutBucketCorsCommand').length;

      await Promise.all(
        Array.from({ length: 5 }, (_, i) =>
          strategy.getPresignedPutUrl(`originals/${i}.jpg`, 'image/jpeg', baseStorage)
        )
      );
      await new Promise((resolve) => setTimeout(resolve, 20));
      assert.equal(corsCalls(), 1);

      await strategy.getPresignedPutUrl('originals/later.jpg', 'image/jpeg', baseStorage);
      await new Promise((resolve) => setTimeout(resolve, 20));
      assert.equal(corsCalls(), 1);
    });
  });
});
