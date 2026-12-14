import { decryptFields, encryptFields } from '@/utils/tokenCrypto';

/**
 * The fields of a Mailchimp connection that are encrypted at rest: the access token, which gives
 * full access to the Mailchimp account. Writes go through `encryptConnectionSecrets` and reads
 * through `decryptConnectionSecrets`, so callers always work with plain text.
 */
export const CONNECTION_SECRET_FIELDS = ['accessToken'] as const;

export const encryptConnectionSecrets = <T>(connection: T): T => encryptFields(connection, CONNECTION_SECRET_FIELDS);

export const decryptConnectionSecrets = <T>(connection: T): T => decryptFields(connection, CONNECTION_SECRET_FIELDS);
