// Fetches a page safely: every redirect is checked again, and the connection goes only to the addresses that were checked.
import https from 'node:https';
import { checkUrl, FetchError, hostOf, resolvePublic } from './url-guard.js';

const FETCH_TYPES = { 'text/html': 'html', 'application/xhtml+xml': 'html', 'application/pdf': 'pdf', 'text/plain': 'txt', 'text/markdown': 'md' };
const MIME_OF_EXT = { html: 'text/html', pdf: 'application/pdf', txt: 'text/plain', md: 'text/markdown' };
const REDIRECTS = new Set([301, 302, 303, 307, 308]);
const USER_AGENT = 'personal-financial-analyst/0.5 (local document fetcher)';

/** A dns.lookup stand-in that answers only with the addresses the guard checked (no second lookup). */
export const pinnedLookup = (addresses) => (_host, opts, cb) => {
  if (typeof opts === 'function') return opts(null, addresses[0].address, addresses[0].family);
  return opts?.all ? cb(null, addresses) : cb(null, addresses[0].address, addresses[0].family);
};

/** One request, connecting only to `addresses`. The certificate is still checked against the host name. */
function httpsHop(url, addresses, { headers, signal }) {
  return new Promise((resolve, reject) => {
    const req = https.request({ protocol: 'https:', hostname: hostOf(url), port: 443, path: url.pathname + url.search,
      method: 'GET', headers, lookup: pinnedLookup(addresses), agent: false, signal }, (res) => {
      resolve({ status: res.statusCode, headers: res.headers, body: res, destroy: () => res.destroy() });
    });
    req.on('error', reject);
    req.end();
  });
}

const titleOf = (html) => {
  const m = /<title[^>]*>([\s\S]{1,500}?)<\/title>/i.exec(html);
  if (!m) return null;
  const t = m[1].replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'").replace(/&nbsp;/g, ' ').replace(/\s+/g, ' ').trim();
  return t ? t.slice(0, 200) : null;
};

/** lookup and hop are replaced in tests. */
export function createUrlFetcher({ lookup, hop = httpsHop, maxBytes = 10 * 1024 * 1024, timeoutMs = 20_000, maxRedirects = 5 } = {}) {
  async function readBody(res, limit) {
    const declared = Number(res.headers['content-length']);
    if (Number.isFinite(declared) && declared > limit) {
      res.destroy();
      throw new FetchError(`the page is larger than ${Math.round(limit / 1024 / 1024)} MB`, 'too_large', 413);
    }
    const chunks = [];
    let size = 0;
    for await (const chunk of res.body) {
      size += chunk.length;
      if (size > limit) {
        res.destroy();
        throw new FetchError(`the page is larger than ${Math.round(limit / 1024 / 1024)} MB`, 'too_large', 413);
      }
      chunks.push(chunk);
    }
    return Buffer.concat(chunks);
  }

  async function fetchOnce(raw, signal) {
    let url = checkUrl(raw);
    for (let redirects = 0; ; redirects += 1) {
      const addresses = await resolvePublic(url, lookup);
      const res = await hop(url, addresses, { signal, headers: { 'user-agent': USER_AGENT, 'accept-encoding': 'identity',
        accept: 'text/html,application/xhtml+xml,application/pdf,text/plain,text/markdown;q=0.9' } });
      if (REDIRECTS.has(res.status)) {
        res.destroy();
        const location = res.headers.location;
        if (!location) throw new FetchError(`HTTP ${res.status} without a Location`, 'fetch_failed', 502);
        if (redirects >= maxRedirects) throw new FetchError(`more than ${maxRedirects} redirects`, 'fetch_failed', 502);
        let next;
        try { next = new URL(location, url).href; } catch { throw new FetchError('a redirect to an invalid URL', 'fetch_failed', 502); }
        url = checkUrl(next);   // the target passes the same guard (scheme, port, host), then its own DNS check
        continue;
      }
      if (res.status !== 200) {
        res.destroy();
        throw new FetchError(`the site answered HTTP ${res.status}`, 'fetch_failed', 502);
      }
      const mime = String(res.headers['content-type'] ?? '').split(';')[0].trim().toLowerCase();
      const ext = FETCH_TYPES[mime];
      if (!ext) {
        res.destroy();
        throw new FetchError(`content type "${mime || 'none'}" is not fetched (HTML, PDF or plain text only)`, 'unsupported_type', 415);
      }
      const bytes = await readBody(res, maxBytes);
      if (!bytes.length) throw new FetchError('the page is empty', 'fetch_failed', 502);
      if ((ext === 'pdf') !== (bytes.subarray(0, 5).toString('latin1') === '%PDF-')) {
        throw new FetchError(`the content does not match its type (${mime})`, 'unsupported_type', 415);
      }
      const title = ext === 'html' ? titleOf(bytes.subarray(0, 65536).toString('utf8')) : null;
      return { url: url.href, mime: MIME_OF_EXT[ext], ext, bytes, title };
    }
  }

  return {
    async fetch(raw) {
      const signal = AbortSignal.timeout(timeoutMs);
      try {
        return await fetchOnce(raw, signal);
      } catch (e) {
        if (e instanceof FetchError) throw e;
        if (signal.aborted || e?.name === 'AbortError' || e?.name === 'TimeoutError') {
          throw new FetchError(`no answer within ${Math.round(timeoutMs / 1000)} s`, 'fetch_timeout', 504);
        }
        throw new FetchError(`could not fetch the page (${e?.code ?? e?.message ?? 'network error'})`, 'fetch_failed', 502);
      }
    },
  };
}
