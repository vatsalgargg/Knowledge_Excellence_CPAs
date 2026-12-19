import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';
import test from 'node:test';
import worker from '../worker.js';

test('deployment allowlist excludes internal, nested and future secret files', () => {
  const publicFiles = ['index.html', 'index.css', 'script.js', 'privacy.html', 'terms.html',
    '404.html', '404.css', 'logo.png', 'logo-modified.png', 'og-image.jpg', 'robots.txt',
    'sitemap.xml', 'llms.txt', 'a39d37d6afb4adce6530c86f786e9661.txt', '.well-known/security.txt',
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

// ── /api/contact: Turnstile check, then email through the EMAIL binding ────
const SITE = 'https://example.com';
const ASSETS = { fetch: async () => new Response('asset') };
function contactRequest(fields, headers = { Origin: SITE }) {
  const body = new FormData();
  for (const [k, v] of Object.entries(fields)) body.append(k, v);
  return new Request(`${SITE}/api/contact`, { method: 'POST', body, headers });
}
const VALID = { name: "Test O'Person", phone: '+1 555 010 2000', email: 'test@example.com',
  service: 'Tax Preparation, Advisory & Planning', message: 'Hello <b>there</b> & more', 'cf-turnstile-response': 'tok' };
// Mocks Cloudflare siteverify (global fetch) and the send_email binding.
function setup(t, { verify = { success: true, action: 'contact' }, sendError = null } = {}) {
  const verifyCalls = [];
  const sent = [];
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    verifyCalls.push({ url: String(url), body: init.body });
    return Response.json(verify);
  });
  const env = {
    ASSETS,
    TURNSTILE_SECRET_KEY: 'test-secret',
    CONTACT_TO: 'inbox@example.com',
    CONTACT_FROM: 'website@example.com',
    EMAIL: { send: async msg => { if (sendError) throw sendError; sent.push(msg); return { messageId: 'm1' }; } },
  };
  return { env, verifyCalls, sent };
}

test('contact: a verified enquiry is emailed to the firm, escaped, with no token or secret', async (t) => {
  t.mock.method(console, 'error', () => {});
  const { env, verifyCalls, sent } = setup(t);
  const res = await worker.fetch(contactRequest(VALID), env);
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { ok: true });
  assert.equal(res.headers.get('Cache-Control'), 'no-store');
  assert.match(res.headers.get('Content-Security-Policy'), /frame-ancestors 'none'/);
  assert.equal(verifyCalls.length, 1);
  assert.match(verifyCalls[0].url, /challenges\.cloudflare\.com\/turnstile\/v0\/siteverify/);
  assert.equal(verifyCalls[0].body.get('secret'), 'test-secret');
  assert.equal(verifyCalls[0].body.get('response'), 'tok');
  assert.equal(sent.length, 1);
  const mail = sent[0];
  assert.equal(mail.to, 'inbox@example.com');
  assert.deepEqual(mail.from, { email: 'website@example.com', name: 'KECPA website' });
  assert.equal(mail.replyTo, 'test@example.com');
  assert.match(mail.subject, /^New enquiry: Test O'Person · Tax Preparation, Advisory & Planning$/);
  assert.match(mail.text, /Message:\nHello <b>there<\/b> & more/);
  assert.match(mail.html, /Hello &lt;b&gt;there&lt;\/b&gt; &amp; more/, 'HTML body must be escaped');
  assert(!mail.html.includes('<b>there'), 'no raw visitor HTML in the email');
  for (const part of [mail.text, mail.html, mail.subject]) assert(!part.includes('test-secret'), 'secret must never reach the email');
});

test('contact: values HTML-escaped by an older cached script.js are restored', async (t) => {
  t.mock.method(console, 'error', () => {});
  const { env, sent } = setup(t);
  const res = await worker.fetch(contactRequest({ ...VALID, name: 'Test O&#x27;Person', service: 'Audit Support &amp; Compliance' }), env);
  assert.equal(res.status, 200);
  assert.match(sent[0].subject, /Test O'Person · Audit Support & Compliance/);
});

test('contact: a failed, wrong-action or missing token sends nothing', async (t) => {
  t.mock.method(console, 'error', () => {});
  for (const verify of [{ success: false, 'error-codes': ['invalid-input-response'] }, { success: true, action: 'other' }]) {
    const { env, sent } = setup(t, { verify });
    assert.equal((await worker.fetch(contactRequest(VALID), env)).status, 403);
    assert.equal(sent.length, 0);
  }
  const { env, verifyCalls, sent } = setup(t);
  const { 'cf-turnstile-response': _drop, ...noToken } = VALID;
  assert.equal((await worker.fetch(contactRequest(noToken), env)).status, 400);
  assert.equal(verifyCalls.length + sent.length, 0);
});

test('contact: bad fields are refused before the token is spent; subject cannot be split', async (t) => {
  t.mock.method(console, 'error', () => {});
  const { env, verifyCalls, sent } = setup(t);
  for (const bad of [{ email: 'nope' }, { email: 'a@b.com\r\nBcc: x@y.com' }, { service: 'Free money' },
    { name: 'A' }, { name: 'Robot\r\nBcc: x@y.com' }, { phone: 'call me' }, { message: 'x'.repeat(2001) }]) {
    const res = await worker.fetch(contactRequest({ ...VALID, ...bad }), env);
    assert.equal(res.status, 400, JSON.stringify(bad).slice(0, 60));
  }
  assert.equal(verifyCalls.length + sent.length, 0, 'invalid input must not reach Cloudflare or the inbox');
});

test('contact: missing setup, bad origin, wrong method and honeypot', async (t) => {
  const logs = [];
  t.mock.method(console, 'error', m => logs.push(JSON.parse(m)));
  const { env, sent } = setup(t);
  for (const missing of ['TURNSTILE_SECRET_KEY', 'EMAIL', 'CONTACT_TO', 'CONTACT_FROM']) {
    const partial = { ...env, [missing]: undefined };
    assert.equal((await worker.fetch(contactRequest(VALID), partial)).status, 503, missing);
  }
  assert(logs.every(l => l.event === 'CONTACT_NOT_CONFIGURED'), 'only the redacted setup event is logged');
  assert.equal((await worker.fetch(contactRequest(VALID, { Origin: 'https://evil.example' }), env)).status, 403);
  assert.equal((await worker.fetch(new Request(`${SITE}/api/contact`), env)).status, 405);
  const trap = await worker.fetch(contactRequest({ ...VALID, _gotcha: 'bot' }), env);
  assert.equal(trap.status, 200);
  assert.equal(sent.length, 0, 'honeypot must send nothing');
});

test('contact: an email failure is reported to the visitor and logged by code only', async (t) => {
  const logs = [];
  t.mock.method(console, 'error', m => logs.push(JSON.parse(m)));
  const err = Object.assign(new Error('private detail test@example.com'), { code: 'E_RECIPIENT_NOT_ALLOWED' });
  const { env } = setup(t, { sendError: err });
  const res = await worker.fetch(contactRequest(VALID), env);
  assert.equal(res.status, 502);
  assert.match((await res.json()).errors[0].message, /support@knowledgeexcellencecpa\.com/);
  assert.deepEqual(logs, [{ event: 'EMAIL_SEND_FAILED', code: 'E_RECIPIENT_NOT_ALLOWED' }]);
});

test('contact email binding is locked to the inbox the form sends to', () => {
  const config = readFileSync('wrangler.toml', 'utf8');
  const to = config.match(/^CONTACT_TO = "([^"]+)"$/m)?.[1];
  const locked = config.match(/\[\[send_email\]\]\s+name = "EMAIL"\s+destination_address = "([^"]+)"/)?.[1];
  assert(to, 'CONTACT_TO must be set');
  assert.equal(locked, to, 'the EMAIL binding must be restricted to CONTACT_TO');
  assert.match(config.match(/^CONTACT_FROM = "([^"]+)"$/m)?.[1] ?? '', /@knowledgeexcellencecpa\.com$/);
});
