import MailchimpModel from '@/models/mailchimp.model';
import { CONNECTION_SECRET_FIELDS } from '@/utils/connectionSecrets';
import { createLogger } from '@/utils/logger';
import { isTokenEncryptionRollback, migrateTokenValue } from '@/utils/tokenCrypto';

const logger = createLogger('CredentialMigration');

export interface CredentialMigrationResult {
  scanned: number;
  migrated: number;
  skipped: number;
  failed: number;
}

/**
 * Brings every stored Mailchimp access token in line with the current settings once at
 * startup: encrypts values still in plain text, or, during a rollback, turns them back into plain
 * text. Does nothing without ENCRYPTION_KEY. Safe to run on every pod at once and on every start.
 */
export const migrateStoredCredentials = async (): Promise<CredentialMigrationResult> => {
  const result: CredentialMigrationResult = { scanned: 0, migrated: 0, skipped: 0, failed: 0 };
  if (!process.env.ENCRYPTION_KEY) return result;

  const projection = { networkId: 1, ...Object.fromEntries(CONNECTION_SECRET_FIELDS.map(field => [field, 1])) };
  const cursor = MailchimpModel.find({}, projection).lean().cursor();
  for await (const doc of cursor) {
    result.scanned++;
    try {
      const filter: Record<string, unknown> = { _id: doc._id };
      const $set: Record<string, string> = {};
      for (const field of CONNECTION_SECRET_FIELDS) {
        const next = migrateTokenValue(doc[field]);
        if (next === undefined) continue;
        // Only replaces the exact value read: a reconnect that lands between the read and this
        // write must win.
        filter[field] = doc[field];
        $set[field] = next;
      }
      if (Object.keys($set).length === 0) continue;
      const update: any = await MailchimpModel.updateOne(filter, { $set });
      if ((update?.nModified ?? update?.modifiedCount) === 1) result.migrated++;
      else result.skipped++;
    } catch (err) {
      result.failed++;
      logger.error(`Mailchimp credential migration failed for network ${doc.networkId}: ${err?.message ?? err}`);
    }
  }

  const action = isTokenEncryptionRollback() ? 'Decrypted' : 'Encrypted';
  logger.log(
    `${action} stored Mailchimp credentials: ${result.migrated} changed, ${result.skipped} changed by another server first, ${result.failed} failed, ${result.scanned} scanned`,
  );
  return result;
};
