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

// ── Contact form backend ───────────────────────────────────────────────────
// The browser posts to /api/contact. The Worker verifies the Turnstile token
// with the secret (a Worker secret, never in the repo), checks the fields, and
// emails the enquiry to the firm through Cloudflare Email Service (the EMAIL
// send_email binding in wrangler.toml). No third party sees the message.
// Nothing private is logged: events carry codes only, never names or text.
const SITEVERIFY = "https://challenges.cloudflare.com/turnstile/v0/siteverify";
const MAX_BODY_BYTES = 32 * 1024;
const FALLBACK = "Your message could not be sent. Please email support@knowledgeexcellencecpa.com.";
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

// Older cached copies of script.js HTML-escaped values before sending; undo that.
const unescapeHtml = s => s.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"')
  .replace(/&#x27;/g, "'").replace(/&#x60;/g, "`").replace(/&amp;/g, "&");
const escapeHtml = s => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
  .replace(/"/g, "&quot;").replace(/'/g, "&#39;");
// One line, no control characters: safe for a subject line.
// eslint-disable-next-line no-control-regex -- stripping control characters is the point
const oneLine = s => s.replace(/[\u0000-\u001f\u007f]+/g, " ").trim();

function checkFields(f) {
  if (f.name.length < 2 || f.name.length > 80 || !/^[\p{L}\s'.-]+$/u.test(f.name)) return "Please enter your full name (letters only).";
  if (f.phone.length < 7 || f.phone.length > 20 || !/^\+?[0-9\s()-]+$/.test(f.phone)) return "Please enter a valid phone number.";
  if (f.email.length > 254 || !/^[^\s@<>,;"]+@[^\s@<>,;"]+\.[^\s@<>,;"]+$/.test(f.email)) return "Please enter a valid email address.";
  if (!ALLOWED_SERVICES.has(f.service)) return "Please select a valid service from the list.";
  if (f.message.length > 2000) return "Your message must be 2,000 characters or fewer.";
  return null;
}

function buildEmail(f, env) {
  const service = f.service || "Not specified";
  const sent = new Date().toLocaleString("en-IN", { timeZone: "Asia/Kolkata", dateStyle: "medium", timeStyle: "short" }) + " IST";
  const rows = [["Name", f.name], ["Email", f.email], ["Phone", f.phone], ["Service", service], ["Received", sent]];
  const text = rows.map(([k, v]) => `${k}: ${v}`).join("\n") +
    `\n\nMessage:\n${f.message || "(no message)"}\n\nReply to this email to answer ${f.name} directly.\n`;
  const html = `<!doctype html><html><body style="margin:0;padding:24px;background:#f4f1ea;font-family:Arial,Helvetica,sans-serif;color:#1d3a44">
<table role="presentation" width="100%" style="max-width:600px;margin:0 auto;background:#ffffff;border-radius:8px;border-collapse:separate;padding:24px">
<tr><td style="font-size:18px;font-weight:bold;padding-bottom:16px">New enquiry from the website</td></tr>
${rows.map(([k, v]) => `<tr><td style="padding:4px 0;font-size:14px"><strong style="display:inline-block;width:90px;color:#62665e">${k}</strong>${escapeHtml(v)}</td></tr>`).join("\n")}
<tr><td style="padding-top:16px;font-size:14px;color:#62665e"><strong>Message</strong></td></tr>
<tr><td style="padding-top:6px;font-size:14px;line-height:1.5;white-space:pre-wrap">${escapeHtml(f.message || "(no message)")}</td></tr>
<tr><td style="padding-top:20px;font-size:12px;color:#62665e">Reply to this email to answer ${escapeHtml(f.name)} directly.</td></tr>
</table></body></html>`;
  return {
    from: { email: env.CONTACT_FROM, name: "KECPA website" },
    to: env.CONTACT_TO,
    replyTo: f.email,
    subject: oneLine(`New enquiry: ${f.name} · ${service}`).slice(0, 200),
    text,
    html,
  };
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
  const field = name => unescapeHtml(String(form.get(name) ?? "")).trim();
  if (field("_gotcha")) return json(200, { ok: true }); // honeypot: pretend success, send nothing

  const token = field("cf-turnstile-response");
  if (!token || token.length > 2048) return fail(400, "Please complete the security check, then send again.");

  const secret = turnstileSecret(env);
  if (!secret || !env.EMAIL || !env.CONTACT_TO || !env.CONTACT_FROM) {
    console.error(JSON.stringify({ event: "CONTACT_NOT_CONFIGURED", turnstile: !!secret, email: !!env.EMAIL }));
    return fail(503, "The form is unavailable right now. Please email support@knowledgeexcellencecpa.com.");
  }

  // Check the fields first: a bad field should not spend the visitor's token.
  const fields = {
    name: field("name"), phone: field("phone"), email: field("email"),
    service: field("service"), message: field("message"),
  };
  const invalid = checkFields(fields);
  if (invalid) return fail(400, invalid);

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

  try {
    await env.EMAIL.send(buildEmail(fields, env));
  } catch (err) {
    console.error(JSON.stringify({ event: "EMAIL_SEND_FAILED", code: typeof err?.code === "string" ? err.code : "UNKNOWN" }));
    return fail(502, FALLBACK);
  }
  return json(200, { ok: true });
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
