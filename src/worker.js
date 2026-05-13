/**
 * magicText Worker: API + static assets + security headers.
 *
 * Text transforms: Workers AI `google/gemini-3-flash` (proxied; gateway id default `default`) with
 * Llama fallback. Optional HTTP AI Gateway compat path if there is no AI binding but gateway vars exist.
 *
 * @see https://developers.cloudflare.com/ai/models/google/gemini-3-flash/
 */

const MAX_BODY_BYTES = 48 * 1024;
const MAX_TEXT_CHARS = 10000;
/** @type {const} */
const WORKERS_AI_MODEL = "@cf/meta/llama-3.1-8b-instruct";
/** Proxied Gemini on Workers AI (same id in compat API). */
const GEMINI_MODEL_ID = "google/gemini-3-flash";

const TONE_IDS = new Set([
  "neutral",
  "formal",
  "informal",
  "slack",
  "teams",
  "email",
]);

const MODE_IDS = new Set(["beautify", "expand"]);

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
      return "Formal, professional register. Keep the original's formality level and address forms (e.g., tú/usted, vos, you) unless clearly wrong.";
    case "informal":
      return "Warm, natural, conversational tone without being disrespectful.";
    case "slack":
      return "Slack-style message: clear, direct, short paragraphs; no long greetings unless the original has them.";
    case "teams":
      return "Internal Microsoft Teams style: professional but human; use bullets only if they improve clarity.";
    case "email":
      return "Email style: clear structure when it helps; do not add a subject line unless it appears in the input.";
    case "neutral":
    default:
      return "Neutral, clear tone suitable for general use.";
  }
}

/**
 * @returns {string}
 */
function languageMirrorRule() {
  return [
    "Language: write the entire answer in the same language as the user's text.",
    "If the input is Spanish, output Spanish only; if English, English only; for any other language, mirror that language.",
    "Do not translate the content to another language.",
  ].join(" ");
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
    if (Array.isArray(o.candidates) && o.candidates[0] && typeof o.candidates[0] === "object") {
      const cand = /** @type {Record<string, unknown>} */ (o.candidates[0]);
      const content = cand.content;
      if (content && typeof content === "object") {
        const parts = /** @type {Record<string, unknown>} */ (content).parts;
        if (Array.isArray(parts)) {
          const chunks = [];
          for (const p of parts) {
            if (p && typeof p === "object" && typeof /** @type {Record<string, unknown>} */ (p).text === "string") {
              chunks.push(/** @type {Record<string, unknown>} */ (p).text);
            }
          }
          const joined = chunks.join("").trim();
          if (joined) return joined;
        }
      }
    }
    if (Array.isArray(o.choices) && o.choices[0] && typeof o.choices[0] === "object") {
      const c = /** @type {Record<string, unknown>} */ (o.choices[0]);
      if (typeof c.text === "string") return c.text.trim() || null;
      const msg = c.message;
      if (msg && typeof msg === "object") {
        const m = /** @type {Record<string, unknown>} */ (msg);
        if (typeof m.content === "string") return m.content.trim() || null;
      }
    }
  }
  return null;
}

/**
 * Gemini 3 Flash via Workers AI binding (proxied through AI Gateway billing).
 *
 * @param {{ AI?: import("@cloudflare/workers-types").Ai } & Record<string, unknown>} env
 * @param {string} system
 * @param {string} user
 * @param {number} maxOutputTokens
 * @param {number} temperature
 */
async function runGeminiViaWorkersAi(env, system, user, maxOutputTokens, temperature) {
  const ai = env.AI;
  if (!ai) {
    throw new Error("AI binding required");
  }

  const gatewayId =
    typeof env.AI_GATEWAY_ID === "string" && env.AI_GATEWAY_ID.trim()
      ? env.AI_GATEWAY_ID.trim()
      : "default";

  /** @type {Record<string, unknown>} */
  const input = {
    contents: [
      {
        role: "user",
        parts: [{ text: user }],
      },
    ],
    systemInstruction: {
      parts: [{ text: system }],
    },
    generationConfig: {
      temperature,
      maxOutputTokens: maxOutputTokens,
    },
  };

  return await ai.run(GEMINI_MODEL_ID, input, {
    gateway: { id: gatewayId },
  });
}

/**
 * @param {Record<string, unknown>} env
 * @returns {boolean}
 */
function isAiGatewayConfigured(env) {
  const account =
    (typeof env.CF_ACCOUNT_ID === "string" && env.CF_ACCOUNT_ID.trim()) ||
    (typeof env.CLOUDFLARE_ACCOUNT_ID === "string" && env.CLOUDFLARE_ACCOUNT_ID.trim()) ||
    "";
  const gateway = typeof env.AI_GATEWAY_ID === "string" ? env.AI_GATEWAY_ID.trim() : "";
  const aig =
    (typeof env.CF_AIG_TOKEN === "string" && env.CF_AIG_TOKEN.trim()) ||
    (typeof env.AI_GATEWAY_TOKEN === "string" && env.AI_GATEWAY_TOKEN.trim()) ||
    "";
  return Boolean(account && gateway && aig);
}

/**
 * @param {Record<string, unknown>} env
 * @returns {{ accountId: string; gatewayId: string; aigToken: string }}
 */
function aiGatewayCredentials(env) {
  const accountId =
    (typeof env.CF_ACCOUNT_ID === "string" && env.CF_ACCOUNT_ID.trim()) ||
    (typeof env.CLOUDFLARE_ACCOUNT_ID === "string" && env.CLOUDFLARE_ACCOUNT_ID.trim()) ||
    "";
  const gatewayId = typeof env.AI_GATEWAY_ID === "string" ? env.AI_GATEWAY_ID.trim() : "";
  const aigToken =
    (typeof env.CF_AIG_TOKEN === "string" && env.CF_AIG_TOKEN.trim()) ||
    (typeof env.AI_GATEWAY_TOKEN === "string" && env.AI_GATEWAY_TOKEN.trim()) ||
    "";
  return { accountId, gatewayId, aigToken };
}

/**
 * @param {Record<string, unknown>} env
 * @param {Array<{ role: string; content: string }>} messages
 * @param {number} maxTokens
 * @param {number} temperature
 * @returns {Promise<unknown>}
 */
async function chatCompletionsViaAiGateway(env, messages, maxTokens, temperature) {
  const { accountId, gatewayId, aigToken } = aiGatewayCredentials(env);
  const url = `https://gateway.ai.cloudflare.com/v1/${encodeURIComponent(accountId)}/${encodeURIComponent(gatewayId)}/compat/chat/completions`;

  const headers = /** @type {Record<string, string>} */ ({
    "cf-aig-authorization": `Bearer ${aigToken}`,
    "Content-Type": "application/json",
  });
  const googleKey =
    typeof env.GOOGLE_AI_STUDIO_API_KEY === "string" ? env.GOOGLE_AI_STUDIO_API_KEY.trim() : "";
  if (googleKey) {
    headers.Authorization = `Bearer ${googleKey}`;
  }

  const res = await fetch(url, {
    method: "POST",
    headers,
    body: JSON.stringify({
      model: GEMINI_MODEL_ID,
      messages,
      max_tokens: maxTokens,
      temperature,
    }),
  });

  const text = await res.text();
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Error(`AI Gateway: HTTP ${res.status}, body no es JSON`);
  }
  if (!res.ok) {
    const errObj = /** @type {Record<string, unknown>} */ (parsed);
    const msg =
      typeof errObj.error === "object" && errObj.error !== null
        ? JSON.stringify(errObj.error)
        : typeof errObj.message === "string"
          ? errObj.message
          : text.slice(0, 500);
    throw new Error(`AI Gateway: HTTP ${res.status} — ${msg}`);
  }
  return parsed;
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
    .replace(/^\s*result:\s*/i, "")
    .trim();
}

/**
 * @param {string} raw
 * @param {string} toneId
 * @param {"beautify" | "expand"} modeId
 * @param {{ ASSETS: Fetcher; AI?: import("@cloudflare/workers-types").Ai } & Record<string, unknown>} env
 * @returns {Promise<{ text: string; usedAi: boolean; reason?: string }>}
 */
async function runTextTransform(raw, toneId, modeId, env) {
  if (!raw.trim()) {
    return { text: "", usedAi: false, reason: "El texto está vacío." };
  }
  if (raw.length > MAX_TEXT_CHARS) {
    return { text: "", usedAi: false, reason: `Máximo ${MAX_TEXT_CHARS} caracteres.` };
  }

  const sharedOutputRules =
    "Return ONLY the final plain text: no Markdown, no HTML, no wrapping quotes, no labels like 'Texto:' or 'Text:'.";

  const systemParts =
    modeId === "expand"
      ? [
          "You are a writing assistant.",
          "Expand and elaborate on the user's text: add helpful detail, examples, or clarification where it fits naturally.",
          "Preserve the core message and intent; do not invent facts or contradict the original.",
          toneInstructions(toneId),
          languageMirrorRule(),
          sharedOutputRules,
        ]
      : [
          "You are a writing assistant.",
          "Correct grammar, spelling, and punctuation; improve clarity and flow.",
          toneInstructions(toneId),
          languageMirrorRule(),
          sharedOutputRules,
        ];

  const system = systemParts.join(" ");

  const user =
    modeId === "expand"
      ? `Text to expand (keep the same language in your reply):\n\n${raw}`
      : `Text to revise:\n\n${raw}`;

  const maxTokens = modeId === "expand" ? 3072 : 2048;
  const temperature = modeId === "expand" ? 0.45 : 0.3;

  const messages = [
    { role: "system", content: system },
    { role: "user", content: user },
  ];

  try {
    let out;
    if (env.AI) {
      try {
        out = await runGeminiViaWorkersAi(env, system, user, maxTokens, temperature);
      } catch {
        out = undefined;
      }
      if (!extractAiText(out ?? null)) {
        out = await env.AI.run(WORKERS_AI_MODEL, {
          messages,
          max_tokens: maxTokens,
          temperature,
        });
      }
    } else if (isAiGatewayConfigured(env)) {
      out = await chatCompletionsViaAiGateway(env, messages, maxTokens, temperature);
    } else {
      throw new Error(
        "Sin binding AI. Opcional: configura CF_ACCOUNT_ID, AI_GATEWAY_ID y CF_AIG_TOKEN para el modo solo-gateway.",
      );
    }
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
      text: modeId === "expand" ? raw.replace(/\r\n/g, "\n").trim() : heuristicBeautify(raw),
      usedAi: false,
      reason:
        modeId === "expand"
          ? `IA no disponible (${msg}). Se devolvió el texto sin expandir.`
          : `IA no disponible (${msg}). Aplicado revisado básico.`,
    };
  }

  return {
    text: modeId === "expand" ? raw.replace(/\r\n/g, "\n").trim() : heuristicBeautify(raw),
    usedAi: false,
    reason:
      modeId === "expand"
        ? "La IA no devolvió texto usable. Se devolvió el texto sin expandir."
        : "La IA no devolvió texto usable. Aplicado revisado básico.",
  };
}

export default {
  /**
   * @param {Request} request
   * @param {{ ASSETS: Fetcher; AI?: import("@cloudflare/workers-types").Ai } & Record<string, unknown>} env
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

        /** @type {{ text?: string; tone?: string; mode?: string }} */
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
        const mode =
          typeof parsed.mode === "string" && MODE_IDS.has(parsed.mode) ? parsed.mode : "beautify";

        let result;
        try {
          result = await runTextTransform(raw, tone, mode, env);
        } catch (e) {
          const msg = e instanceof Error ? e.message : String(e);
          result = { text: "", usedAi: false, reason: msg };
        }

        return new Response(JSON.stringify({ ...result, tone, mode }), {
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
