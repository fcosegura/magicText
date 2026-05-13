import { useCallback, useEffect, useMemo, useState } from "react";
import { beautify, MODES, TONES } from "./api.js";

const LS = {
  tone: "magictext_tone",
  mode: "magictext_mode",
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

const MODE_LABELS = {
  beautify: "Embellecer y revisar",
  expand: "Expandir texto",
};

export default function App() {
  const [tone, setTone] = useState(() => {
    const t = loadPref(LS.tone, "neutral");
    return TONES.includes(t) ? t : "neutral";
  });
  const [mode, setMode] = useState(() => {
    const m = loadPref(LS.mode, "beautify");
    return MODES.includes(m) ? m : "beautify";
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
      localStorage.setItem(LS.mode, mode);
    } catch {
      /* ignore */
    }
  }, [mode]);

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
      setHint(mode === "expand" ? "Escribe algo para expandir." : "Escribe algo para revisar.");
      return;
    }
    setLoading(true);
    setHint("");
    try {
      const res = await beautify(text, tone, mode);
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
  }, [sourceText, tone, mode]);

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
    <div className="app">
      <header className="app-header">
        <div className="app-header__title-row">
          <span className="app-mark" aria-hidden />
          <h1>magicText</h1>
        </div>
        <p className="sub">
          Revisa o expande texto con IA; la salida sigue el idioma de tu entrada. Resultado en texto plano.
        </p>
      </header>

      <section className="panel panel--settings" aria-label="Opciones">
        <div className="field-row">
          <div className="field">
            <label className="field-label" htmlFor="mode">
              Acción
            </label>
            <select id="mode" value={mode} onChange={(e) => setMode(e.target.value)}>
              {MODES.map((id) => (
                <option key={id} value={id}>
                  {MODE_LABELS[id] ?? id}
                </option>
              ))}
            </select>
          </div>
          <div className="field">
            <label className="field-label" htmlFor="tone">
              Tono / contexto
            </label>
            <select id="tone" value={tone} onChange={(e) => setTone(e.target.value)}>
              {TONES.map((id) => (
                <option key={id} value={id}>
                  {TONE_LABELS[id] ?? id}
                </option>
              ))}
            </select>
          </div>
        </div>

        <label className="checkbox">
          <input
            type="checkbox"
            checked={useOutputAsInput}
            onChange={(e) => setUseOutputAsInput(e.target.checked)}
          />
          <span>Usar el resultado como base para la siguiente revisión</span>
        </label>
      </section>

      <div className="workspace">
        <section className="panel panel--editor" aria-label="Entrada">
          <div className="field field--grow">
            <label className="field-label" htmlFor="input">
              Tu texto
            </label>
            <textarea
              id="input"
              className="textarea-grow"
              value={input}
              onChange={(e) => setInput(e.target.value)}
              placeholder="Pega o escribe el texto aquí…"
              spellCheck
              disabled={useOutputAsInput}
            />
            {useOutputAsInput ? (
              <p className="hint hint--inline">Se enviará el resultado de la derecha como entrada.</p>
            ) : null}
          </div>

          <div className="actions">
            <button type="button" className="btn-primary" disabled={loading} onClick={() => void runBeautify()}>
              {loading
                ? mode === "expand"
                  ? "Expandiendo…"
                  : "Revisando…"
                : mode === "expand"
                  ? "Expandir texto"
                  : "Embellecer"}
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
        </section>

        <section className="panel panel--result" aria-label="Salida">
          <div className="output-toolbar">
            <label className="field-label field-label--inline" htmlFor="output">
              Resultado
            </label>
            <button
              type="button"
              className="btn-secondary btn-compact"
              disabled={!output.trim()}
              onClick={() => void copyOutput()}
            >
              {copyState === "ok" ? "Copiado" : copyState === "fail" ? "No se pudo copiar" : "Copiar"}
            </button>
          </div>
          <textarea id="output" className="textarea-grow" value={output} readOnly placeholder="El texto revisado aparecerá aquí…" />
        </section>
      </div>

      {hint ? (
        <p className="hint warn hint--banner" role="status">
          {hint}
        </p>
      ) : null}
    </div>
  );
}
