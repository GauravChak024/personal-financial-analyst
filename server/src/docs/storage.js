// Where uploaded documents live, and which file types are accepted.
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { extname, isAbsolute, join, relative, resolve } from 'node:path';

/** Accepted types: extension → mime (the worker parses PDF, HTML, TXT and Markdown). */
export const TYPES = { pdf: 'application/pdf', html: 'text/html', htm: 'text/html', txt: 'text/plain', md: 'text/markdown' };
const EXT_OF_MIME = { 'application/pdf': 'pdf', 'text/html': 'html', 'text/plain': 'txt', 'text/markdown': 'md' };


/** The type of an uploaded file from its name, checked against its first bytes. → { ext, mime } or null */
export function typeOfUpload(fileName, bytes) {
  const ext = extname(String(fileName ?? '')).slice(1).toLowerCase();
  if (!TYPES[ext]) return null;
  const mime = TYPES[ext];
  const isPdf = bytes.subarray(0, 5).toString('latin1') === '%PDF-';
  if ((mime === 'application/pdf') !== isPdf) return null;   // a renamed file is refused either way
  return { ext: EXT_OF_MIME[mime], mime };
}

export function createDocStorage(dir) {
  const root = resolve(dir);
  return {
    dir: root,
    /** Write the bytes for a document → the absolute path. */
    save(documentId, hash, ext, bytes) {
      mkdirSync(root, { recursive: true });
      const path = join(root, `${documentId}-${hash.slice(0, 12)}.${ext}`);
      writeFileSync(path, bytes);
      return path;
    },
    /** Remove a stored file; only paths inside the docs folder are touched. */
    remove(path) {
      if (!path) return false;
      const rel = relative(root, resolve(path));
      if (!rel || rel.startsWith('..') || isAbsolute(rel)) return false;
      rmSync(path, { force: true });
      return true;
    },
  };
}
