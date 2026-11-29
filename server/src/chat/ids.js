// Ids for chat records. They start with a time, so they sort by age.
import { randomBytes } from 'node:crypto';

export function newId(prefix) {
  return `${prefix}_${Date.now().toString(36)}${randomBytes(6).toString('hex')}`;
}
