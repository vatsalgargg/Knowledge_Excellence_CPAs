# KECPA Website — Architecture

## Stack
Existing static HTML, CSS, JavaScript, Vite; native CSS 3D transforms and lightweight requestAnimationFrame scroll effects.

## System boundaries
- Static HTML retains all business content and SEO. index.css owns the visual system; script.js owns navigation, motion and existing form handling.
- CSS transform-style: preserve-3d renders the growth sculpture without a graphics dependency. One scheduled animation frame batches geometry reads before numeric style writes. No continuous idle loop or scroll hijacking.
- Vite builds the same entry point; existing Cloudflare Worker remains the production boundary. .assetsignore excludes internal docs and test artifacts from root-directory assets.
- Existing external services: Google Fonts, Font Awesome CSS/fonts, hits.sh visitor badge and Cloudflare Turnstile on the contact form.
- The Worker route /api/contact is the only input boundary. It verifies the Turnstile token with a Worker secret, validates the fields, and emails the enquiry to the firm through the Cloudflare Email Service binding (EMAIL), which can only send to one fixed address. No database, authentication or file upload exists.

## Data classification
- Website copy and graphics are public. Contact name, email, phone and message are personal data sent to the Worker only on user submission and delivered by email to the firm; the Worker stores nothing.
- localStorage contains only a form submission timestamp; a memory fallback handles denied storage. The partner popup stores nothing and opens on every load; the firm name typed into the popup stays in the page and reaches the Worker only if the visitor submits the contact form. No financial records or API credentials are introduced.
- Retention is the firm mailbox (support@) only; Worker logs carry event codes, never field values.

## Security architecture
- Existing HTTPS, CSP, frame and referrer headers remain intact. Client form validation, honeypot and best-effort cooldown retained; the Worker enforces Turnstile, origin, size and field checks server-side.
- Motion has no user-provided strings, eval, network calls or HTML sinks. Errors use textContent; button HTML is fixed text.
- QA uses fictional form data and intercepts every /api/contact request. Script accepts a locally installed Playwright through PLAYWRIGHT_PATH.
