import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { retain, sendOsc, subscribeOsc } from "exoskeleton/osc";
import { buildTeleprompterModel, type TeleprompterModel } from "./teleprompter";
import type {
  ConsoleLogEntry,
  CustomVoiceSaveInput,
  EmphasisMode,
  PlaybackTarget,
  QueueCounts,
  QueueFilter,
  QueueItem,
  QueuePayload,
  SpeakSchema,
  SpeakVoice,
  ViewMode,
} from "./types";

const POS_STORAGE_KEY = "speak-queue-positions-v1";
const ENGINE_VOICES_STORAGE_KEY = "speak-per-engine-voice-v1";

retain("/speak/voice/select");
retain("/speak/synthesize/state");
retain("/speak/queue/active");

export interface SynthesizeRequest {
  text: string;
  engine: string;
  voice: string;
  raw: boolean;
  clipboard: boolean;
  playbackTarget: PlaybackTarget;
}

export interface SpeakStoreValue {
  schema: SpeakSchema | null;
  refreshSchema: (forceRemote?: boolean) => Promise<SpeakSchema | null>;
  selectedEngine: string;
  selectedVoice: string;
  setEngineAndVoice: (engine: string, voice?: string) => void;
  getVoicesForEngine: (engine: string) => SpeakVoice[];
  toggleFavoriteVoice: (engine: string, voiceId: string) => Promise<void>;
  saveCustomVoice: (input: CustomVoiceSaveInput) => Promise<string | null>;
  removeCustomVoice: (name: string) => Promise<boolean>;
  emphasis: EmphasisMode;
  setEmphasis: (m: EmphasisMode) => void;
  viewMode: ViewMode;
  setViewMode: (m: ViewMode) => void;
  queueItems: QueueItem[];
  queueCounts: QueueCounts;
  queueFilter: QueueFilter;
  setQueueFilter: (f: QueueFilter) => void;
  activeId: string | null;
  activeItem: QueueItem | null;
  teleprompter: TeleprompterModel;
  isPlaying: boolean;
  currentTime: number;
  duration: number;
  beaconStatus: "playing" | "paused" | "played" | "ready" | "idle";
  getRememberedPosition: (item: QueueItem) => number;
  selectQueueItem: (itemId: string, autoPlay?: boolean, startFromZero?: boolean) => void;
  togglePlayPause: () => void;
  seekTo: (seconds: number) => void;
  restartTrack: () => void;
  prevTrack: () => void;
  nextTrack: () => void;
  toggleItemPlayed: (item: QueueItem) => Promise<void>;
  refreshQueue: (autoCueActive?: boolean) => Promise<void>;
  isRunning: boolean;
  terminalStatus: string;
  consoleLogs: ConsoleLogEntry[];
  clearConsoleLogs: () => void;
  runSynthesize: (req: SynthesizeRequest) => Promise<void>;
  runSubcommand: (cmdString: string) => Promise<void>;
}

const SpeakContext = createContext<SpeakStoreValue | null>(null);

export function useSpeakStore(): SpeakStoreValue {
  const ctx = useContext(SpeakContext);
  if (!ctx) throw new Error("useSpeakStore must be used inside SpeakProvider");
  return ctx;
}

export function SpeakProvider({ children }: { children: ReactNode }) {
  const [schema, setSchema] = useState<SpeakSchema | null>(null);
  const [selectedEngine, setSelectedEngine] = useState<string>("kokoro");
  const [selectedVoice, setSelectedVoice] = useState<string>("af_river");
  const [emphasis, setEmphasis] = useState<EmphasisMode>("bold");
  const [viewMode, setViewMode] = useState<ViewMode>("scroll");

  const [queueItems, setQueueItems] = useState<QueueItem[]>([]);
  const [queueCounts, setQueueCounts] = useState<QueueCounts>({ total: 0, unplayed: 0, played: 0 });
  const [queueFilter, setQueueFilter] = useState<QueueFilter>("all");
  const [activeId, setActiveId] = useState<string | null>(null);

  const [isPlaying, setIsPlaying] = useState<boolean>(false);
  const [currentTime, setCurrentTime] = useState<number>(0);
  const [duration, setDuration] = useState<number>(0);
  const [beaconStatus, setBeaconStatus] = useState<"playing" | "paused" | "played" | "ready" | "idle">("idle");

  const [isRunning, setIsRunning] = useState<boolean>(false);
  const [terminalStatus, setTerminalStatus] = useState<string>("idle");
  const [consoleLogs, setConsoleLogs] = useState<ConsoleLogEntry[]>([]);

  const audioRef = useRef<HTMLAudioElement | null>(null);
  const localPositionsRef = useRef<Record<string, number>>({});
  const perEngineVoiceRef = useRef<Record<string, string>>({});
  const activeIdRef = useRef<string | null>(null);
  const queueItemsRef = useRef<QueueItem[]>([]);
  const lastSyncedAtRef = useRef<number>(0);
  const logSeqRef = useRef<number>(1);
  const loadedItemIdRef = useRef<string | null>(null);
  const isRunningRef = useRef<boolean>(false);

  activeIdRef.current = activeId;
  queueItemsRef.current = queueItems;
  isRunningRef.current = isRunning;

  useEffect(() => {
    try {
      const saved = localStorage.getItem(POS_STORAGE_KEY);
      if (saved) {
        localPositionsRef.current = JSON.parse(saved) || {};
      }
      const savedVoices = localStorage.getItem(ENGINE_VOICES_STORAGE_KEY);
      if (savedVoices) {
        perEngineVoiceRef.current = JSON.parse(savedVoices) || {};
      }
    } catch {
      // ignore storage errors
    }
  }, []);

  const saveLocalPosition = useCallback((itemId: string, posSec: number) => {
    if (!itemId) return;
    const clamped = Math.max(0, Number(posSec) || 0);
    localPositionsRef.current[itemId] = clamped;
    try {
      localStorage.setItem(POS_STORAGE_KEY, JSON.stringify(localPositionsRef.current));
    } catch {
      // ignore
    }
  }, []);

  const getRememberedPosition = useCallback((item: QueueItem): number => {
    if (!item) return 0;
    const localPos = localPositionsRef.current[item.id];
    const cliPos = Number(item.position_seconds || 0);
    const pos = localPos !== undefined ? Math.max(localPos, cliPos) : cliPos;
    const dur = Number(item.duration_seconds || 0);
    if (dur > 0 && pos >= dur - 0.5) return 0;
    return Math.max(0, pos);
  }, []);

  const applyQueuePayload = useCallback((data: QueuePayload) => {
    const items = data.items || [];
    setQueueItems(items);
    queueItemsRef.current = items;

    let nextActive = activeIdRef.current;
    if (data.active_id) {
      nextActive = data.active_id;
    } else if (!nextActive && items.length > 0) {
      nextActive = items[0].id;
    }
    if (nextActive !== activeIdRef.current) {
      setActiveId(nextActive);
      activeIdRef.current = nextActive;
    }

    const counts = data.counts || {
      total: items.length,
      unplayed: items.filter((i) => !i.played).length,
      played: items.filter((i) => i.played).length,
    };
    setQueueCounts(counts);
  }, []);

  const syncQueueStateToCli = useCallback(
    async (
      itemId: string,
      updates: {
        position_seconds?: number;
        played?: boolean;
        status?: string;
        active?: boolean;
      },
      refreshState = true,
    ) => {
      if (!itemId) return;
      if (updates.position_seconds !== undefined) {
        saveLocalPosition(itemId, updates.position_seconds);
      }
      try {
        const resp = await fetch("/api/queue/state", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ id: itemId, ...updates }),
        });
        if (resp.ok && refreshState) {
          const payload = (await resp.json()) as QueuePayload;
          applyQueuePayload(payload);
        }
      } catch {
        // non-fatal network error
      }
    },
    [applyQueuePayload, saveLocalPosition],
  );

  const selectQueueItem = useCallback(
    (itemId: string, autoPlay = false, startFromZero = false) => {
      const item = queueItemsRef.current.find((it) => it.id === itemId);
      const audio = audioRef.current;
      if (!item || !audio) return;

      if (activeIdRef.current && activeIdRef.current !== itemId && audio.currentTime > 0) {
        void syncQueueStateToCli(
          activeIdRef.current,
          { position_seconds: audio.currentTime },
          false,
        );
      }

      setActiveId(item.id);
      activeIdRef.current = item.id;
      void sendOsc("/speak/queue/active", [{ type: "string", value: item.id }]);

      const resumePos = startFromZero ? 0 : getRememberedPosition(item);
      if (startFromZero) {
        saveLocalPosition(item.id, 0);
      }

      setCurrentTime(resumePos);
      setDuration(item.duration_seconds || 0);

      const applySeekAndPlay = () => {
        const effDur = Number.isFinite(audio.duration) && audio.duration > 0
          ? audio.duration
          : item.duration_seconds || 0;
        setDuration(effDur);

        if (resumePos > 0 && (!effDur || resumePos < effDur - 0.25)) {
          try {
            audio.currentTime = resumePos;
          } catch {
            // ignore seek error before metadata ready
          }
        } else if (startFromZero) {
          try {
            audio.currentTime = 0;
          } catch {
            // ignore
          }
        }

        setCurrentTime(audio.currentTime || resumePos);
        if (autoPlay) {
          audio.play().catch(() => {
            setBeaconStatus("ready");
          });
        } else if (resumePos > 0) {
          setBeaconStatus("paused");
        } else {
          setBeaconStatus(item.played ? "played" : "ready");
        }
      };

      if (loadedItemIdRef.current !== item.id) {
        loadedItemIdRef.current = item.id;
        audio.pause();
        audio.src = item.url;
        audio.addEventListener("loadedmetadata", applySeekAndPlay, { once: true });
        audio.load();
      } else {
        applySeekAndPlay();
      }

      void syncQueueStateToCli(
        item.id,
        {
          active: true,
          position_seconds: resumePos,
          status: autoPlay ? "playing" : item.played ? "played" : "unplayed",
        },
        false,
      );
    },
    [getRememberedPosition, saveLocalPosition, syncQueueStateToCli],
  );

  const refreshQueue = useCallback(
    async (autoCueActive = false) => {
      try {
        const resp = await fetch("/api/queue");
        if (!resp.ok) return;
        const data = (await resp.json()) as QueuePayload;
        applyQueuePayload(data);

        const targetId = data.active_id || (data.items && data.items[0]?.id) || null;
        if (autoCueActive && targetId) {
          setTimeout(() => {
            selectQueueItem(targetId, false, false);
          }, 0);
        }
      } catch {
        // ignore
      }
    },
    [applyQueuePayload, selectQueueItem],
  );

  const extractVoicesForEngine = useCallback((s: SpeakSchema | null, engineId: string): SpeakVoice[] => {
    if (!s) return [];
    const direct = s.voices_by_engine?.[engineId];
    if (direct && direct.length > 0) return direct;
    return s.personas
      .filter((p) => p.realizations.includes(engineId))
      .map((p) => ({
        id: p.id,
        name: p.name,
        engine: engineId,
        language_code: "en-us",
        style: p.style,
        description: p.intent,
        is_favorite: Boolean(p.is_favorite),
        is_custom: Boolean(p.is_custom),
        glyph: p.glyph,
        ansi_color: p.ansi_color,
        hex_color: p.hex_color,
      }));
  }, []);

  const getVoicesForEngine = useCallback(
    (engineId: string): SpeakVoice[] => extractVoicesForEngine(schema, engineId),
    [extractVoicesForEngine, schema],
  );

  const pickBestVoiceForEngine = useCallback(
    (s: SpeakSchema | null, engineId: string, candidate?: string): string => {
      const available = extractVoicesForEngine(s, engineId);
      if (available.length === 0) return candidate || "af_river";

      const matchId = (want?: string) => {
        if (!want) return undefined;
        const low = want.toLowerCase();
        return (
          available.find((v) => v.id.toLowerCase() === low) ||
          (engineId === "kokoro"
            ? available.find((v) => v.id.toLowerCase() === `af_${low}` || v.id.toLowerCase() === `am_${low}` || v.id.toLowerCase() === `bf_${low}` || v.id.toLowerCase() === `bm_${low}`)
            : undefined)
        );
      };

      const direct = matchId(candidate);
      if (direct) return direct.id;

      const remembered = matchId(perEngineVoiceRef.current[engineId]);
      if (remembered) return remembered.id;

      const cfgPerEngine = matchId(s?.user_config?.[`voice.${engineId}`]);
      if (cfgPerEngine) return cfgPerEngine.id;

      const fav = available.find((v) => v.is_favorite);
      if (fav) return fav.id;

      const engMeta = s?.engines.find((e) => e.id === engineId);
      const engDef = matchId(engMeta?.default_voice || engMeta?.default_persona);
      if (engDef) return engDef.id;

      return available[0].id;
    },
    [extractVoicesForEngine],
  );

  const setEngineAndVoice = useCallback(
    (nextEngine: string, requestedVoice?: string) => {
      setSelectedEngine(nextEngine);
      const nextVoice = pickBestVoiceForEngine(schema, nextEngine, requestedVoice);
      setSelectedVoice(nextVoice);
      perEngineVoiceRef.current[nextEngine] = nextVoice;
      try {
        localStorage.setItem(ENGINE_VOICES_STORAGE_KEY, JSON.stringify(perEngineVoiceRef.current));
      } catch {
        // ignore storage errors
      }
      void sendOsc("/speak/voice/select", [
        { type: "string", value: nextEngine },
        { type: "string", value: nextVoice },
      ]);
    },
    [pickBestVoiceForEngine, schema],
  );

  const refreshSchema = useCallback(
    async (forceRemote = false): Promise<SpeakSchema | null> => {
      try {
        const url = forceRemote ? "/api/schema?refresh=true" : "/api/schema";
        const resp = await fetch(url);
        if (!resp.ok) return null;
        const data = (await resp.json()) as SpeakSchema;
        setSchema(data);
        return data;
      } catch {
        return null;
      }
    },
    [],
  );

  const toggleFavoriteVoice = useCallback(
    async (engine: string, voiceId: string) => {
      if (!engine || !voiceId) return;
      try {
        const resp = await fetch("/api/voices/favorite", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ engine, voice: voiceId }),
        });
        if (resp.ok) {
          await refreshSchema(false);
        }
      } catch {
        // ignore network error
      }
    },
    [refreshSchema],
  );

  const saveCustomVoice = useCallback(
    async (input: CustomVoiceSaveInput): Promise<string | null> => {
      const resp = await fetch("/api/voices/custom", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(input),
      });
      if (!resp.ok) {
        let detail = `HTTP ${resp.status}`;
        try {
          const errJson = (await resp.json()) as { detail?: string };
          if (errJson.detail) detail = errJson.detail;
        } catch {
          // ignore
        }
        throw new Error(detail);
      }
      const payload = (await resp.json()) as { custom_voice?: { id?: string; engine?: string } };
      const newId = payload.custom_voice?.id || null;
      const updated = await refreshSchema(false);
      if (newId && updated) {
        setSelectedEngine(input.engine);
        setSelectedVoice(newId);
        perEngineVoiceRef.current[input.engine] = newId;
      }
      return newId;
    },
    [refreshSchema],
  );

  const removeCustomVoice = useCallback(
    async (name: string): Promise<boolean> => {
      const resp = await fetch(`/api/voices/custom/${encodeURIComponent(name)}`, {
        method: "DELETE",
      });
      if (!resp.ok) return false;
      const updated = await refreshSchema(false);
      if (updated && selectedVoice.toLowerCase() === name.toLowerCase()) {
        const fallback = pickBestVoiceForEngine(updated, selectedEngine);
        setSelectedVoice(fallback);
      }
      return true;
    },
    [pickBestVoiceForEngine, refreshSchema, selectedEngine, selectedVoice],
  );

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const resp = await fetch("/api/schema");
        if (resp.ok && !cancelled) {
          const data = (await resp.json()) as SpeakSchema;
          setSchema(data);
          const cfgEngine = data.user_config?.engine || "kokoro";
          const cfgVoice =
            data.user_config?.[`voice.${cfgEngine}`] ||
            data.user_config?.voice ||
            data.user_config?.persona ||
            "";
          setSelectedEngine(cfgEngine);
          const validVoice = pickBestVoiceForEngine(data, cfgEngine, cfgVoice);
          setSelectedVoice(validVoice);
          perEngineVoiceRef.current[cfgEngine] = validVoice;
          if (data.user_config?.emphasis) {
            setEmphasis(data.user_config.emphasis as EmphasisMode);
          }
          if (data.user_config?.view) {
            setViewMode(data.user_config.view === "window" ? "window" : "scroll");
          }
        }
      } catch {
        // schema error
      }
      if (!cancelled) {
        await refreshQueue(true);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [pickBestVoiceForEngine, refreshQueue]);

  const togglePlayPause = useCallback(() => {
    const audio = audioRef.current;
    if (!audio) return;
    if (!audio.src || !loadedItemIdRef.current) {
      const firstId = activeIdRef.current || queueItemsRef.current[0]?.id;
      if (firstId) {
        selectQueueItem(firstId, true, false);
      }
      return;
    }
    if (audio.paused) {
      audio.play().catch(() => {});
    } else {
      audio.pause();
    }
  }, [selectQueueItem]);

  const seekTo = useCallback(
    (seconds: number) => {
      const audio = audioRef.current;
      if (!audio) return;
      const dur = Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : duration;
      const clamped = Math.max(0, Math.min(dur || seconds, seconds));
      try {
        audio.currentTime = clamped;
      } catch {
        // ignore
      }
      setCurrentTime(clamped);
      if (activeIdRef.current) {
        void syncQueueStateToCli(activeIdRef.current, { position_seconds: clamped }, false);
      }
    },
    [duration, syncQueueStateToCli],
  );

  const restartTrack = useCallback(() => {
    if (!activeIdRef.current) return;
    selectQueueItem(activeIdRef.current, true, true);
  }, [selectQueueItem]);

  const prevTrack = useCallback(() => {
    const items = queueItemsRef.current;
    if (!items.length) return;
    const idx = items.findIndex((it) => it.id === activeIdRef.current);
    const prevIdx = idx > 0 ? idx - 1 : items.length - 1;
    const wasPlaying = Boolean(audioRef.current && !audioRef.current.paused);
    selectQueueItem(items[prevIdx].id, wasPlaying, false);
  }, [selectQueueItem]);

  const nextTrack = useCallback(() => {
    const items = queueItemsRef.current;
    if (!items.length) return;
    const idx = items.findIndex((it) => it.id === activeIdRef.current);
    const nextIdx = idx >= 0 && idx < items.length - 1 ? idx + 1 : 0;
    const wasPlaying = Boolean(audioRef.current && !audioRef.current.paused);
    selectQueueItem(items[nextIdx].id, wasPlaying, false);
  }, [selectQueueItem]);

  const toggleItemPlayed = useCallback(
    async (item: QueueItem) => {
      const nextPlayed = !item.played;
      if (!nextPlayed) {
        saveLocalPosition(item.id, 0);
      }
      await syncQueueStateToCli(item.id, {
        played: nextPlayed,
        status: nextPlayed ? "played" : "unplayed",
        position_seconds: nextPlayed ? 0 : getRememberedPosition(item),
      });
    },
    [getRememberedPosition, saveLocalPosition, syncQueueStateToCli],
  );

  const appendLog = useCallback(
    (text: string, kind: ConsoleLogEntry["kind"] = "normal", replaceCr = false) => {
      setConsoleLogs((prev) => {
        if (replaceCr && prev.length > 0 && prev[prev.length - 1].kind === "cr") {
          const copy = prev.slice(0, -1);
          copy.push({ id: prev[prev.length - 1].id, text, kind: "cr" });
          return copy;
        }
        return [...prev, { id: logSeqRef.current++, text, kind }];
      });
    },
    [],
  );

  const clearConsoleLogs = useCallback(() => {
    setConsoleLogs([]);
    setTerminalStatus("cleared");
  }, []);

  const executeAndStream = useCallback(
    async (payload: Record<string, unknown>) => {
      if (isRunningRef.current) return;
      isRunningRef.current = true;
      setIsRunning(true);
      setTerminalStatus("synthesizing...");
      void sendOsc("/speak/synthesize/state", [{ type: "string", value: "running" }]);

      try {
        const resp = await fetch("/api/run", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
        });
        if (!resp.ok || !resp.body) {
          appendLog(`HTTP Error: ${resp.status}`, "done-err");
          setTerminalStatus("error");
          void sendOsc("/speak/synthesize/state", [{ type: "string", value: "error" }]);
          return;
        }

        const reader = resp.body.getReader();
        const decoder = new TextDecoder();
        let buffer = "";

        while (true) {
          const { value, done } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });

          const events = buffer.split("\n\n");
          buffer = events.pop() || "";

          for (const rawEv of events) {
            const lines = rawEv.split("\n");
            let evType = "message";
            let dataStr = "";
            for (const l of lines) {
              if (l.startsWith("event:")) evType = l.slice(6).trim();
              else if (l.startsWith("data:")) dataStr += l.slice(5).trim();
            }
            if (!dataStr) continue;
            const data = JSON.parse(dataStr) as {
              command?: string;
              line?: string;
              is_cr?: boolean;
              exit_code?: number;
              output?: { id?: string } | null;
            };

            if (evType === "start" && data.command) {
              appendLog(`$ ${data.command}`, "cmd");
            } else if (evType === "output" && data.line) {
              if (data.is_cr) {
                appendLog(data.line, "cr", true);
              } else {
                appendLog(data.line, "normal", false);
              }
            } else if (evType === "done") {
              if (data.exit_code === 0) {
                setTerminalStatus("exit 0");
                appendLog("✓ exit 0", "done-ok");
                void sendOsc("/speak/synthesize/state", [{ type: "string", value: "done" }]);
                await refreshQueue(false);
                if (data.output?.id) {
                  const newId = data.output.id;
                  setTimeout(() => {
                    selectQueueItem(newId, true, true);
                  }, 25);
                }
              } else {
                setTerminalStatus(`exit ${data.exit_code ?? 1}`);
                appendLog(`✗ exit ${data.exit_code ?? 1}`, "done-err");
                void sendOsc("/speak/synthesize/state", [{ type: "string", value: "error" }]);
              }
            }
          }
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        setTerminalStatus("error");
        appendLog(`Error: ${msg}`, "done-err");
        void sendOsc("/speak/synthesize/state", [{ type: "string", value: "error" }]);
      } finally {
        isRunningRef.current = false;
        setIsRunning(false);
      }
    },
    [appendLog, refreshQueue, selectQueueItem],
  );

  const runSynthesize = useCallback(
    async (req: SynthesizeRequest) => {
      await executeAndStream({
        mode: "narrate",
        engine: req.engine,
        voice: req.voice,
        text: req.text,
        clipboard: req.clipboard,
        raw: req.raw,
        playback_target: req.playbackTarget,
      });
    },
    [executeAndStream],
  );

  const runSubcommand = useCallback(
    async (cmdString: string) => {
      const trimmed = cmdString.trim();
      if (!trimmed) return;
      await executeAndStream({
        mode: "subcommand",
        subcommand_args: trimmed.split(/\s+/),
      });
    },
    [executeAndStream],
  );

  // Subscribe to in-process OSC events so external or sibling panels can drive playback & CLI
  useEffect(() => {
    const unsubSelect = subscribeOsc("/speak/queue/select", (_addr, args) => {
      const id = args[0]?.type === "string" ? args[0].value : "";
      const auto = args[1]?.type === "bool" ? args[1].value : true;
      const zero = args[2]?.type === "bool" ? args[2].value : false;
      if (id) selectQueueItem(id, auto, zero);
    });
    const unsubTransport = subscribeOsc("/speak/player/transport", (_addr, args) => {
      const action = args[0]?.type === "string" ? args[0].value : "";
      if (action === "toggle") togglePlayPause();
      else if (action === "play") audioRef.current?.play().catch(() => {});
      else if (action === "pause") audioRef.current?.pause();
      else if (action === "prev") prevTrack();
      else if (action === "next") nextTrack();
      else if (action === "restart") restartTrack();
    });
    const unsubCli = subscribeOsc("/speak/console/run", (_addr, args) => {
      const cmd = args[0]?.type === "string" ? args[0].value : "";
      if (cmd) void runSubcommand(cmd);
    });
    return () => {
      unsubSelect();
      unsubTransport();
      unsubCli();
    };
  }, [nextTrack, prevTrack, restartTrack, runSubcommand, selectQueueItem, togglePlayPause]);

  // Persistent hidden <audio> element event loop (survives Dockview panel drag/re-dock!)
  useEffect(() => {
    const audio = audioRef.current;
    if (!audio) return;

    let rafId = 0;
    const tick = () => {
      if (!audio.paused) {
        setCurrentTime(audio.currentTime || 0);
        rafId = requestAnimationFrame(tick);
      }
    };

    const onPlay = () => {
      setIsPlaying(true);
      setBeaconStatus("playing");
      rafId = requestAnimationFrame(tick);
    };

    const onPause = () => {
      cancelAnimationFrame(rafId);
      setIsPlaying(false);
      if (audio.ended) return;
      const pos = audio.currentTime || 0;
      setCurrentTime(pos);
      setBeaconStatus("paused");
      if (activeIdRef.current) {
        void syncQueueStateToCli(activeIdRef.current, { position_seconds: pos });
      }
    };

    const onTimeUpdate = () => {
      const cur = audio.currentTime || 0;
      setCurrentTime(cur);
      if (Number.isFinite(audio.duration) && audio.duration > 0) {
        setDuration(audio.duration);
      }
      if (activeIdRef.current && !audio.paused) {
        saveLocalPosition(activeIdRef.current, cur);
        const now = Date.now();
        if (now - lastSyncedAtRef.current > 3000) {
          lastSyncedAtRef.current = now;
          void syncQueueStateToCli(
            activeIdRef.current,
            { position_seconds: cur, status: "playing" },
            false,
          );
        }
      }
    };

    const onEnded = async () => {
      cancelAnimationFrame(rafId);
      setIsPlaying(false);
      setBeaconStatus("played");
      const dur = Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : 0;
      setCurrentTime(dur);

      const finishedId = activeIdRef.current;
      if (finishedId) {
        saveLocalPosition(finishedId, 0);
        await syncQueueStateToCli(finishedId, {
          played: true,
          status: "played",
          position_seconds: 0,
        });

        const items = queueItemsRef.current;
        const currentIdx = items.findIndex((it) => it.id === finishedId);
        const nextUnplayed =
          items.find((it, idx) => idx > currentIdx && !it.played) ||
          items.find((it) => !it.played && it.id !== finishedId);
        if (nextUnplayed) {
          selectQueueItem(nextUnplayed.id, true, false);
        }
      }
    };

    const onVisibility = () => {
      if (
        document.visibilityState === "hidden" &&
        activeIdRef.current &&
        audio.currentTime > 0 &&
        navigator.sendBeacon
      ) {
        const payload = JSON.stringify({
          id: activeIdRef.current,
          position_seconds: audio.currentTime,
        });
        navigator.sendBeacon("/api/queue/state", new Blob([payload], { type: "application/json" }));
      }
    };

    audio.addEventListener("play", onPlay);
    audio.addEventListener("pause", onPause);
    audio.addEventListener("timeupdate", onTimeUpdate);
    audio.addEventListener("ended", onEnded);
    document.addEventListener("visibilitychange", onVisibility);

    return () => {
      cancelAnimationFrame(rafId);
      audio.removeEventListener("play", onPlay);
      audio.removeEventListener("pause", onPause);
      audio.removeEventListener("timeupdate", onTimeUpdate);
      audio.removeEventListener("ended", onEnded);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [saveLocalPosition, selectQueueItem, syncQueueStateToCli]);

  const activeItem = useMemo(
    () => queueItems.find((it) => it.id === activeId) || null,
    [activeId, queueItems],
  );

  const teleprompter = useMemo(
    () => buildTeleprompterModel(activeItem?.transcript || "", activeItem?.timing),
    [activeItem],
  );

  const value = useMemo<SpeakStoreValue>(
    () => ({
      schema,
      refreshSchema,
      selectedEngine,
      selectedVoice,
      setEngineAndVoice,
      getVoicesForEngine,
      toggleFavoriteVoice,
      saveCustomVoice,
      removeCustomVoice,
      emphasis,
      setEmphasis,
      viewMode,
      setViewMode,
      queueItems,
      queueCounts,
      queueFilter,
      setQueueFilter,
      activeId,
      activeItem,
      teleprompter,
      isPlaying,
      currentTime,
      duration: duration || activeItem?.duration_seconds || 0,
      beaconStatus,
      getRememberedPosition,
      selectQueueItem,
      togglePlayPause,
      seekTo,
      restartTrack,
      prevTrack,
      nextTrack,
      toggleItemPlayed,
      refreshQueue,
      isRunning,
      terminalStatus,
      consoleLogs,
      clearConsoleLogs,
      runSynthesize,
      runSubcommand,
    }),
    [
      activeId,
      activeItem,
      beaconStatus,
      clearConsoleLogs,
      consoleLogs,
      currentTime,
      duration,
      emphasis,
      getRememberedPosition,
      isPlaying,
      isRunning,
      nextTrack,
      prevTrack,
      queueCounts,
      queueFilter,
      queueItems,
      refreshQueue,
      refreshSchema,
      removeCustomVoice,
      restartTrack,
      runSubcommand,
      runSynthesize,
      saveCustomVoice,
      schema,
      seekTo,
      selectQueueItem,
      selectedEngine,
      selectedVoice,
      setEngineAndVoice,
      getVoicesForEngine,
      teleprompter,
      terminalStatus,
      toggleFavoriteVoice,
      toggleItemPlayed,
      togglePlayPause,
      viewMode,
    ],
  );

  return (
    <SpeakContext.Provider value={value}>
      {children}
      <audio ref={audioRef} preload="metadata" style={{ display: "none" }} />
    </SpeakContext.Provider>
  );
}
