import { createHmac, timingSafeEqual } from 'node:crypto';

/** What an approval link says. The signature covers all of it, so none of it can be changed. */
export interface LinkClaims {
  approvalId: string;
  amountCents: number;
  expiresAt: number;
}

const signature = (body: string, key: string): Buffer => createHmac('sha256', key).update(`approval-link.v1.${body}`).digest();

export function signLink(claims: LinkClaims, key: string): string {
  const body = Buffer.from(JSON.stringify([claims.approvalId, claims.amountCents, claims.expiresAt])).toString('base64url');
  return `${body}.${signature(body, key).toString('base64url')}`;
}

/** Returns the claims of an unaltered link, else null. Expiry and single use are checked by the caller, against the database. */
export function openLink(token: string, key: string): LinkClaims | null {
  const [body, given, ...rest] = token.split('.');
  if (!body || !given || rest.length > 0) return null;
  const expected = signature(body, key);
  const actual = Buffer.from(given, 'base64url');
  // Base64url ignores stray bits in the last character. Comparing the text too means every altered character is refused.
  if (actual.length !== expected.length || !timingSafeEqual(actual, expected) || expected.toString('base64url') !== given) return null;
  const [approvalId, amountCents, expiresAt] = JSON.parse(Buffer.from(body, 'base64url').toString()) as [string, number, number];
  return { approvalId, amountCents, expiresAt };
}
