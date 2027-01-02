export type EmphasisMode = "bold" | "underline" | "both" | "inverse";
export type ViewMode = "scroll" | "window";
export type QueueFilter = "all" | "unplayed" | "played";
export type PlaybackTarget = "browser" | "host";
export type VoiceFilterMode = "all" | "favorites" | "custom";

export interface CustomVoiceSpec {
  base?: string;
  speed?: number;
  prefix?: string;
  ref_wav?: string;
  ref_text?: string;
}

export interface SpeakVoice {
  id: string;
  name: string;
  engine: string;
  language_code: string;
  style: string;
  description: string;
  is_favorite: boolean;
  is_custom: boolean;
  is_default?: boolean;
  glyph: string;
  ansi_color: number;
  hex_color: string;
  custom_spec?: CustomVoiceSpec;
}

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
  is_favorite?: boolean;
  is_custom?: boolean;
}

export interface SpeakEngine {
  id: string;
  label: string;
  deployment: string;
  capabilities: string[];
  ui_features?: string[];
  models: string[];
  default_voice: string;
  declared_default_voice?: string;
  default_persona?: string;
  status?: string;
  resident?: boolean;
  download_pct?: number | null;
  sample_rate?: number;
  voice_count?: number;
  favorite_count?: number;
  custom_count?: number;
}

export interface CustomVoiceSaveInput {
  name: string;
  engine: string;
  base?: string;
  speed?: number;
  prefix?: string;
  ref_queue_id?: string;
  ref_wav?: string;
  ref_text?: string;
  description?: string;
}

export interface SpeakSchema {
  cli_path: string;
  user_config: Record<string, string>;
  tts_url?: string;
  remote_host?: string;
  help: {
    raw_help: string;
    subcommands: { signature: string; description: string }[];
    options: Record<string, unknown>[];
    audio_tags: string[];
  };
  engines: SpeakEngine[];
  voices_by_engine?: Record<string, SpeakVoice[]>;
  favorites?: Record<string, string[]>;
  custom_voices?: Record<string, unknown>;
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
