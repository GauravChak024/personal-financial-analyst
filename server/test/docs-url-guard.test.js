// Fetching a URL is refused for anything but public https pages, also after a redirect.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkUrl, FetchError, isBlockedAddress, resolvePublic } from '../src/docs/url-guard.js';
import { createUrlFetcher } from '../src/docs/url-fetch.js';
import { fakeWeb, html } from './docs-fixtures.js';

const refused = (fn, re = /URL refused/) => assert.throws(fn, (e) => e instanceof FetchError && e.code === 'url_refused' && re.test(e.message));
const rejects = async (p, code, re) => {
  await assert.rejects(p, (e) => { assert.ok(e instanceof FetchError, e.stack); assert.equal(e.code, code, e.message); if (re) assert.match(e.message, re); return true; });
};

test('checkUrl: only https on 443, no credentials, no local names or non-public IP literals', () => {
  for (const u of ['http://example.com/', 'ftp://example.com/x', 'file:///C:/Windows/win.ini', 'javascript:alert(1)',
    'data:text/html,hi', 'gopher://example.com/']) refused(() => checkUrl(u), /only https/);
  for (const u of ['https://localhost/', 'https://LOCALHOST./', 'https://api.localhost/', 'https://printer.local/',
    'https://db.internal/', 'https://nas.home.arpa/', 'https://intranet/']) refused(() => checkUrl(u), /local name|not a public host/);
  for (const u of ['https://127.0.0.1/', 'https://127.8.9.10/', 'https://2130706433/', 'https://0x7f.0.0.1/', 'https://0177.0.0.1/',
    'https://0.0.0.0/', 'https://10.0.0.5/', 'https://172.16.0.1/', 'https://172.31.255.255/', 'https://192.168.1.1/',
    'https://169.254.169.254/latest/meta-data/', 'https://100.64.0.1/', 'https://224.0.0.1/', 'https://255.255.255.255/',
    'https://[::1]/', 'https://[::]/', 'https://[::ffff:127.0.0.1]/', 'https://[::ffff:a00:1]/', 'https://[fe80::1]/',
    'https://[fd12:3456::1]/', 'https://[ff02::1]/', 'https://[64:ff9b::7f00:1]/', 'https://[2002:7f00:1::]/',
    'https://[2001:db8::1]/']) refused(() => checkUrl(u), /not a public address/);
  refused(() => checkUrl('https://user:secret@example.com/'), /user name or password/);
  refused(() => checkUrl('https://example.com:8443/'), /port/);
  refused(() => checkUrl('https://example.com:80/'), /port/);
  refused(() => checkUrl('not a url'), /valid URL/);
  refused(() => checkUrl(''), /empty/);
  refused(() => checkUrl(`https://example.com/${'a'.repeat(2100)}`), /2,048/);

  for (const u of ['https://www.incometax.gov.in/iec/foportal/help', 'https://example.com:443/a?b=1', 'https://8.8.8.8/',
    'https://[2606:4700:4700::1111]/', 'https://Example.COM./x']) assert.ok(checkUrl(u) instanceof URL, u);
});

test('isBlockedAddress: public unicast only', () => {
  for (const a of ['127.0.0.1', '10.255.0.1', '172.20.1.1', '192.168.0.10', '169.254.1.1', '100.100.100.100', '0.1.2.3',
    '198.18.0.1', '240.0.0.1', '::1', '::', 'fe80::abcd', 'fc00::1', 'ff05::2', '::ffff:8.8.8.8', 'not-an-ip', '']) {
    assert.equal(isBlockedAddress(a), true, a);
  }
  for (const a of ['8.8.8.8', '1.1.1.1', '93.184.216.34', '172.32.0.1', '2606:4700::1111', '2a00:1450:4001::200e']) {
    assert.equal(isBlockedAddress(a), false, a);
  }
});

test('resolvePublic: every address must be public; DNS failures are fetch errors', async () => {
  const web = fakeWeb({ dns: { 'ok.example.com': ['93.184.216.34', '2606:2800:220:1::248'], 'mixed.example.com': ['93.184.216.34', '10.0.0.7'],
    'rebind.example.com': ['127.0.0.1'], 'v6local.example.com': ['::1'], 'meta.example.com': ['169.254.169.254'],
    'gone.example.com': Object.assign(new Error('ENOTFOUND'), { code: 'ENOTFOUND' }), 'empty.example.com': [] } });
  assert.deepEqual((await resolvePublic(new URL('https://ok.example.com/'), web.lookup)).map((a) => a.address), ['93.184.216.34', '2606:2800:220:1::248']);
  for (const h of ['mixed', 'rebind', 'v6local', 'meta']) {
    await rejects(resolvePublic(new URL(`https://${h}.example.com/`), web.lookup), 'url_refused', /not a public address/);
  }
  await rejects(resolvePublic(new URL('https://gone.example.com/'), web.lookup), 'fetch_failed', /could not resolve/);
  await rejects(resolvePublic(new URL('https://empty.example.com/'), web.lookup), 'fetch_failed');
  assert.deepEqual(await resolvePublic(new URL('https://8.8.8.8/'), async () => { throw new Error('not called'); }), [{ address: '8.8.8.8', family: 4 }]);
});

test('fetch: an HTML page, pinned to the checked addresses, with its title', async () => {
  const web = fakeWeb({ dns: { 'tax.example.com': ['93.184.216.34'] }, pages: { 'https://tax.example.com/faq': html('80C &amp; 80D FAQ') } });
  const f = createUrlFetcher({ lookup: web.lookup, hop: web.hop });
  const page = await f.fetch('https://tax.example.com/faq');
  assert.deepEqual([page.url, page.mime, page.ext, page.title], ['https://tax.example.com/faq', 'text/html', 'html', '80C & 80D FAQ']);
  assert.match(page.bytes.toString(), /Section 80C/);
  assert.deepEqual(web.hops.map((h) => h.addresses), [['93.184.216.34']]);
});

test('fetch: redirects are followed by hand and every target is checked again', async () => {
  const redirect = (location, status = 302) => ({ status, headers: { location } });
  const web = fakeWeb({
    dns: { 'evil.example.com': ['10.0.0.8'], 'final.example.com': ['93.184.216.40'] },
    pages: {
      'https://a.example.com/': redirect('https://final.example.com/doc', 301),
      'https://final.example.com/doc': redirect('/doc.pdf', 307),
      'https://final.example.com/doc.pdf': { status: 200, headers: { 'content-type': 'application/pdf' }, body: '%PDF-1.7 fake' },
      'https://b.example.com/': redirect('http://final.example.com/doc'),
      'https://c.example.com/': redirect('https://127.0.0.1/admin'),
      'https://d.example.com/': redirect('https://evil.example.com/'),
      'https://e.example.com/': redirect('https://[::1]:443/'),
      'https://f.example.com/': redirect('https://final.example.com:8080/'),
      'https://loop.example.com/': redirect('https://loop.example.com/'),
      'https://bare.example.com/': { status: 302, headers: {} },
    },
  });
  const f = createUrlFetcher({ lookup: web.lookup, hop: web.hop, maxRedirects: 3 });
  const pdf = await f.fetch('https://a.example.com/');
  assert.deepEqual([pdf.url, pdf.mime, pdf.title], ['https://final.example.com/doc.pdf', 'application/pdf', null]);
  assert.ok(web.hops.slice(0, 3).every((h) => h.state.destroyed === (h.url !== 'https://final.example.com/doc.pdf')), 'redirect bodies are dropped');

  await rejects(f.fetch('https://b.example.com/'), 'url_refused', /only https/);
  await rejects(f.fetch('https://c.example.com/'), 'url_refused', /127\.0\.0\.1 is not a public address/);
  await rejects(f.fetch('https://d.example.com/'), 'url_refused', /evil\.example\.com resolves to 10\.0\.0\.8/);
  await rejects(f.fetch('https://e.example.com/'), 'url_refused', /not a public address/);
  await rejects(f.fetch('https://f.example.com/'), 'url_refused', /port/);
  await rejects(f.fetch('https://loop.example.com/'), 'fetch_failed', /more than 3 redirects/);
  await rejects(f.fetch('https://bare.example.com/'), 'fetch_failed', /without a Location/);
  assert.ok(!web.hops.some((h) => h.addresses.some(isBlockedAddress)), 'no request ever went to a non-public address');
});

test('fetch: only HTML, PDF and plain text; the content must match its type', async () => {
  const page = (type, body = 'x') => ({ status: 200, headers: type ? { 'content-type': type } : {}, body });
  const web = fakeWeb({ pages: {
    'https://x.example.com/img': page('image/png'), 'https://x.example.com/bin': page('application/octet-stream'),
    'https://x.example.com/none': page(null), 'https://x.example.com/zip': page('application/zip'),
    'https://x.example.com/fakepdf': page('application/pdf', '<html>not a pdf</html>'),
    'https://x.example.com/htmlpdf': page('text/html', '%PDF-1.4 sneaky'),
    'https://x.example.com/txt': page('text/plain; charset=utf-8', 'plain notes'),
    'https://x.example.com/md': page('text/markdown', '# FAQ'),
    'https://x.example.com/xhtml': page('application/xhtml+xml', '<html><title>X</title></html>'),
    'https://x.example.com/missing': { status: 404, body: 'nope' }, 'https://x.example.com/empty': page('text/plain', ''),
  } });
  const f = createUrlFetcher({ lookup: web.lookup, hop: web.hop });
  for (const p of ['img', 'bin', 'none', 'zip']) await rejects(f.fetch(`https://x.example.com/${p}`), 'unsupported_type', /is not fetched/);
  for (const p of ['fakepdf', 'htmlpdf']) await rejects(f.fetch(`https://x.example.com/${p}`), 'unsupported_type', /does not match/);
  assert.equal((await f.fetch('https://x.example.com/txt')).mime, 'text/plain');
  assert.equal((await f.fetch('https://x.example.com/md')).ext, 'md');
  assert.deepEqual([(await f.fetch('https://x.example.com/xhtml')).mime, (await f.fetch('https://x.example.com/xhtml')).title], ['text/html', 'X']);
  await rejects(f.fetch('https://x.example.com/missing'), 'fetch_failed', /HTTP 404/);
  await rejects(f.fetch('https://x.example.com/empty'), 'fetch_failed', /empty/);
});

test('fetch: size limit from Content-Length and while streaming; timeouts', async () => {
  const web = fakeWeb({ pages: {
    'https://big.example.com/declared': { status: 200, headers: { 'content-type': 'text/plain', 'content-length': String(2 * 1024 * 1024) }, body: 'x' },
    'https://big.example.com/stream': { status: 200, headers: { 'content-type': 'text/plain' }, body: Array(40).fill('y'.repeat(64 * 1024)) },
    'https://big.example.com/ok': { status: 200, headers: { 'content-type': 'text/plain' }, body: Array(4).fill('z'.repeat(1000)) },
    'https://slow.example.com/': (_u, _a, { signal }) => new Promise((_res, rej) => signal.addEventListener('abort', () => rej(signal.reason))),
  } });
  const f = createUrlFetcher({ lookup: web.lookup, hop: web.hop, maxBytes: 1024 * 1024, timeoutMs: 50 });
  await rejects(f.fetch('https://big.example.com/declared'), 'too_large', /larger than 1 MB/);
  await rejects(f.fetch('https://big.example.com/stream'), 'too_large');
  assert.ok(web.hops.at(-1).state.destroyed, 'the stream is cut off');
  assert.equal((await f.fetch('https://big.example.com/ok')).bytes.length, 4000);
  await rejects(f.fetch('https://slow.example.com/'), 'fetch_timeout', /no answer within/);
});

test('fetch: network errors become fetch_failed without leaking a stack', async () => {
  const f = createUrlFetcher({ lookup: fakeWeb().lookup, hop: async () => { throw Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' }); } });
  await rejects(f.fetch('https://example.com/'), 'fetch_failed', /ECONNRESET/);
});

test('the real transport resolves only to the pinned addresses, whatever name it is asked for', async () => {
  const { pinnedLookup } = await import('../src/docs/url-fetch.js');
  const addrs = [{ address: '93.184.216.34', family: 4 }, { address: '2606:2800:220:1::248', family: 6 }];
  const lookup = pinnedLookup(addrs);
  const one = await new Promise((res) => lookup('anything.example', {}, (err, address, family) => res({ err, address, family })));
  assert.deepEqual(one, { err: null, address: '93.184.216.34', family: 4 });
  const all = await new Promise((res) => lookup('anything.example', { all: true }, (err, list) => res(list)));
  assert.deepEqual(all, addrs);
  const legacy = await new Promise((res) => lookup('x', (err, address) => res(address)));
  assert.equal(legacy, '93.184.216.34');
});
