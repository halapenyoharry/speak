import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import type { IDockviewPanelProps } from "dockview-react";
import { useSpeakStore } from "../store";
import type { PlaybackTarget } from "../types";

export interface SynthesizePanelParams {
  target?: PlaybackTarget;
  raw?: boolean;
  clipboard?: boolean;
}

export function SynthesizePanel(props: IDockviewPanelProps<SynthesizePanelParams>) {
  const {
    schema,
    selectedEngine,
    selectedVoice,
    setEngineAndVoice,
    isRunning,
    runSynthesize,
  } = useSpeakStore();

  const [text, setText] = useState<string>(
    "All systems nominal, captain. Visual telemetry is online and tracking word by word.",
  );
  const [rawFlag, setRawFlag] = useState<boolean>(Boolean(props.params?.raw ?? true));
  const [clipFlag, setClipFlag] = useState<boolean>(Boolean(props.params?.clipboard ?? false));
  const [target, setTarget] = useState<PlaybackTarget>(props.params?.target ?? "browser");
  const [errorMsg, setErrorMsg] = useState<string>("");
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);

  useEffect(() => {
    if (props.params?.target && props.params.target !== target) {
      setTarget(props.params.target);
    }
    if (typeof props.params?.raw === "boolean" && props.params.raw !== rawFlag) {
      setRawFlag(props.params.raw);
    }
    if (typeof props.params?.clipboard === "boolean" && props.params.clipboard !== clipFlag) {
      setClipFlag(props.params.clipboard);
    }
  }, [props.params?.clipboard, props.params?.raw, props.params?.target]);

  const availableVoices = useMemo(() => {
    if (!schema) return [];
    return schema.personas.filter((p) => p.realizations.includes(selectedEngine));
  }, [schema, selectedEngine]);

  const realizationSummary = useMemo(() => {
    if (!schema) return selectedEngine;
    const persona = schema.personas.find((p) => p.id === selectedVoice);
    const detail = persona?.realization_details?.[selectedEngine];
    const rName = detail?.voice || (detail?.blend ? "blend" : selectedEngine);
    return `${selectedEngine} → ${rName}`;
  }, [schema, selectedEngine, selectedVoice]);

  const updateTarget = (next: PlaybackTarget) => {
    setTarget(next);
    props.api.updateParameters({ target: next });
  };

  const toggleRaw = () => {
    const next = !rawFlag;
    setRawFlag(next);
    props.api.updateParameters({ raw: next });
  };

  const toggleClip = () => {
    const next = !clipFlag;
    setClipFlag(next);
    props.api.updateParameters({ clipboard: next });
  };

  const handleInsertTag = (tag: string) => {
    if (!tag) return;
    const el = textareaRef.current;
    const start = el?.selectionStart ?? text.length;
    const end = el?.selectionEnd ?? text.length;
    const nextText = `${text.slice(0, start)}${tag} ${text.slice(end)}`;
    setText(nextText);
    requestAnimationFrame(() => {
      el?.focus();
    });
  };

  const handleSubmit = async (e?: FormEvent) => {
    e?.preventDefault();
    setErrorMsg("");
    const trimmed = text.trim();
    if (!clipFlag && !trimmed) {
      setErrorMsg("Enter source text or enable -c Clip.");
      textareaRef.current?.focus();
      return;
    }
    await runSynthesize({
      text: trimmed,
      engine: selectedEngine,
      voice: selectedVoice,
      raw: rawFlag,
      clipboard: clipFlag,
      playbackTarget: target,
    });
  };

  return (
    <form className="speak-panel" onSubmit={handleSubmit}>
      <div className="speak-meta-row">
        <span>{realizationSummary}</span>
        {schema && (
          <span className="speak-badge">
            {schema.engines.length} engines · {schema.personas.length} voices
          </span>
        )}
      </div>

      <div className="speak-grid-2">
        <div className="speak-field">
          <label className="speak-label" htmlFor="exo-engine-select">
            <span>Engine</span>
            <code>-e</code>
          </label>
          <select
            id="exo-engine-select"
            className="speak-select"
            value={selectedEngine}
            onChange={(e) => setEngineAndVoice(e.target.value)}
          >
            {(schema?.engines || [{ id: "kokoro", label: "Kokoro" }]).map((eng) => (
              <option key={eng.id} value={eng.id}>
                {eng.id} ({eng.label})
              </option>
            ))}
          </select>
        </div>

        <div className="speak-field">
          <label className="speak-label" htmlFor="exo-voice-select">
            <span>Voice</span>
            <code>-v</code>
          </label>
          <select
            id="exo-voice-select"
            className="speak-select"
            value={selectedVoice}
            onChange={(e) => setEngineAndVoice(selectedEngine, e.target.value)}
          >
            {availableVoices.map((p) => (
              <option key={p.id} value={p.id}>
                {p.glyph} {p.name} — {p.style}
              </option>
            ))}
          </select>
        </div>
      </div>

      <div className="speak-toolbar-row">
        <div className="speak-chip-group">
          <button
            type="button"
            className={`speak-chip ${rawFlag ? "is-on" : ""}`}
            onClick={toggleRaw}
            title="Skip LLM narration optimizer (-r)"
          >
            -r Raw
          </button>
          <button
            type="button"
            className={`speak-chip ${clipFlag ? "is-on" : ""}`}
            onClick={toggleClip}
            title="Read text from macOS clipboard (-c)"
          >
            -c Clip
          </button>
          <select
            className="speak-select speak-select-mini"
            value={target}
            onChange={(e) => updateTarget(e.target.value as PlaybackTarget)}
            aria-label="Playback target"
          >
            <option value="browser">Target: Queue Player</option>
            <option value="host">Target: Mac Speaker</option>
          </select>
        </div>

        {(schema?.help.audio_tags?.length ?? 0) > 0 && (
          <select
            className="speak-select speak-select-mini"
            value=""
            onChange={(e) => handleInsertTag(e.target.value)}
            aria-label="Insert audio tag"
          >
            <option value="">+ [tag]</option>
            {schema!.help.audio_tags.map((tag) => (
              <option key={tag} value={tag}>
                {tag}
              </option>
            ))}
          </select>
        )}
      </div>

      <textarea
        ref={textareaRef}
        className="speak-textarea"
        value={text}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (!e.nativeEvent.isComposing && e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
            e.preventDefault();
            void handleSubmit();
          }
        }}
        placeholder="Paste or type source text to synthesize into the queue (⌘Enter to run)..."
        aria-label="Source text to synthesize"
      />

      {errorMsg && (
        <div className="speak-error" role="alert">
          {errorMsg}
        </div>
      )}

      <button type="submit" className="speak-synth-btn" disabled={isRunning}>
        <span>{isRunning ? "⚙ Synthesizing..." : "⚙ Synthesize"}</span>
      </button>
    </form>
  );
}
