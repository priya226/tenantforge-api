import { createHash } from 'node:crypto';

/** SHA-256 of the text as 64 hex characters. */
export function sha256Hex(text: string): string {
  return createHash('sha256').update(text).digest('hex');
}
