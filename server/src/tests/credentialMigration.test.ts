jest.mock('@/config', () => ({}));

const mockLogger = { log: jest.fn(), error: jest.fn(), warn: jest.fn(), debug: jest.fn() };
jest.mock('@/utils/logger', () => ({ createLogger: () => mockLogger, logger: mockLogger }));

type Row = { _id: string; networkId: string; accessToken?: string };
const mockRows: Row[] = [];
let mockBeforeUpdate: ((row: Row) => void) | undefined;
/** An in-memory stand-in for the collection: find().lean().cursor() and a conditional updateOne. */
jest.mock('@/models/mailchimp.model', () => ({
  find: () => ({
    lean: () => ({
      cursor: async function* () {
        for (const row of mockRows) yield { ...row };
      },
    }),
  }),
  updateOne: async (filter: Record<string, string>, update: { $set: Partial<Row> }) => {
    const row = mockRows.find(candidate => candidate._id === filter._id);
    if (row) mockBeforeUpdate?.(row);
    const matches = row && Object.entries(filter).every(([field, value]) => row[field] === value);
    if (!matches) return { nModified: 0 };
    Object.assign(row, update.$set);
    return { nModified: 1 };
  },
}));

import { migrateStoredCredentials } from '@/services/credentialMigration.services';
import { decryptConnectionSecrets, encryptConnectionSecrets } from '@/utils/connectionSecrets';
import { isEncryptedSecret } from '@/utils/tokenCrypto';

const setRows = (rows: Row[]) => mockRows.splice(0, mockRows.length, ...rows);

describe('Mailchimp credential migration', () => {
  const env = { ...process.env };
  beforeEach(() => {
    process.env.ENCRYPTION_KEY = 'b'.repeat(64);
    delete process.env.TOKEN_ENCRYPTION_ROLLBACK;
    mockBeforeUpdate = undefined;
    jest.clearAllMocks();
  });
  afterEach(() => {
    process.env = { ...env };
  });

  it('does nothing without ENCRYPTION_KEY', async () => {
    delete process.env.ENCRYPTION_KEY;
    setRows([{ _id: '1', networkId: 'n1', accessToken: 'mc-1' }]);
    expect((await migrateStoredCredentials()).scanned).toBe(0);
    expect(mockRows[0].accessToken).toBe('mc-1');
  });

  it('encrypts plain text values, skips encrypted ones, and is safe to run again', async () => {
    const already = encryptConnectionSecrets({ accessToken: 'mc-2' });
    setRows([
      { _id: '1', networkId: 'n1', accessToken: 'mc-1' },
      { _id: '2', networkId: 'n2', ...already },
    ]);
    expect(await migrateStoredCredentials()).toEqual({ scanned: 2, migrated: 1, skipped: 0, failed: 0 });
    expect(isEncryptedSecret(mockRows[0].accessToken)).toBe(true);
    expect(decryptConnectionSecrets(mockRows[0])).toMatchObject({ accessToken: 'mc-1' });
    expect(mockRows[1]).toMatchObject(already);
    expect(await migrateStoredCredentials()).toEqual({ scanned: 2, migrated: 0, skipped: 0, failed: 0 });
  });

  it('never overwrites a connection replaced while the migration ran', async () => {
    setRows([{ _id: '1', networkId: 'n1', accessToken: 'old' }]);
    mockBeforeUpdate = row => Object.assign(row, { accessToken: 'new' });
    expect(await migrateStoredCredentials()).toMatchObject({ migrated: 0, skipped: 1 });
    expect(mockRows[0]).toMatchObject({ accessToken: 'new' });
  });

  it('reports a value encrypted with another key instead of encrypting it again', async () => {
    const stored = encryptConnectionSecrets({ accessToken: 'mc-1' });
    process.env.ENCRYPTION_KEY = 'c'.repeat(64);
    setRows([{ _id: '1', networkId: 'n1', ...stored }]);
    expect(await migrateStoredCredentials()).toMatchObject({ failed: 1, migrated: 0 });
    expect(mockRows[0]).toMatchObject(stored);
    expect(mockLogger.error).toHaveBeenCalledWith(expect.not.stringContaining('mc'));
  });

  it('turns values back into plain text during a rollback', async () => {
    setRows([
      { _id: '1', networkId: 'n1', ...encryptConnectionSecrets({ accessToken: 'mc-1' }) },
      { _id: '2', networkId: 'n2', accessToken: 'mc-2' },
    ]);
    process.env.TOKEN_ENCRYPTION_ROLLBACK = 'true';
    expect(await migrateStoredCredentials()).toMatchObject({ migrated: 1, skipped: 0 });
    expect(mockRows[0]).toMatchObject({ accessToken: 'mc-1' });
    expect(mockRows[1]).toMatchObject({ accessToken: 'mc-2' });
  });
});
