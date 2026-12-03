import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';
import test from 'node:test';
import worker from '../worker.js';

test('deployment allowlist excludes internal, nested and future secret files', () => {
  const publicFiles = ['index.html', 'index.css', 'script.js', 'privacy.html', 'terms.html',
    '404.html', '404.css', 'logo.png', 'logo-modified.png', 'og-image.jpg', 'robots.txt',
    'sitemap.xml', 'llms.txt', '.well-known/security.txt',
    'financial-hero.webp', 'financial-hero-small.webp',
    'financial-accounting.webp', 'financial-accounting-small.webp',
    'financial-advisory.webp', 'financial-advisory-small.webp',
    'financial-tax.webp', 'financial-tax-small.webp',
    'financial-bookkeeping.webp', 'financial-bookkeeping-small.webp',
    'kecpa-video-1080.mp4', 'kecpa-video-720.mp4', 'kecpa-video-1080.av1.mp4', 'kecpa-video-720.av1.mp4',
    'kecpa-video-poster.webp', 'kecpa-video.en.vtt', 'fonts.css', 'legal.css', 'fonts/inter-latin.woff2',
    'fonts/playfair-latin.woff2', 'fonts/playfair-italic-latin.woff2', 'fonts/fa-icons.woff2',
    'logo-mark.webp', 'favicon-32.png', 'favicon-192.png', 'apple-touch-icon.png'];
  const privateFiles = ['worker.js', 'wrangler.toml', 'package.json', 'package-lock.json',
    '.env', '.env.production', '.dev.vars', 'credentials.json', 'private.key',
    '.git/config', '_headers', '_redirects', 'RULES.md', 'scripts/security.test.js', 'src/main.tsx',
    'node_modules/example/index.js', 'dist/index.html', '.well-known/private.json',
    'output/video/kecpa-partnership-4k.mp4', 'fonts/unreviewed.woff2',
    'cspell.json', '.cspell/project-words.txt', '.gitleaks.toml', '.htmlvalidate.json', '.languagetool/ignore.json',
    'playwright.config.mjs', 'tests/e2e/site.spec.mjs', 'scripts/check-site.mjs', 'scripts/serve-static.mjs',
    'test-results/trace.zip', 'playwright-report/index.html',
    'eslint.config.mjs', '.stylelintrc.json', 'scripts/ci/changed-areas.mjs', 'scripts/check-lighthouse.mjs',
    'tests/e2e/responsive.spec.mjs', 'lighthouse-report/mobile-home.html'];
  const output = execFileSync('git', ['-c', `core.excludesFile=${resolve('.assetsignore')}`,
    'check-ignore', '--no-index', '--stdin'], {
    input: [...publicFiles, ...privateFiles].join('\n') + '\n', encoding: 'utf8',
  }).trim().split(/\r?\n/);
  assert.deepEqual(new Set(output), new Set(privateFiles));
  publicFiles.forEach(file => assert(existsSync(file), `Missing public asset: ${file}`));
});

test('manifest versions are exact and match the dependency lockfile', () => {
  const manifest = JSON.parse(readFileSync('package.json', 'utf8'));
  const lock = JSON.parse(readFileSync('package-lock.json', 'utf8'));
  for (const group of ['dependencies', 'devDependencies']) {
    assert.deepEqual(manifest[group], lock.packages[''][group]);
    for (const [name, version] of Object.entries(manifest[group])) {
      assert.match(version, /^\d+\.\d+\.\d+$/);
      assert.equal(lock.packages[`node_modules/${name}`].version, version);
    }
  }
});

test('asset failures return a secure generic response without logging private input', async (t) => {
  const logs = [];
  t.mock.method(console, 'error', message => logs.push(JSON.parse(message)));
  const request = new Request('https://example.com/?email=private@example.com');
  const response = await worker.fetch(request, { ASSETS: { fetch() {
    throw new Error('private provider failure');
  } } });
  assert.equal(response.status, 503);
  assert.equal(response.headers.get('Cache-Control'), 'no-store');
  assert.equal(response.headers.get('X-Content-Type-Options'), 'nosniff');
  assert.match(response.headers.get('Content-Security-Policy'), /frame-ancestors 'none'/);
  assert.equal(await response.text(), 'Service temporarily unavailable.');
  assert.deepEqual(logs, [{ event: 'ASSET_FETCH_FAILED' }]);
});

test('upstream 5xx responses log status only and retain their response', async (t) => {
  const logs = [];
  t.mock.method(console, 'error', message => logs.push(JSON.parse(message)));
  const response = await worker.fetch(new Request('https://example.com/index.css?secret=value'), {
    ASSETS: { fetch: async () => new Response('Unavailable', { status: 502 }) },
  });
  assert.equal(response.status, 502);
  assert.deepEqual(logs, [{ event: 'ASSET_SERVER_ERROR', status: 502 }]);
});

test('HTML, markdown and custom 404 behavior remain intact', async () => {
  const env = { ASSETS: { fetch: async request => {
    const path = new URL(request.url).pathname;
    if (path === '/llms.txt') return new Response('# Public site');
    if (path === '/404.html') return new Response('Not found', { headers: { 'X-Content-Type-Options': 'nosniff' } });
    return new Response('Home', { status: path === '/' ? 200 : 404 });
  } } };
  const html = await worker.fetch(new Request('https://example.com/'), env);
  assert.equal(await html.text(), 'Home');
  assert.equal(html.headers.get('Vary'), 'Accept');
  const markdown = await worker.fetch(new Request('https://example.com/', { headers: { Accept: 'text/markdown' } }), env);
  assert.equal(await markdown.text(), '# Public site');
  assert.equal(markdown.headers.get('X-Content-Type-Options'), 'nosniff');
  const missing = await worker.fetch(new Request('https://example.com/missing'), env);
  assert.equal(missing.status, 404);
  assert.equal(await missing.text(), 'Not found');
});

test('direct assets retain cache policy and only homepage and API routes run Worker first', () => {
  const config = readFileSync('wrangler.toml', 'utf8');
  const routes = JSON.parse(config.match(/^run_worker_first = (.+)$/m)[1]);
  assert.deepEqual(routes, ['/', '/index', '/index.html', '/api/*']);
  const headers = readFileSync('_headers', 'utf8').replace(/\r\n/g, '\n'); // Windows checkouts use CRLF
  assert.match(headers, /\/fonts\/\*\r?\n {2}Cache-Control: public, max-age=31536000, immutable/);
  for (const ext of ['webp', 'png', 'jpg', 'jpeg', 'mp4', 'vtt']) {
    assert(headers.includes('/*.' + ext + '\n  Cache-Control: public, max-age=2592000, stale-while-revalidate=604800'));
  }
  for (const path of ['/*.html', '/*.css', '/*.js']) assert(!headers.includes(path));
});

test('CSP allows no third-party styles, fonts or plugins', async () => {
  const csp = readFileSync('_headers', 'utf8').match(/Content-Security-Policy: (.+)/)[1];
  assert.match(csp, /style-src 'self';/);
  assert.match(csp, /font-src 'self';/);
  assert.match(csp, /object-src 'none'/);
  const response = await worker.fetch(new Request('https://example.com/', { headers: { Accept: 'text/markdown' } }),
    { ASSETS: { fetch: async () => new Response('# md') } });
  assert.equal(response.headers.get('Content-Security-Policy'), csp, 'worker CSP must mirror _headers');
});

// ── /api/contact: Turnstile check, then Formspree ──────────────────────────
const SITE = 'https://example.com';
const ASSETS = { fetch: async () => new Response('asset') };
function contactRequest(fields, headers = { Origin: SITE }) {
  const body = new FormData();
  for (const [k, v] of Object.entries(fields)) body.append(k, v);
  return new Request(`${SITE}/api/contact`, { method: 'POST', body, headers });
}
const VALID = { name: 'Test Person', phone: '+1 555 010 2000', email: 'test@example.com',
  service: 'Tax Preparation, Advisory &amp; Planning', message: 'Hello', 'cf-turnstile-response': 'tok' };
function mockUpstream(t, { verify = { success: true, action: 'contact' }, formspree = 200 } = {}) {
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    calls.push({ url: String(url), body: init.body });
    if (String(url).includes('siteverify')) return Response.json(verify);
    return Response.json(formspree === 200 ? { ok: true } : { errors: [{ message: 'Rejected upstream' }] }, { status: formspree });
  });
  return calls;
}

test('contact: a verified token is forwarded to Formspree without the token or secret', async (t) => {
  t.mock.method(console, 'error', () => {});
  const calls = mockUpstream(t);
  const res = await worker.fetch(contactRequest(VALID), { ASSETS, TURNSTILE_SECRET_KEY: 'test-secret' });
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { ok: true });
  assert.equal(res.headers.get('Cache-Control'), 'no-store');
  assert.match(res.headers.get('Content-Security-Policy'), /frame-ancestors 'none'/);
  assert.equal(calls.length, 2);
  assert.equal(calls[0].body.get('secret'), 'test-secret');
  assert.equal(calls[0].body.get('response'), 'tok');
  assert.match(calls[1].url, /formspree\.io/);
  assert.equal(calls[1].body.get('email'), 'test@example.com');
  assert.equal(calls[1].body.get('cf-turnstile-response'), null);
  assert.equal(calls[1].body.get('secret'), null);
});

test('contact: rejects a failed, missing or wrong-action token without sending anything', async (t) => {
  t.mock.method(console, 'error', () => {});
  for (const verify of [{ success: false, 'error-codes': ['invalid-input-response'] }, { success: true, action: 'other' }]) {
    const calls = mockUpstream(t, { verify });
    const res = await worker.fetch(contactRequest(VALID), { ASSETS, TURNSTILE_SECRET_KEY: 's' });
    assert.equal(res.status, 403);
    assert(!calls.some(c => c.url.includes('formspree')));
  }
  const calls = mockUpstream(t);
  const { 'cf-turnstile-response': _drop, ...noToken } = VALID;
  const res = await worker.fetch(contactRequest(noToken), { ASSETS, TURNSTILE_SECRET_KEY: 's' });
  assert.equal(res.status, 400);
  assert.equal(calls.length, 0);
});

test('contact: missing secret, bad origin, wrong method, bad fields and honeypot', async (t) => {
  const logs = [];
  t.mock.method(console, 'error', m => logs.push(JSON.parse(m)));
  const calls = mockUpstream(t);
  assert.equal((await worker.fetch(contactRequest(VALID), { ASSETS })).status, 503);
  assert.deepEqual(logs, [{ event: 'TURNSTILE_NOT_CONFIGURED' }]);
  assert.equal((await worker.fetch(contactRequest(VALID, { Origin: 'https://evil.example' }), { ASSETS, TURNSTILE_SECRET_KEY: 's' })).status, 403);
  assert.equal((await worker.fetch(new Request(`${SITE}/api/contact`), { ASSETS, TURNSTILE_SECRET_KEY: 's' })).status, 405);
  assert.equal((await worker.fetch(contactRequest({ ...VALID, email: 'nope' }), { ASSETS, TURNSTILE_SECRET_KEY: 's' })).status, 400);
  assert.equal((await worker.fetch(contactRequest({ ...VALID, service: 'Free money' }), { ASSETS, TURNSTILE_SECRET_KEY: 's' })).status, 400);
  const before = calls.length;
  const trap = await worker.fetch(contactRequest({ ...VALID, _gotcha: 'bot' }), { ASSETS, TURNSTILE_SECRET_KEY: 's' });
  assert.equal(trap.status, 200);
  assert.equal(calls.length, before, 'honeypot must send nothing');
});

test('contact: a Formspree rejection is reported, not hidden', async (t) => {
  t.mock.method(console, 'error', () => {});
  mockUpstream(t, { formspree: 422 });
  const res = await worker.fetch(contactRequest(VALID), { ASSETS, TURNSTILE_SECRET_KEY: 's' });
  assert.equal(res.status, 400);
  assert.equal((await res.json()).errors[0].message, 'Rejected upstream');
});
