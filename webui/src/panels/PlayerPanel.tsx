import { useEffect, useMemo, useRef, type MouseEvent } from "react";
import type { IDockviewPanelProps } from "dockview-react";
import { useSpeakStore } from "../store";
import { findActiveWordPosition, formatMMSS } from "../teleprompter";
import type { EmphasisMode, ViewMode } from "../types";

export interface PlayerPanelParams {
  view?: ViewMode;
  emphasis?: EmphasisMode;
}

export function PlayerPanel(props: IDockviewPanelProps<PlayerPanelParams>) {
  const {
    schema,
    selectedVoice,
    emphasis,
    setEmphasis,
    viewMode,
    setViewMode,
    activeItem,
    teleprompter,
    isPlaying,
    currentTime,
    duration,
    beaconStatus,
    togglePlayPause,
    seekTo,
    restartTrack,
    prevTrack,
    nextTrack,
  } = useSpeakStore();

  const apertureRef = useRef<HTMLDivElement | null>(null);
  const activeLineRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (props.params?.view && props.params.view !== viewMode) {
      setViewMode(props.params.view);
    }
    if (props.params?.emphasis && props.params.emphasis !== emphasis) {
      setEmphasis(props.params.emphasis);
    }
  }, [props.params?.emphasis, props.params?.view, setEmphasis, setViewMode]);

  const effectiveDuration = duration > 0 ? duration : 1;
  const [activeLineIdx, activeWordInLine] = useMemo(
    () => findActiveWordPosition(teleprompter, currentTime, effectiveDuration),
    [currentTime, effectiveDuration, teleprompter],
  );

  useEffect(() => {
    if (viewMode === "scroll" && apertureRef.current && activeLineRef.current) {
      const box = apertureRef.current;
      const line = activeLineRef.current;
      const targetTop = line.offsetTop - box.offsetTop - box.clientHeight / 2 + line.clientHeight / 2;
      box.scrollTop = Math.max(0, targetTop);
    }
  }, [activeLineIdx, viewMode]);

  const voiceId = activeItem?.voice || selectedVoice || "river";
  const personaColor = useMemo(() => {
    const found = schema?.personas.find((p) => p.id.toLowerCase() === voiceId.toLowerCase());
    return found?.hex_color || "var(--speak-cyan)";
  }, [schema, voiceId]);

  const ratio = duration > 0 ? Math.min(1, Math.max(0, currentTime / duration)) : 0;
  const pct = Math.round(ratio * 100);

  const handleProgressClick = (e: MouseEvent<HTMLDivElement>) => {
    if (!duration) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const clickRatio = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
    seekTo(clickRatio * duration);
  };

  const playButtonLabel = isPlaying
    ? "⏸ Pause"
    : beaconStatus === "paused" && currentTime > 0
      ? "▶ Resume"
      : beaconStatus === "played"
        ? "▶ Replay"
        : "▶ Play";

  const beaconText =
    beaconStatus === "playing"
      ? "● PLAYING"
      : beaconStatus === "paused"
        ? `⏸ ${formatMMSS(currentTime)}`
        : beaconStatus === "played"
          ? "✓ PLAYED"
          : beaconStatus === "ready"
            ? "○ READY"
            : "○ IDLE";

  const renderLine = (lineWords: string[], lineIdx: number, slotKey: string | number) => {
    const isActiveLine = lineIdx === activeLineIdx;
    return (
      <div
        key={slotKey}
        ref={isActiveLine ? activeLineRef : undefined}
        className={`speak-caption-line ${
          lineIdx < activeLineIdx
            ? "speak-word-past"
            : lineIdx > activeLineIdx
              ? "speak-word-future"
              : ""
        }`}
      >
        {isActiveLine
          ? lineWords.map((w, wIdx) => {
              const cls =
                wIdx < activeWordInLine
                  ? "speak-word-past"
                  : wIdx === activeWordInLine
                    ? `speak-word-active-${emphasis}`
                    : "speak-word-future";
              return (
                <span key={`${lineIdx}-${wIdx}`}>
                  <span className={cls}>{w}</span>
                  {wIdx < lineWords.length - 1 ? " " : ""}
                </span>
              );
            })
          : lineWords.join(" ")}
      </div>
    );
  };

  return (
    <div className="speak-panel">
      <div className="speak-transport-bar">
        <button type="button" className="speak-btn" onClick={prevTrack} title="Previous queue item">
          ⏮
        </button>
        <button
          type="button"
          className="speak-btn speak-play-primary"
          onClick={togglePlayPause}
          data-testid="player-play-pause"
        >
          {playButtonLabel}
        </button>
        <button type="button" className="speak-btn" onClick={nextTrack} title="Next queue item">
          ⏭
        </button>
        <button type="button" className="speak-btn" onClick={restartTrack} title="Restart from 00:00">
          ↺ 0:00
        </button>

        <div style={{ marginLeft: "auto", display: "flex", gap: "0.35rem" }}>
          <select
            className="speak-select speak-select-mini"
            value={viewMode}
            onChange={(e) => {
              const next = e.target.value as ViewMode;
              setViewMode(next);
              props.api.updateParameters({ view: next });
            }}
            aria-label="Caption view mode"
          >
            <option value="scroll">Scroll</option>
            <option value="window">3-Line</option>
          </select>
          <select
            className="speak-select speak-select-mini"
            value={emphasis}
            onChange={(e) => {
              const next = e.target.value as EmphasisMode;
              setEmphasis(next);
              props.api.updateParameters({ emphasis: next });
            }}
            aria-label="Active word emphasis"
          >
            <option value="bold">Bold</option>
            <option value="underline">Underline</option>
            <option value="both">Bold + Line</option>
            <option value="inverse">Inverse</option>
          </select>
        </div>
      </div>

      <div className="speak-meta-row">
        <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
          {activeItem ? `${voiceId.toUpperCase()} · ${activeItem.id}` : "No track selected"}
        </span>
        <span>
          {formatMMSS(currentTime)} / {formatMMSS(duration)}
        </span>
      </div>

      <div
        ref={apertureRef}
        className={`speak-caption-box ${viewMode === "window" ? "mode-window" : "mode-scroll"}`}
      >
        {teleprompter.lineGroups.length === 0 ? (
          <div className="speak-caption-line speak-word-future">
            Synthesize source text or select a track from the queue.
          </div>
        ) : viewMode === "scroll" ? (
          teleprompter.lineGroups.map((lineWords, idx) => renderLine(lineWords, idx, idx))
        ) : (
          [0, 1, 2].map((slot) => {
            const targetIdx = activeLineIdx - 1 + slot;
            if (targetIdx < 0 || targetIdx >= teleprompter.lineGroups.length) {
              return <div key={`blank-${slot}`} className="speak-caption-line" />;
            }
            return renderLine(teleprompter.lineGroups[targetIdx], targetIdx, `slot-${slot}`);
          })
        )}
      </div>

      <div className="speak-telemetry-bar">
        <strong style={{ color: personaColor }}>{voiceId.toUpperCase()}</strong>
        <span
          style={{
            color:
              beaconStatus === "playing"
                ? "var(--speak-emerald)"
                : beaconStatus === "paused"
                  ? "var(--speak-amber)"
                  : "var(--speak-muted)",
          }}
        >
          {beaconText}
        </span>
        <div className="speak-progress-track" onClick={handleProgressClick} title="Click to seek">
          <div className="speak-progress-fill" style={{ width: `${pct}%` }} />
        </div>
        <span>{pct}%</span>
      </div>
    </div>
  );
}
