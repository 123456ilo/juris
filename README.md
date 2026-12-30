# Juris — Legal Document Assistant

A local-first prototype for contract screening, compliance Q&A, and starter document drafting. The frontend runs in a browser; a small Node.js server serves the app and can securely proxy Gemini requests without exposing the API key to browser JavaScript.

## Run locally

1. Install Node.js 18.17 or newer (the LTS release is recommended). npm is included with Node.js.
2. Open this project folder in VS Code.
3. In the VS Code terminal, run `npm start`.
4. Open `http://127.0.0.1:3000` in your browser.

Stop the server with Ctrl+C in the terminal. You do not need to install project packages: the local server uses Node.js built-in modules.

## Publish a private demo URL (Render)

The repository includes a Render Blueprint in `render.yaml` to create a free Node web service with basic password protection. The free service can sleep when idle and may take a little while to wake up.

1. Create a private GitHub repository and upload the project files. Do **not** upload `.env` or any API key. Keep `server.js`, `package.json`, `render.yaml`, and the frontend files at the repository root.
2. Sign in to Render, choose **New → Blueprint**, and connect that GitHub repository.
3. Review the Blueprint and deploy. Render generates an `APP_PASSWORD`; copy it from the service's environment settings. The HTTP Basic Auth username is `juris`.
4. Use the `https://...onrender.com` address shown by Render. When prompted, enter username `juris` and the generated password.

Keep the repository private. The deployment is password-protected, but this prototype is not production-ready for confidential legal documents or broad public use. To use a custom domain later, register a domain with a registrar, add it under the Render service's **Settings → Custom Domains**, and configure the DNS records Render provides. HTTPS is provided by the hosting platform for its supported domains.

## Optional: enable Gemini AI

1. Create a Google Gemini API key through Google's AI developer service.
2. Locally: copy `.env.example` to `.env`, add the key after `GEMINI_API_KEY=`, then restart `npm start`.
3. On Render: add `GEMINI_API_KEY` in the service's environment settings, save, and redeploy.

The server reads the key from `.env` and never sends it to browser code. Keep `.env` private; it is excluded by `.gitignore`. Without a key, document analysis uses basic text-pattern checks, chat provides a general non-authoritative fallback, and the generator uses a generic template.

## Document processing

- Text files are read locally. PDFs are parsed in-browser; scanned PDFs and images use OCR libraries downloaded from third-party CDNs.
- The optional Gemini feature sends the question, extracted contract text, or drafting details from your browser to this local server, which forwards the request to Google's Gemini API. Review Google's terms and privacy practices before submitting sensitive information.
- Internet access is needed to download OCR libraries and fonts.

## Important limitations

There is no account system, official legal-source retrieval, jurisdiction-specific legal validation, or production-grade authentication. The demo's single shared Basic Auth password is only a simple access barrier, not individual user accounts or an authorization system. AI output and pattern-based risk indicators can be incomplete or incorrect. They are not legal advice and do not replace review by a qualified lawyer in the relevant jurisdiction. Having a public URL or custom domain does not constitute legal, regulatory, or professional recognition or authorization.

This is a local prototype, not a production-ready legal product. A public deployment would need robust authentication, rate limiting, monitoring, privacy/retention controls, abuse prevention, authoritative source retrieval with citations, testing, and jurisdiction-specific legal review. Do not expose the local API server publicly as-is.
