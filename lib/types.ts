export type AspectRatio = "9:16" | "16:9" | "1:1" | "4:5";
export type CaptionPreset =
  | "clean"
  | "bold"
  | "minimal"
  | "podcast"
  | "highlight"
  | "social"
  | "neon"
  | "retro"
  | "cinematic"
  | "comic";

export type Word = { word: string; start: number; end: number };
export type Segment = {
  start: number;
  end: number;
  text: string;
  words?: Word[];
};
export type TranscriptPayload = {
  text: string;
  language: string;
  segments: Segment[];
  words?: Word[];
  alignment: "word" | "segment" | "estimated";
  provider: string;
};

export type ClipSettings = {
  trimStart?: number;
  trimEnd?: number;
  aspectRatio?: AspectRatio;
  resolution?: 720 | 1080;
  captionPreset?: CaptionPreset;
  captionText?: string;
  captionPosition?: "top" | "middle" | "bottom";
  captionSize?: number; // 0.7 - 1.4
  captionColor?: string;
  highlightColor?: string;
  background?: "none" | "blur";
  cropX?: number; // -1..1
  cropY?: number; // -1..1
  reframeMode?: "auto" | "speaker" | "multi" | "center" | "manual";
  reframeSubject?: "auto" | "person1" | "person2" | "person3";
  reframeSensitivity?: "low" | "balanced" | "high";
  reframeCamera?: "smooth" | "dynamic" | "fast" | "cinematic" | "normal" | "responsive";
  reframeZoom?: number;
  reframeLock?: boolean;
  reframeKeyframes?: Array<{ time: number; x: number; y: number }>;
  reframeAnalysisId?: string;
  volume?: number; // 0..2
  normalizeAudio?: boolean;
  audioTracks?: Array<{
    id?: string;
    voiceoverId?: string;
    key: string;
    url?: string;
    label?: string;
    startSec?: number;
    duration?: number;
    trimStart?: number;
    volume?: number;
    fadeIn?: number;
    fadeOut?: number;
    muted?: boolean;
  }>;
  watermark?: boolean;
  watermarkPosition?: "top-left" | "top-right" | "bottom-left" | "bottom-right";
  watermarkKey?: string;
};

export type SourceType = "upload" | "url" | "youtube" | "gdrive" | "twitch" | "kick";

export type ProjectRow = {
  id: string;
  user_id: string;
  title: string;
  source_type: SourceType;
  source_url: string | null;
  platform: string | null;
  source_video_id: string | null;
  source_content_type: string | null;
  source_channel: string | null;
  source_thumbnail_url: string | null;
  source_duration: number | null;
  source_live: number;
  source_media_url: string | null;
  import_note: string | null;
  original_video_key: string | null;
  duration: number | null;
  width: number | null;
  height: number | null;
  file_size: number | null;
  status: string;
  error_message: string | null;
  thumbnail_key: string | null;
  clip_length: string;
  clip_count: number;
  aspect_ratio: AspectRatio;
  caption_preset: CaptionPreset;
  transcription_source: string;
  transcript_mode: string | null;
  ai_prompt: string | null;
  ai_settings: string | null;
  analysis_start: number | null;
  analysis_end: number | null;
  min_clip_duration: number | null;
  max_clip_duration: number | null;
  clip_duration_exact: number;
  charged: number;
  created_at: string;
  updated_at: string;
};

export type PlatformConnectionRow = {
  id: string;
  user_id: string;
  platform: string;
  platform_user_id: string;
  scopes: string;
  expires_at: string;
  created_at: string;
  updated_at: string;
};

export type ClipRow = {
  id: string;
  project_id: string;
  user_id: string;
  title: string;
  description: string;
  start_time: number;
  end_time: number;
  duration: number;
  transcript: string;
  engagement_score: number;
  reason: string;
  thumbnail_key: string | null;
  video_key: string | null;
  status: string;
  settings: string;
  created_at: string;
  updated_at: string;
};

export type JobRow = {
  id: string;
  project_id: string | null;
  user_id: string;
  clip_id: string | null;
  analysis_id: string | null;
  voiceover_id: string | null;
  type: string;
  status: string;
  stage: string;
  progress: number;
  error_message: string | null;
  attempts: number;
  priority?: number;
  run_after?: string | null;
  cancel_requested?: number;
  detail?: string | null;
  eta_seconds?: number | null;
  worker_id?: string | null;
  heartbeat_at?: string | null;
  created_at: string;
  updated_at: string;
};

export type UserRow = {
  id: string;
  email: string;
  name: string;
  password_hash: string;
  avatar_url: string;
  email_verified: number;
  plan: string;
  role: string;
  created_at: string;
};
