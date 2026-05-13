const TONES = ["neutral", "formal", "informal", "slack", "teams", "email"];

/**
 * @param {string} text
 * @param {string} tone
 * @returns {Promise<{ text: string; usedAi: boolean; tone: string; reason?: string }>}
 */
export async function beautify(text, tone) {
  const safeTone = TONES.includes(tone) ? tone : "neutral";
  const res = await fetch("/api/ai/beautify", {
    method: "POST",
    credentials: "same-origin",
    headers: { "Content-Type": "application/json; charset=utf-8" },
    body: JSON.stringify({ text, tone: safeTone }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const reason = typeof data.reason === "string" ? data.reason : `Error ${res.status}`;
    return { text: "", usedAi: false, tone: safeTone, reason };
  }
  return {
    text: typeof data.text === "string" ? data.text : "",
    usedAi: Boolean(data.usedAi),
    tone: typeof data.tone === "string" ? data.tone : safeTone,
    reason: typeof data.reason === "string" ? data.reason : undefined,
  };
}

export { TONES };
