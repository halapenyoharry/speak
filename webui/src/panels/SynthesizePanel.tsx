import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import type { IDockviewPanelProps } from "dockview-react";
import { useSpeakStore } from "../store";
import type { PlaybackTarget, SpeakEngine, VoiceFilterMode } from "../types";

export interface SynthesizePanelParams {
  target?: PlaybackTarget;
  raw?: boolean;
  clipboard?: boolean;
}

export function SynthesizePanel(props: IDockviewPanelProps<SynthesizePanelParams>) {
  const {
    schema,
    refreshSchema,
    selectedEngine,
    selectedVoice,
    setEngineAndVoice,
    getVoicesForEngine,
    toggleFavoriteVoice,
    saveCustomVoice,
    removeCustomVoice,
    queueItems,
    isRunning,
    runSynthesize,
  } = useSpeakStore();

  const [text, setText] = useState<string>(
    "All systems nominal, captain. Visual telemetry is online and tracking word by word.",
  );
  const [rawFlag, setRawFlag] = useState<boolean>(Boolean(props.params?.raw ?? true));
  const [clipFlag, setClipFlag] = useState<boolean>(Boolean(props.params?.clipboard ?? false));
  const [target, setTarget] = useState<PlaybackTarget>(props.params?.target ?? "browser");
  const [voiceFilter, setVoiceFilter] = useState<VoiceFilterMode>("all");
  const [showBuilder, setShowBuilder] = useState<boolean>(false);

  // Voice modifier / custom builder state
  const [customName, setCustomName] = useState<string>("");
  const [blendSecondVoice, setBlendSecondVoice] = useState<string>("");
  const [primaryWeightPct, setPrimaryWeightPct] = useState<number>(70);
  const [customSpeed, setCustomSpeed] = useState<number>(1.0);
  const [stylePrefix, setStylePrefix] = useState<string>("");
  const [cloneQueueId, setCloneQueueId] = useState<string>("");
  const [builderStatus, setBuilderStatus] = useState<string>("");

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

  const allEngineVoices = useMemo(
    () => getVoicesForEngine(selectedEngine),
    [getVoicesForEngine, selectedEngine],
  );

  const favCount = useMemo(
    () => allEngineVoices.filter((v) => v.is_favorite).length,
    [allEngineVoices],
  );
  const customCount = useMemo(
    () => allEngineVoices.filter((v) => v.is_custom).length,
    [allEngineVoices],
  );

  const filteredVoices = useMemo(() => {
    if (voiceFilter === "favorites") {
      const favs = allEngineVoices.filter((v) => v.is_favorite);
      return favs.length > 0 ? favs : allEngineVoices;
    }
    if (voiceFilter === "custom") {
      const cust = allEngineVoices.filter((v) => v.is_custom);
      return cust.length > 0 ? cust : allEngineVoices;
    }
    return allEngineVoices;
  }, [allEngineVoices, voiceFilter]);

  const currentEngineMeta = useMemo(
    () => schema?.engines.find((e) => e.id === selectedEngine) || null,
    [schema, selectedEngine],
  );

  const currentVoiceMeta = useMemo(
    () => allEngineVoices.find((v) => v.id === selectedVoice) || null,
    [allEngineVoices, selectedVoice],
  );

  const nativeBaseVoices = useMemo(
    () => allEngineVoices.filter((v) => !v.is_custom),
    [allEngineVoices],
  );

  const uiFeatures = currentEngineMeta?.ui_features || [];
  const supportsBlend = selectedEngine === "kokoro" || uiFeatures.includes("blend");
  const supportsClone = selectedEngine === "s2-pro" || uiFeatures.includes("voice-clone");
  const supportsPrefix =
    selectedEngine === "s2-pro" ||
    selectedEngine === "drama-3" ||
    uiFeatures.includes("style-prefix");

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

  const handleSaveModifiedVoice = async () => {
    setErrorMsg("");
    setBuilderStatus("");
    const trimmedName = customName.trim();
    if (!trimmedName) {
      setErrorMsg("Give your modified voice a short name first.");
      return;
    }

    const basePrimary =
      currentVoiceMeta && !currentVoiceMeta.is_custom
        ? currentVoiceMeta.id
        : nativeBaseVoices[0]?.id || selectedVoice;

    let baseSpec = basePrimary;
    if (supportsBlend && blendSecondVoice && blendSecondVoice !== basePrimary) {
      const w1 = (primaryWeightPct / 100).toFixed(2);
      const w2 = ((100 - primaryWeightPct) / 100).toFixed(2);
      baseSpec = `${basePrimary}:${w1},${blendSecondVoice}:${w2}`;
    }

    try {
      const savedId = await saveCustomVoice({
        name: trimmedName,
        engine: selectedEngine,
        base: supportsClone && cloneQueueId ? "" : baseSpec,
        speed: customSpeed,
        prefix: supportsPrefix ? stylePrefix.trim() : "",
        ref_queue_id: supportsClone && cloneQueueId ? cloneQueueId : "",
      });
      setCustomName("");
      setBuilderStatus(savedId ? `Saved ✦ ${savedId}` : "Saved");
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    }
  };

  const handleDeleteCurrentCustom = async () => {
    if (!currentVoiceMeta?.is_custom) return;
    setErrorMsg("");
    await removeCustomVoice(currentVoiceMeta.id);
    setBuilderStatus(`Removed ${currentVoiceMeta.id}`);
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

  const engineStatusText = useMemo(() => {
    if (!currentEngineMeta) return selectedEngine;
    if (currentEngineMeta.status === "downloading") {
      const pct = currentEngineMeta.download_pct;
      return `${selectedEngine} (downloading${pct != null ? ` ${pct}%` : "..."})`;
    }
    const hostBadge =
      schema?.remote_host &&
      ["kokoro", "phonon", "s2-pro", "drama-3"].includes(selectedEngine)
        ? ` · ${schema.remote_host}`
        : "";
    return `${selectedEngine} → ${selectedVoice}${hostBadge}`;
  }, [currentEngineMeta, schema?.remote_host, selectedEngine, selectedVoice]);

  return (
    <form className="speak-panel" onSubmit={handleSubmit}>
      <div className="speak-meta-row">
        <span>{engineStatusText}</span>
        <div className="speak-chip-group">
          <span className="speak-badge">
            {allEngineVoices.length} voices{favCount > 0 ? ` · ★ ${favCount}` : ""}
          </span>
          <button
            type="button"
            className="speak-mini-btn"
            onClick={() => void refreshSchema(true)}
            title="Refresh live voice list and model download progress from TTS server"
          >
            ↻
          </button>
        </div>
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
            onChange={(e) => {
              setVoiceFilter("all");
              setBlendSecondVoice("");
              setEngineAndVoice(e.target.value);
            }}
          >
            {(
              schema?.engines ||
              ([
                {
                  id: "kokoro",
                  label: "Kokoro",
                  deployment: "offline-local",
                  capabilities: [],
                  models: ["onnx"],
                  default_voice: "af_river",
                },
              ] as SpeakEngine[])
            ).map(
              (eng) => {
                const dl =
                  eng.status === "downloading"
                    ? ` [↓${eng.download_pct != null ? ` ${eng.download_pct}%` : ""}]`
                    : "";
                return (
                  <option key={eng.id} value={eng.id}>
                    {eng.id} — {eng.label}
                    {dl}
                  </option>
                );
              },
            )}
          </select>
        </div>

        <div className="speak-field">
          <label className="speak-label" htmlFor="exo-voice-select">
            <span>Voice</span>
            <code>-v</code>
          </label>
          <div className="speak-voice-picker-row">
            <select
              id="exo-voice-select"
              className="speak-select speak-voice-select"
              value={selectedVoice}
              onChange={(e) => setEngineAndVoice(selectedEngine, e.target.value)}
            >
              {filteredVoices.map((v) => {
                const prefix = v.is_favorite ? "★ " : v.is_custom ? "✦ " : "";
                return (
                  <option key={v.id} value={v.id}>
                    {prefix}
                    {v.name} — {v.style}
                  </option>
                );
              })}
            </select>
            <button
              type="button"
              className={`speak-star-btn ${currentVoiceMeta?.is_favorite ? "is-starred" : ""}`}
              onClick={() => void toggleFavoriteVoice(selectedEngine, selectedVoice)}
              title={
                currentVoiceMeta?.is_favorite
                  ? `Unstar ${selectedVoice}`
                  : `Mark ${selectedVoice} as a favorite voice`
              }
              aria-label="Toggle favorite voice"
            >
              {currentVoiceMeta?.is_favorite ? "★" : "☆"}
            </button>
          </div>
        </div>
      </div>

      <div className="speak-voice-subbar">
        <div className="speak-chip-group">
          <button
            type="button"
            className={`speak-chip ${voiceFilter === "all" ? "is-filter-on" : ""}`}
            onClick={() => setVoiceFilter("all")}
          >
            All ({allEngineVoices.length})
          </button>
          <button
            type="button"
            className={`speak-chip ${voiceFilter === "favorites" ? "is-filter-on" : ""}`}
            onClick={() => setVoiceFilter("favorites")}
            disabled={favCount === 0}
            title={favCount === 0 ? "Click ☆ next to a voice to mark favorites" : "Show liked voices"}
          >
            ★ Liked ({favCount})
          </button>
          {customCount > 0 && (
            <button
              type="button"
              className={`speak-chip ${voiceFilter === "custom" ? "is-filter-on" : ""}`}
              onClick={() => setVoiceFilter("custom")}
            >
              ✦ Modified ({customCount})
            </button>
          )}
        </div>

        <button
          type="button"
          className={`speak-chip ${showBuilder ? "is-on" : ""}`}
          onClick={() => {
            setBuilderStatus("");
            setShowBuilder((prev) => !prev);
          }}
          title="Blend, adjust speed, add delivery tags, or clone a voice"
        >
          ✦ Modify Voice
        </button>
      </div>

      {currentVoiceMeta?.description && (
        <div className="speak-voice-desc">{currentVoiceMeta.description}</div>
      )}

      {showBuilder && (
        <div className="speak-builder-card">
          <div className="speak-builder-grid">
            <div className="speak-field">
              <label className="speak-label" htmlFor="exo-custom-name">
                <span>Save As Name</span>
              </label>
              <input
                id="exo-custom-name"
                type="text"
                className="speak-input"
                placeholder={`e.g. my-${selectedEngine}-voice`}
                value={customName}
                onChange={(e) => setCustomName(e.target.value)}
              />
            </div>

            <div className="speak-field">
              <label className="speak-label" htmlFor="exo-custom-speed">
                <span>Speed</span>
                <code>{customSpeed.toFixed(2)}x</code>
              </label>
              <input
                id="exo-custom-speed"
                type="range"
                min="0.75"
                max="1.35"
                step="0.05"
                value={customSpeed}
                onChange={(e) => setCustomSpeed(Number(e.target.value))}
              />
            </div>
          </div>

          {supportsBlend && (
            <div className="speak-builder-grid">
              <div className="speak-field">
                <label className="speak-label" htmlFor="exo-blend-second">
                  <span>Blend 2nd Kokoro Voice</span>
                </label>
                <select
                  id="exo-blend-second"
                  className="speak-select speak-select-mini"
                  value={blendSecondVoice}
                  onChange={(e) => setBlendSecondVoice(e.target.value)}
                >
                  <option value="">None (single voice + speed)</option>
                  {nativeBaseVoices
                    .filter((v) => v.id !== selectedVoice)
                    .map((v) => (
                      <option key={v.id} value={v.id}>
                        {v.name} — {v.style}
                      </option>
                    ))}
                </select>
              </div>

              {blendSecondVoice && (
                <div className="speak-field">
                  <label className="speak-label" htmlFor="exo-blend-mix">
                    <span>Mix Ratio</span>
                    <code>
                      {primaryWeightPct}% / {100 - primaryWeightPct}%
                    </code>
                  </label>
                  <input
                    id="exo-blend-mix"
                    type="range"
                    min="20"
                    max="90"
                    step="5"
                    value={primaryWeightPct}
                    onChange={(e) => setPrimaryWeightPct(Number(e.target.value))}
                  />
                </div>
              )}
            </div>
          )}

          {supportsPrefix && (
            <div className="speak-field">
              <label className="speak-label" htmlFor="exo-style-prefix">
                <span>Delivery Prefix / Inline Prosody Tags</span>
              </label>
              <input
                id="exo-style-prefix"
                type="text"
                className="speak-input"
                placeholder="e.g. [warmly] or [whisper]"
                value={stylePrefix}
                onChange={(e) => setStylePrefix(e.target.value)}
              />
            </div>
          )}

          {supportsClone && queueItems.length > 0 && (
            <div className="speak-field">
              <label className="speak-label" htmlFor="exo-clone-queue">
                <span>Zero-Shot Clone From Queue Audio (Optional)</span>
              </label>
              <select
                id="exo-clone-queue"
                className="speak-select speak-select-mini"
                value={cloneQueueId}
                onChange={(e) => setCloneQueueId(e.target.value)}
              >
                <option value="">Use selected native speaker ({selectedVoice})</option>
                {queueItems.slice(0, 20).map((q) => (
                  <option key={q.id} value={q.id}>
                    {q.voice} · {q.id} ({Math.round(q.duration_seconds)}s)
                  </option>
                ))}
              </select>
            </div>
          )}

          <div className="speak-toolbar-row">
            <button
              type="button"
              className="speak-btn speak-save-voice-btn"
              onClick={() => void handleSaveModifiedVoice()}
            >
              ✦ Save Modified Voice
            </button>
            {currentVoiceMeta?.is_custom && (
              <button
                type="button"
                className="speak-mini-btn"
                onClick={() => void handleDeleteCurrentCustom()}
              >
                Remove {currentVoiceMeta.id}
              </button>
            )}
            {builderStatus && <span className="speak-badge">{builderStatus}</span>}
          </div>
        </div>
      )}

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
