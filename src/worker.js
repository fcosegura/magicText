/**
 * magicText Worker: API + static assets + security headers.
 * Workers AI: @cf/meta/llama-3.1-8b-instruct (chat; plain-text output).
 */

const MAX_BODY_BYTES = 48 * 1024;
const MAX_TEXT_CHARS = 10000;
/** @type {const} */
const AI_MODEL = "@cf/meta/llama-3.1-8b-instruct";

const TONE_IDS = new Set([
  "neutral",
  "formal",
  "informal",
  "slack",
  "teams",
  "email",
]);

const SECURITY_HEADERS = {
  "Content-Security-Policy": [
    "default-src 'self'",
    "base-uri 'self'",
    "frame-ancestors 'none'",
    "form-action 'self'",
    "img-src 'self' data:",
    "font-src 'self'",
    "style-src 'self' 'unsafe-inline'",
    "script-src 'self'",
    "connect-src 'self'",
    "upgrade-insecure-requests",
  ].join("; "),
  "Cross-Origin-Opener-Policy": "same-origin",
  "Cross-Origin-Resource-Policy": "same-origin",
  "Referrer-Policy": "strict-origin-when-cross-origin",
  "X-Content-Type-Options": "nosniff",
  "X-Frame-Options": "DENY",
  "Permissions-Policy": "camera=(), microphone=(), geolocation=()",
};

/**
 * @param {Response} res
 * @returns {Response}
 */
function withSecurityHeaders(res) {
  const h = new Headers(res.headers);
  for (const [k, v] of Object.entries(SECURITY_HEADERS)) {
    h.set(k, v);
  }
  return new Response(res.body, { status: res.status, statusText: res.statusText, headers: h });
}

/**
 * @param {string} text
 * @returns {string}
 */
function heuristicBeautify(text) {
  let s = text.replace(/\r\n/g, "\n").trim();
  s = s.replace(/[ \t]+/g, " ");
  s = s.replace(/\n{3,}/g, "\n\n");
  const paras = s.split(/\n\n+/).map((p) => p.trim()).filter(Boolean);
  return paras
    .map((p) => {
      const sentences = p.split(/(?<=[.!?])\s+/);
      return sentences
        .map((sent) => {
          const t = sent.trim();
          if (!t) return "";
          return t.charAt(0).toUpperCase() + t.slice(1);
        })
        .filter(Boolean)
        .join(" ");
    })
    .join("\n\n");
}

/**
 * @param {string} toneId
 * @returns {string}
 */
function toneInstructions(toneId) {
  switch (toneId) {
    case "formal":
      return "Tono formal y profesional. Voseo o tuteo según el original; no cambies el tratamiento salvo error claro.";
    case "informal":
      return "Tono cercano y natural, sin ser irrespetuoso.";
    case "slack":
      return "Estilo mensaje corto en Slack: claro, directo, párrafos breves; sin saludos largos salvo que el original los tenga.";
    case "teams":
      return "Estilo mensaje interno en Microsoft Teams: profesional pero humano, bullets solo si mejoran claridad.";
    case "email":
      return "Estilo correo electrónico: claridad, estructura si ayuda (asunto no incluyas salvo que venga en el texto).";
    case "neutral":
    default:
      return "Tono neutro y claro, adecuado para uso general.";
  }
}

/**
 * @param {unknown} out
 * @returns {string | null}
 */
function extractAiText(out) {
  if (out == null) return null;
  if (typeof out === "string") return out.trim() || null;
  if (typeof out === "object") {
    const o = /** @type {Record<string, unknown>} */ (out);
    if (typeof o.response === "string") return o.response.trim() || null;
    if (typeof o.text === "string") return o.text.trim() || null;
    if (Array.isArray(o.choices) && o.choices[0] && typeof o.choices[0] === "object") {
      const c = /** @type {Record<string, unknown>} */ (o.choices[0]);
      if (typeof c.text === "string") return c.text.trim() || null;
    }
  }
  return null;
}

/**
 * @param {string} s
 * @returns {string}
 */
function stripFenceAndLabels(s) {
  return s
    .replace(/^```[\w]*\n?/m, "")
    .replace(/\n?```$/m, "")
    .replace(/^\s*resultado:\s*/i, "")
    .trim();
}

/**
 * @param {string} raw
 * @param {string} toneId
 * @param {import("@cloudflare/workers-types").Ai} ai
 * @returns {Promise<{ text: string; usedAi: boolean; reason?: string }>}
 */
async function runBeautify(raw, toneId, ai) {
  if (!raw.trim()) {
    return { text: "", usedAi: false, reason: "El texto está vacío." };
  }
  if (raw.length > MAX_TEXT_CHARS) {
    return { text: "", usedAi: false, reason: `Máximo ${MAX_TEXT_CHARS} caracteres.` };
  }

  const system = [
    "Eres un asistente de redacción en español.",
    "Corrige gramática, ortografía y puntuación; mejora claridad y fluidez.",
    toneInstructions(toneId),
    "Devuelve ÚNICAMENTE el texto final en plano: sin Markdown, sin HTML, sin comillas envolventes, sin prefijos tipo 'Texto:'.",
  ].join(" ");

  const user = `Texto a revisar:\n\n${raw}`;

  try {
    const out = await ai.run(AI_MODEL, {
      messages: [
        { role: "system", content: system },
        { role: "user", content: user },
      ],
      max_tokens: 2048,
      temperature: 0.3,
    });
    const extracted = extractAiText(out);
    if (extracted) {
      const cleaned = stripFenceAndLabels(extracted);
      if (cleaned) {
        return { text: cleaned, usedAi: true };
      }
    }
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    return {
      text: heuristicBeautify(raw),
      usedAi: false,
      reason: `IA no disponible (${msg}). Aplicado revisado básico.`,
    };
  }

  return {
    text: heuristicBeautify(raw),
    usedAi: false,
    reason: "La IA no devolvió texto usable. Aplicado revisado básico.",
  };
}

export default {
  /**
   * @param {Request} request
   * @param {{ ASSETS: Fetcher; AI: import("@cloudflare/workers-types").Ai }} env
   */
  async fetch(request, env) {
    const url = new URL(request.url);
    const path = url.pathname;

    if (path.startsWith("/api/")) {
      if (path === "/api/ai/beautify" && request.method === "POST") {
        let bodyText = "";
        try {
          bodyText = await request.text();
        } catch {
          return new Response(
            JSON.stringify({ text: "", tone: "neutral", usedAi: false, reason: "No se pudo leer el cuerpo." }),
            { status: 400, headers: { "Content-Type": "application/json; charset=utf-8", ...SECURITY_HEADERS } },
          );
        }
        if (bodyText.length > MAX_BODY_BYTES) {
          return new Response(
            JSON.stringify({ text: "", tone: "neutral", usedAi: false, reason: "Cuerpo demasiado grande." }),
            { status: 413, headers: { "Content-Type": "application/json; charset=utf-8", ...SECURITY_HEADERS } },
          );
        }

        /** @type {{ text?: string; tone?: string }} */
        let parsed;
        try {
          parsed = JSON.parse(bodyText);
        } catch {
          return new Response(
            JSON.stringify({ text: "", tone: "neutral", usedAi: false, reason: "JSON inválido." }),
            { status: 400, headers: { "Content-Type": "application/json; charset=utf-8", ...SECURITY_HEADERS } },
          );
        }

        const raw = typeof parsed.text === "string" ? parsed.text : "";
        const tone =
          typeof parsed.tone === "string" && TONE_IDS.has(parsed.tone) ? parsed.tone : "neutral";

        let result;
        try {
          result = await runBeautify(raw, tone, env.AI);
        } catch (e) {
          const msg = e instanceof Error ? e.message : String(e);
          result = { text: "", usedAi: false, reason: msg };
        }

        return new Response(JSON.stringify({ ...result, tone }), {
          status: 200,
          headers: { "Content-Type": "application/json; charset=utf-8", ...SECURITY_HEADERS },
        });
      }

      return new Response(JSON.stringify({ error: "Not found" }), {
        status: 404,
        headers: { "Content-Type": "application/json; charset=utf-8", ...SECURITY_HEADERS },
      });
    }

    if (!env.ASSETS) {
      return new Response("ASSETS binding missing", { status: 500 });
    }

    const assetRes = await env.ASSETS.fetch(request);
    return withSecurityHeaders(assetRes);
  },
};
