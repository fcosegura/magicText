import { useCallback, useEffect, useMemo, useState } from "react";
import { beautify, TONES } from "./api.js";

const LS = {
  tone: "magictext_tone",
  input: "magictext_input",
  output: "magictext_output",
  useOutput: "magictext_use_output_as_input",
};

function loadPref(key, fallback) {
  if (typeof window === "undefined") return fallback;
  try {
    const v = localStorage.getItem(key);
    return v != null ? v : fallback;
  } catch {
    return fallback;
  }
}

const TONE_LABELS = {
  neutral: "Neutro",
  formal: "Formal",
  informal: "Informal",
  slack: "Slack",
  teams: "Microsoft Teams",
  email: "Correo electrónico",
};

export default function App() {
  const [tone, setTone] = useState(() => {
    const t = loadPref(LS.tone, "neutral");
    return TONES.includes(t) ? t : "neutral";
  });
  const [input, setInput] = useState(() => loadPref(LS.input, ""));
  const [output, setOutput] = useState(() => loadPref(LS.output, ""));
  const [useOutputAsInput, setUseOutputAsInput] = useState(() => loadPref(LS.useOutput, "0") === "1");
  const [loading, setLoading] = useState(false);
  const [hint, setHint] = useState("");
  const [copyState, setCopyState] = useState("idle");

  useEffect(() => {
    try {
      localStorage.setItem(LS.tone, tone);
    } catch {
      /* ignore */
    }
  }, [tone]);

  useEffect(() => {
    try {
      localStorage.setItem(LS.input, input);
    } catch {
      /* ignore */
    }
  }, [input]);

  useEffect(() => {
    try {
      localStorage.setItem(LS.output, output);
    } catch {
      /* ignore */
    }
  }, [output]);

  useEffect(() => {
    try {
      localStorage.setItem(LS.useOutput, useOutputAsInput ? "1" : "0");
    } catch {
      /* ignore */
    }
  }, [useOutputAsInput]);

  const sourceText = useMemo(() => {
    if (useOutputAsInput && output.trim()) return output;
    return input;
  }, [useOutputAsInput, output, input]);

  const runBeautify = useCallback(async () => {
    const text = sourceText.trim();
    if (!text) {
      setHint("Escribe algo para revisar.");
      return;
    }
    setLoading(true);
    setHint("");
    try {
      const res = await beautify(text, tone);
      setOutput(res.text);
      if (res.reason) {
        setHint(res.usedAi ? "" : res.reason);
      } else {
        setHint("");
      }
    } catch (e) {
      setHint(e instanceof Error ? e.message : "Error de red.");
    } finally {
      setLoading(false);
    }
  }, [sourceText, tone]);

  const copyOutput = useCallback(async () => {
    const t = output.trim();
    if (!t) return;
    try {
      await navigator.clipboard.writeText(t);
      setCopyState("ok");
      setTimeout(() => setCopyState("idle"), 2000);
    } catch {
      try {
        const ta = document.createElement("textarea");
        ta.value = t;
        ta.style.position = "fixed";
        ta.style.left = "-9999px";
        document.body.appendChild(ta);
        ta.select();
        document.execCommand("copy");
        document.body.removeChild(ta);
        setCopyState("ok");
        setTimeout(() => setCopyState("idle"), 2000);
      } catch {
        setCopyState("fail");
        setTimeout(() => setCopyState("idle"), 2500);
      }
    }
  }, [output]);

  return (
    <div className="stack">
      <header>
        <h1>magicText</h1>
        <p className="sub">Revisa gramática, ortografía y tono con IA. Salida en texto plano.</p>
      </header>

      <div>
        <label htmlFor="tone">Tono / contexto</label>
        <select id="tone" value={tone} onChange={(e) => setTone(e.target.value)}>
          {TONES.map((id) => (
            <option key={id} value={id}>
              {TONE_LABELS[id] ?? id}
            </option>
          ))}
        </select>
      </div>

      <label className="checkbox">
        <input
          type="checkbox"
          checked={useOutputAsInput}
          onChange={(e) => setUseOutputAsInput(e.target.checked)}
        />
        Usar el resultado como base para la siguiente revisión
      </label>

      <div>
        <label htmlFor="input">Tu texto</label>
        <textarea
          id="input"
          value={input}
          onChange={(e) => setInput(e.target.value)}
          placeholder="Pega o escribe el texto aquí…"
          spellCheck
          disabled={useOutputAsInput}
        />
        {useOutputAsInput ? (
          <p className="hint">Se enviará el bloque de resultado (abajo) como entrada.</p>
        ) : null}
      </div>

      <div className="row">
        <button type="button" className="btn-primary" disabled={loading} onClick={() => void runBeautify()}>
          {loading ? "Revisando…" : "Embellecer"}
        </button>
        <button
          type="button"
          className="btn-secondary"
          disabled={loading || !output.trim()}
          onClick={() => void runBeautify()}
        >
          Reescribir de nuevo
        </button>
      </div>

      <div>
        <label htmlFor="output">Resultado</label>
        <textarea id="output" value={output} readOnly placeholder="El texto revisado aparecerá aquí…" />
      </div>

      <div className="row">
        <button type="button" className="btn-secondary" disabled={!output.trim()} onClick={() => void copyOutput()}>
          {copyState === "ok" ? "Copiado" : copyState === "fail" ? "No se pudo copiar" : "Copiar resultado"}
        </button>
      </div>

      {hint ? (
        <p className="hint warn" role="status">
          {hint}
        </p>
      ) : null}
    </div>
  );
}
