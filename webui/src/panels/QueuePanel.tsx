import { useEffect, useMemo } from "react";
import type { IDockviewPanelProps } from "dockview-react";
import { useSpeakStore } from "../store";
import { formatMMSS } from "../teleprompter";
import type { QueueFilter } from "../types";

export interface QueuePanelParams {
  filter?: QueueFilter;
}

export function QueuePanel(props: IDockviewPanelProps<QueuePanelParams>) {
  const {
    queueItems,
    queueCounts,
    queueFilter,
    setQueueFilter,
    activeId,
    isPlaying,
    currentTime,
    getRememberedPosition,
    selectQueueItem,
    togglePlayPause,
    toggleItemPlayed,
    refreshQueue,
  } = useSpeakStore();

  useEffect(() => {
    if (props.params?.filter && props.params.filter !== queueFilter) {
      setQueueFilter(props.params.filter);
    }
  }, [props.params?.filter, setQueueFilter]);

  const filteredItems = useMemo(
    () =>
      queueItems.filter((item) => {
        if (queueFilter === "unplayed") return !item.played;
        if (queueFilter === "played") return Boolean(item.played);
        return true;
      }),
    [queueFilter, queueItems],
  );

  const changeFilter = (f: QueueFilter) => {
    setQueueFilter(f);
    props.api.updateParameters({ filter: f });
  };

  return (
    <div className="speak-panel">
      <div className="speak-toolbar-row">
        <div className="speak-chip-group" role="tablist" aria-label="Filter queue items">
          {(["all", "unplayed", "played"] as const).map((f) => (
            <button
              key={f}
              type="button"
              className={`speak-chip ${queueFilter === f ? "is-filter-on" : ""}`}
              onClick={() => changeFilter(f)}
            >
              {f === "all" ? "All" : f === "unplayed" ? "Unplayed" : "Played"}
            </button>
          ))}
        </div>

        <div style={{ display: "flex", alignItems: "center", gap: "0.4rem" }}>
          <span className="speak-badge">
            {queueCounts.unplayed} unplayed · {queueCounts.played} played
          </span>
          <button
            type="button"
            className="speak-mini-btn"
            onClick={() => void refreshQueue(false)}
            title="Sync with speak queue CLI"
          >
            ↻ Sync CLI
          </button>
        </div>
      </div>

      <div className="speak-queue-list" role="list">
        {filteredItems.length === 0 ? (
          <div className="speak-meta-row" style={{ padding: "0.6rem 0.2rem" }}>
            {queueFilter === "all"
              ? "Queue is empty. Use Synthesize to add audio."
              : `No ${queueFilter} items in queue.`}
          </div>
        ) : (
          filteredItems.map((item) => {
            const isActive = item.id === activeId;
            const isPlayingNow = isActive && isPlaying;
            const pos = isActive && currentTime > 0 ? currentTime : getRememberedPosition(item);
            const dur = Number(item.duration_seconds || 0);
            const pct = dur > 0 ? Math.min(100, Math.round((pos / dur) * 100)) : item.played ? 100 : 0;

            let badgeClass = "unplayed";
            let badgeText = "○ UNPLAYED";
            if (isPlayingNow) {
              badgeClass = "playing";
              badgeText = "▶ PLAYING";
            } else if (isActive) {
              badgeClass = "active";
              badgeText = pos > 0 ? "⏸ ACTIVE" : "◈ SELECTED";
            } else if (item.played) {
              badgeClass = "played";
              badgeText = "✓ PLAYED";
            } else if (pos > 0) {
              badgeClass = "resume";
              badgeText = "◐ RESUME";
            }

            return (
              <div
                key={item.id}
                role="listitem"
                data-item-id={item.id}
                className={`speak-queue-row ${item.played ? "is-played" : "is-unplayed"} ${
                  isActive ? "is-active" : ""
                }`}
                onClick={() => selectQueueItem(item.id, true, false)}
              >
                <div className="speak-queue-main">
                  <div className="speak-queue-top">
                    <span className={`speak-state-tag ${badgeClass}`}>{badgeText}</span>
                    <strong>
                      {(item.voice || "voice").toUpperCase()} · {item.engine || "kokoro"}
                    </strong>
                    <span style={{ marginLeft: "auto", color: "var(--speak-muted)" }}>
                      {formatMMSS(pos)} / {formatMMSS(dur)}
                    </span>
                  </div>
                  <div className="speak-queue-transcript">{item.transcript || item.filename}</div>
                </div>

                <div className="speak-queue-actions">
                  <button
                    type="button"
                    className="speak-mini-btn"
                    title={isPlayingNow ? "Pause" : pos > 0 ? `Resume from ${formatMMSS(pos)}` : "Play"}
                    onClick={(e) => {
                      e.stopPropagation();
                      if (isActive) togglePlayPause();
                      else selectQueueItem(item.id, true, false);
                    }}
                  >
                    {isPlayingNow ? "⏸" : "▶"}
                  </button>
                  <button
                    type="button"
                    className="speak-mini-btn"
                    title={item.played ? "Mark as unplayed" : "Mark as played"}
                    onClick={(e) => {
                      e.stopPropagation();
                      void toggleItemPlayed(item);
                    }}
                  >
                    {item.played ? "↺" : "✓"}
                  </button>
                  <a
                    href={item.url}
                    download={item.filename}
                    className="speak-mini-btn"
                    title="Download WAV"
                    onClick={(e) => e.stopPropagation()}
                  >
                    ⬇
                  </a>
                </div>

                <div className="speak-row-progress">
                  <div className="speak-row-progress-fill" style={{ width: `${pct}%` }} />
                </div>
              </div>
            );
          })
        )}
      </div>
    </div>
  );
}
