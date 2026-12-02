import { index, integer, pgTable, text, timestamp, uniqueIndex } from 'drizzle-orm/pg-core';
import { sql } from 'drizzle-orm';
import { userTab } from '@/server/entity/user';

// Registered FIDO2 / WebAuthn Passkey credentials for phishing-resistant Admin authentication
export const webauthnCredentialTab = pgTable(
  'webauthn_credential',
  {
    id: text('id').primaryKey().notNull(),
    userId: text('user_id')
      .notNull()
      .references(() => userTab.userId, { onDelete: 'cascade' }),
    credentialId: text('credential_id').notNull(),
    publicKey: text('public_key').notNull(), // Base64URL COSE/SPKI public key bytes
    counter: integer('counter').default(0).notNull(),
    transports: text('transports').default('[]').notNull(), // JSON array of AuthenticatorTransportFuture
    deviceType: text('device_type').default('singleDevice').notNull(),
    backedUp: integer('backed_up').default(0).notNull(),
    name: text('name').default('Passkey').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'string' }).notNull().default(sql`now()`),
    lastUsedAt: timestamp('last_used_at', { withTimezone: true, mode: 'string' }),
  },
  (table) => [
    uniqueIndex('webauthn_credential_id_uidx').on(table.credentialId),
    index('webauthn_credential_user_id_idx').on(table.userId),
  ]
);

export type WebauthnCredential = typeof webauthnCredentialTab.$inferSelect;
export type WebauthnCredentialInsert = typeof webauthnCredentialTab.$inferInsert;
