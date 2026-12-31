export type EmphasisMode = "bold" | "underline" | "both" | "inverse";
export type ViewMode = "scroll" | "window";
export type QueueFilter = "all" | "unplayed" | "played";
export type PlaybackTarget = "browser" | "host";

export interface RealizationDetail {
  voice?: string;
  language_code?: string;
  blend?: { voice: string; weight: number }[];
}

export interface SpeakPersona {
  id: string;
  name: string;
  intent: string;
  style: string;
  glyph: string;
  ansi_color: number;
  hex_color: string;
  realizations: string[];
  realization_details: Record<string, RealizationDetail>;
}

export interface SpeakEngine {
  id: string;
  label: string;
  deployment: string;
  capabilities: string[];
  models: string[];
  default_persona: string;
}

export interface SpeakSchema {
  cli_path: string;
  user_config: Record<string, string>;
  help: {
    raw_help: string;
    subcommands: { signature: string; description: string }[];
    options: Record<string, unknown>[];
    audio_tags: string[];
  };
  engines: SpeakEngine[];
  personas: SpeakPersona[];
  highlights: string[];
  emphasis_styles: EmphasisMode[];
}

export interface TimingClause {
  text?: string;
  words?: string[];
  start?: number;
  end?: number;
  speech_end?: number;
}

export interface TimingMetadata {
  cleaned_text?: string;
  total_duration?: number;
  clauses?: TimingClause[];
}

export interface QueueItem {
  id: string;
  filename: string;
  url: string;
  duration_seconds: number;
  voice: string;
  engine: string;
  transcript: string;
  played: boolean;
  status: string;
  position_seconds: number;
  created_at?: string;
  timing?: TimingMetadata | null;
}

export interface QueueCounts {
  total: number;
  unplayed: number;
  played: number;
}

export interface QueuePayload {
  active_id?: string | null;
  counts?: QueueCounts;
  items: QueueItem[];
}

export interface ConsoleLogEntry {
  id: number;
  text: string;
  kind: "normal" | "cmd" | "cr" | "done-ok" | "done-err";
}
