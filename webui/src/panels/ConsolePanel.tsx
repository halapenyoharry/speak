import { useEffect, useRef } from "react";
import { useSpeakStore } from "../store";

const QUICK_COMMANDS = [
  { label: "queue list", cmd: "queue list" },
  { label: "voices --all", cmd: "voices --all" },
  { label: "daemon status", cmd: "daemon status" },
  { label: "web status", cmd: "web status" },
  { label: "set", cmd: "set" },
  { label: "--help", cmd: "--help" },
];

export function ConsolePanel() {
  const { consoleLogs, terminalStatus, isRunning, clearConsoleLogs, runSubcommand } = useSpeakStore();
  const logBoxRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (logBoxRef.current) {
      logBoxRef.current.scrollTop = logBoxRef.current.scrollHeight;
    }
  }, [consoleLogs]);

  return (
    <div className="speak-panel">
      <div className="speak-toolbar-row">
        <div className="speak-chip-group">
          {QUICK_COMMANDS.map((item) => (
            <button
              key={item.cmd}
              type="button"
              className="speak-mini-btn"
              disabled={isRunning}
              onClick={() => void runSubcommand(item.cmd)}
              title={`Run ./speak ${item.cmd}`}
            >
              {item.label}
            </button>
          ))}
        </div>

        <div style={{ display: "flex", alignItems: "center", gap: "0.4rem" }}>
          <span className="speak-badge">{terminalStatus}</span>
          <button type="button" className="speak-mini-btn" onClick={clearConsoleLogs}>
            Clear
          </button>
        </div>
      </div>

      <div ref={logBoxRef} className="speak-console-log" role="log" aria-live="polite">
        {consoleLogs.length === 0 ? (
          <div style={{ color: "var(--speak-dim)" }}>
            Live speak CLI stdout/stderr stream ready. Synthesize text or trigger a quick CLI command above.
          </div>
        ) : (
          consoleLogs.map((entry) => (
            <div
              key={entry.id}
              className={`speak-log-line ${entry.kind === "normal" ? "" : entry.kind}`.trim()}
            >
              {entry.text}
            </div>
          ))
        )}
      </div>
    </div>
  );
}
