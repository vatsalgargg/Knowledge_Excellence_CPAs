/**
 * KECPA — Cloudflare Worker
 *
 * Content negotiation: requests with Accept: text/markdown (AI agents)
 * on "/" or "/index.html" receive the pre-built llms.txt as a Markdown
 * response.  All other requests (browsers) fall through to static assets
 * unchanged — security headers from _headers are preserved in both paths.
 *
 * Security note
 * ─────────────
 * For Worker-generated responses, Cloudflare does not auto-apply _headers
 * rules to hand-built Response objects returned by the worker.  Any branch
 * that calls `new Response(...)` directly must re-apply the full /*
 * security header set explicitly.  Branches that return the response from
 * env.ASSETS.fetch() unmodified (or with only header additions) receive
 * the _headers rules automatically from the runtime.
 *
 * Response headers for text/markdown path:
 *   Content-Type: text/markdown; charset=utf-8
 *   X-Markdown-Tokens: <byte-length of body>
 *   Vary: Accept
 *   Link: (RFC 8288 agent-discovery relations — see LINK_HEADER below)
 *   + all security headers mirroring _headers /*
 *
 * RFC 8288 Link header (agent discovery)
 * ───────────────────────────────────────
 * Added to every homepage response (HTML and Markdown) so that AI agents
 * and crawlers can discover machine-readable resources without parsing HTML.
 * All relation types are IANA-registered:
 *   describedby  — https://www.iana.org/assignments/link-relations
 *   alternate    — https://www.iana.org/assignments/link-relations
 *   sitemap      — https://www.iana.org/assignments/link-relations
 *   robots-txt   — https://www.iana.org/assignments/link-relations
 *   security     — https://www.iana.org/assignments/link-relations
 */

// ── Security header set ────────────────────────────────────────────────────
// Must stay in sync with the /* block in _headers.
// These are applied to every hand-built Response so no path is left unguarded.
const SECURITY_HEADERS = {
  "Strict-Transport-Security": "max-age=31536000; includeSubDomains; preload",
  "X-Frame-Options": "DENY",
  "X-Content-Type-Options": "nosniff",
  "X-XSS-Protection": "1; mode=block",
  "Referrer-Policy": "strict-origin-when-cross-origin",
  "Permissions-Policy": "camera=(), microphone=(), geolocation=(), payment=()",
  "Content-Security-Policy":
    "default-src 'self'; " +
    "script-src 'self' https://challenges.cloudflare.com; " +
    "style-src 'self'; " +
    "font-src 'self'; " +
    "img-src 'self' data: https://hits.sh; " +
    "media-src 'self'; " +
    "frame-src https://challenges.cloudflare.com; " +
    "connect-src 'self'; " +
    "object-src 'none'; " +
    "frame-ancestors 'none'; " +
    "base-uri 'self'; " +
    "form-action 'self'; " +
    "upgrade-insecure-requests",
  "Cross-Origin-Opener-Policy": "same-origin",
  "X-Permitted-Cross-Domain-Policies": "none",
};

// ── RFC 8288 Link header for agent / crawler discovery ─────────────────────
// Applied to every homepage response (both HTML and Markdown paths).
// Format: comma-separated link-values per RFC 8288 §3.
const LINK_HEADER = [
  // Primary machine-readable site description consumed by LLMs/AI agents
  '</llms.txt>; rel="describedby"; type="text/markdown"',
  // Alternate markdown representation of the homepage (content negotiation)
  '</llms.txt>; rel="alternate"; type="text/markdown"',
  // Sitemap for structured site discovery
  '</sitemap.xml>; rel="sitemap"; type="application/xml"',
  // Crawl policy
  '</robots.txt>; rel="robots-txt"',
  // Vulnerability disclosure contact metadata
  '</.well-known/security.txt>; rel="security"; type="text/plain"',
].join(", ");

// ── Contact form: Turnstile check, then forward to Formspree ───────────────
// The browser posts to /api/contact. The Worker verifies the Turnstile token
// with the secret (a Worker secret, never in the repo), checks the fields,
// and only then forwards the message to Formspree. Nothing private is logged.
const FORMSPREE_ENDPOINT = "https://formspree.io/f/xykdrpbe";
const SITEVERIFY = "https://challenges.cloudflare.com/turnstile/v0/siteverify";
const MAX_BODY_BYTES = 32 * 1024;
const ALLOWED_SERVICES = new Set([
  "", "Financial Accounting & Reporting", "Tax Preparation, Advisory & Planning",
  "Audit Support & Compliance", "Bookkeeping & Payroll", "Virtual CFO & Advisory",
]);

function json(status, body, extra = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      ...SECURITY_HEADERS,
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      ...extra,
    },
  });
}
const fail = (status, message, extra) => json(status, { ok: false, errors: [{ message }] }, extra);

function turnstileSecret(env) {
  // Accept the usual names, so the dashboard secret works whatever it is called.
  return env.TURNSTILE_SECRET_KEY || env.TURNSTILE_SECRET || env.TURNSTILE_KEY || env.SECRET_KEY || "";
}

// The browser HTML-escapes values before sending; undo that for the allowlist check.
const unescapeHtml = s => s.replace(/&amp;/g, "&").replace(/&#x27;/g, "'").replace(/&quot;/g, '"');

function checkFields(f) {
  if (f.name.length < 2 || f.name.length > 200) return "Please enter your full name.";
  if (f.phone.length < 7 || f.phone.length > 40) return "Please enter a valid phone number.";
  if (f.email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(f.email)) return "Please enter a valid email address.";
  if (!ALLOWED_SERVICES.has(unescapeHtml(f.service))) return "Please select a valid service from the list.";
  if (f.message.length > 6000) return "Your message is too long.";
  return null;
}

async function handleContact(request, env, url) {
  if (request.method !== "POST") return fail(405, "Method not allowed.", { Allow: "POST" });
  // Only this site's own pages may post here.
  const origin = request.headers.get("Origin");
  if (origin && origin !== url.origin) return fail(403, "Forbidden.");
  if (Number(request.headers.get("Content-Length") || 0) > MAX_BODY_BYTES) return fail(413, "Your message is too long.");

  let form;
  try {
    form = await request.formData();
  } catch {
    return fail(400, "The form could not be read. Please try again.");
  }
  const field = name => String(form.get(name) ?? "").trim();
  if (field("_gotcha")) return json(200, { ok: true }); // honeypot: pretend success, send nothing

  const token = field("cf-turnstile-response");
  if (!token || token.length > 2048) return fail(400, "Please complete the security check, then send again.");

  const secret = turnstileSecret(env);
  if (!secret) {
    console.error(JSON.stringify({ event: "TURNSTILE_NOT_CONFIGURED" }));
    return fail(503, "The form is unavailable right now. Please email support@knowledgeexcellencecpa.com.");
  }

  let outcome;
  try {
    const body = new FormData();
    body.append("secret", secret);
    body.append("response", token);
    const ip = request.headers.get("CF-Connecting-IP");
    if (ip) body.append("remoteip", ip);
    outcome = await (await fetch(SITEVERIFY, { method: "POST", body })).json();
  } catch {
    console.error(JSON.stringify({ event: "TURNSTILE_VERIFY_UNREACHABLE" }));
    return fail(502, "The security check could not be completed. Please try again.");
  }
  if (!outcome?.success || (outcome.action && outcome.action !== "contact")) {
    console.error(JSON.stringify({ event: "TURNSTILE_REJECTED", codes: (outcome?.["error-codes"] ?? []).slice(0, 3) }));
    return fail(403, "The security check failed. Please press Send message again.");
  }

  const fields = {
    name: field("name"), phone: field("phone"), email: field("email"),
    service: field("service"), message: field("message"),
  };
  const invalid = checkFields(fields);
  if (invalid) return fail(400, invalid);

  const out = new FormData();
  for (const [key, value] of Object.entries(fields)) out.append(key, value);
  out.append("_replyto", fields.email);
  let upstream;
  try {
    upstream = await fetch(env.FORMSPREE_ENDPOINT || FORMSPREE_ENDPOINT, {
      method: "POST",
      body: out,
      headers: { Accept: "application/json", Referer: `${url.origin}/`, Origin: url.origin },
    });
  } catch {
    console.error(JSON.stringify({ event: "FORMSPREE_UNREACHABLE" }));
    return fail(502, "Your message could not be sent. Please email support@knowledgeexcellencecpa.com.");
  }
  if (upstream.ok) return json(200, { ok: true });
  console.error(JSON.stringify({ event: "FORMSPREE_REJECTED", status: upstream.status }));
  const data = await upstream.json().catch(() => ({}));
  const message = Array.isArray(data.errors) && data.errors[0]?.message
    ? String(data.errors[0].message).slice(0, 200)
    : "Your message could not be sent. Please email support@knowledgeexcellencecpa.com.";
  return fail(upstream.status >= 500 ? 502 : 400, message);
}

const site = {
  async fetch(request, env) {
    const url = new URL(request.url);
    const accept = request.headers.get("Accept") ?? "";
    const path = url.pathname;

    if (path === "/api/contact") return handleContact(request, env, url);

    const isRootPage =
      path === "/" || path === "/index.html" || path === "/index";
    const wantsMarkdown = accept.includes("text/markdown");

    // ── Markdown path (AI agents) ──────────────────────────────────────────
    if (isRootPage && wantsMarkdown) {
      const mdRequest = new Request(new URL("/llms.txt", url.origin));
      const mdResponse = await env.ASSETS.fetch(mdRequest);

      if (mdResponse.ok) {
        const body = await mdResponse.text();
        const byteLength = new TextEncoder().encode(body).length;

        return new Response(body, {
          status: 200,
          headers: {
            // Content negotiation headers
            "Content-Type": "text/markdown; charset=utf-8",
            "X-Markdown-Tokens": String(byteLength),
            "Vary": "Accept",
            "Cache-Control": "public, max-age=3600, stale-while-revalidate=86400",
            // RFC 8288 agent-discovery link relations
            "Link": LINK_HEADER,
            // Full security header set — must mirror _headers /*
            ...SECURITY_HEADERS,
          },
        });
      }
      // If llms.txt is somehow missing, fall through to normal asset serving.
    }

    // ── Browser / default path ─────────────────────────────────────────────
    // env.ASSETS.fetch() serves the static file AND applies _headers rules,
    // so security headers arrive automatically. We only inject Vary: Accept
    // on the root to ensure caches store HTML and Markdown variants separately.
    const response = await env.ASSETS.fetch(request);

    if (isRootPage) {
      // Clone headers (which already include all _headers /* security rules)
      // and add Vary + Link without removing anything.
      const newHeaders = new Headers(response.headers);
      newHeaders.set("Vary", "Accept");
      newHeaders.set("Link", LINK_HEADER);
      return new Response(response.body, {
        status: response.status,
        statusText: response.statusText,
        headers: newHeaders,
      });
    }

    if (response.status === 404) {
      const notFoundReq = new Request(new URL("/404.html", url.origin));
      const notFoundRes = await env.ASSETS.fetch(notFoundReq);
      if (notFoundRes.ok) {
        return new Response(notFoundRes.body, {
          status: 404,
          statusText: "Not Found",
          headers: notFoundRes.headers,
        });
      }
    }

    return response;
  },
};

export default {
  async fetch(request, env) {
    try {
      const response = await site.fetch(request, env);
      // /api/contact logs its own failures; this one is for static assets.
      if (response.status >= 500 && !new URL(request.url).pathname.startsWith("/api/")) {
        console.error(JSON.stringify({ event: "ASSET_SERVER_ERROR", status: response.status }));
      }
      return response;
    } catch {
      // Do not log request URLs, headers, bodies or exception messages.
      console.error(JSON.stringify({ event: "ASSET_FETCH_FAILED" }));
      return new Response("Service temporarily unavailable.", {
        status: 503,
        headers: { ...SECURITY_HEADERS, "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" },
      });
    }
  },
};
