import type { CaptionPreset, Word } from "./types";

export type CaptionStyle = {
  id: CaptionPreset;
  label: string;
  description: string;
  font: string;
  bold: boolean;
  uppercase: boolean;
  primary: string;
  highlight: string;
  outline: string;
  outlineWidth: number;
  shadow: number;
  box: boolean;
  boxColor: string;
  sizeFactor: number;
  pro: boolean;
};

export const CAPTION_PRESETS: CaptionStyle[] = [
  {
    id: "clean",
    label: "Clean",
    description: "Crisp white sans-serif with a soft outline.",
    font: "DejaVu Sans",
    bold: true,
    uppercase: false,
    primary: "#FFFFFF",
    highlight: "#8B5CF6",
    outline: "#000000",
    outlineWidth: 2.5,
    shadow: 1,
    box: false,
    boxColor: "#000000",
    sizeFactor: 1,
    pro: false,
  },
  {
    id: "bold",
    label: "Bold",
    description: "Heavy uppercase captions built for the feed.",
    font: "DejaVu Sans",
    bold: true,
    uppercase: true,
    primary: "#FFFFFF",
    highlight: "#22D3EE",
    outline: "#05070D",
    outlineWidth: 4,
    shadow: 2,
    box: false,
    boxColor: "#000000",
    sizeFactor: 1.08,
    pro: false,
  },
  {
    id: "minimal",
    label: "Minimal",
    description: "Understated lowercase type, no decoration.",
    font: "DejaVu Sans",
    bold: false,
    uppercase: false,
    primary: "#F8FAFC",
    highlight: "#C4B5FD",
    outline: "#000000",
    outlineWidth: 1,
    shadow: 0,
    box: false,
    boxColor: "#000000",
    sizeFactor: 0.95,
    pro: false,
  },
  {
    id: "podcast",
    label: "Podcast",
    description: "Dark caption plate, roomy line spacing.",
    font: "DejaVu Serif",
    bold: true,
    uppercase: false,
    primary: "#FFF7ED",
    highlight: "#FBBF24",
    outline: "#000000",
    outlineWidth: 1,
    shadow: 0,
    box: true,
    boxColor: "#111827",
    sizeFactor: 0.95,
    pro: true,
  },
  {
    id: "highlight",
    label: "Highlight",
    description: "Violet active-word highlight with a punchy box.",
    font: "DejaVu Sans",
    bold: true,
    uppercase: true,
    primary: "#FFFFFF",
    highlight: "#8B5CF6",
    outline: "#0B0614",
    outlineWidth: 3,
    shadow: 1,
    box: true,
    boxColor: "#1F1147",
    sizeFactor: 1.05,
    pro: true,
  },
  {
    id: "social",
    label: "Social Media",
    description: "Big, bright, and impossible to miss on mobile.",
    font: "DejaVu Sans",
    bold: true,
    uppercase: true,
    primary: "#FFFFFF",
    highlight: "#F472B6",
    outline: "#1A0310",
    outlineWidth: 5,
    shadow: 2,
    box: false,
    boxColor: "#000000",
    sizeFactor: 1.16,
    pro: true,
  },
  {
    id: "neon",
    label: "Neon",
    description: "Glowing cyberpunk captions with a soft bloom.",
    font: "DejaVu Sans",
    bold: true,
    uppercase: true,
    primary: "#E0F7FF",
    highlight: "#FF2D95",
    outline: "#0A0A1F",
    outlineWidth: 3,
    shadow: 3,
    box: false,
    boxColor: "#000000",
    sizeFactor: 1.1,
    pro: true,
  },
  {
    id: "retro",
    label: "Retro",
    description: "Warm vintage type with a soft plate.",
    font: "DejaVu Serif",
    bold: true,
    uppercase: false,
    primary: "#FDE68A",
    highlight: "#F97316",
    outline: "#3B1F0A",
    outlineWidth: 2,
    shadow: 1,
    box: true,
    boxColor: "#2A1A0A",
    sizeFactor: 1,
    pro: true,
  },
  {
    id: "cinematic",
    label: "Cinematic",
    description: "Clean wide captions for long-form storytelling.",
    font: "DejaVu Sans",
    bold: false,
    uppercase: false,
    primary: "#F1F5F9",
    highlight: "#38BDF8",
    outline: "#0F172A",
    outlineWidth: 1.5,
    shadow: 0,
    box: false,
    boxColor: "#000000",
    sizeFactor: 0.9,
    pro: true,
  },
  {
    id: "comic",
    label: "Comic",
    description: "Punchy outlined type for playful clips.",
    font: "DejaVu Sans",
    bold: true,
    uppercase: false,
    primary: "#FEF08A",
    highlight: "#EF4444",
    outline: "#111827",
    outlineWidth: 5,
    shadow: 2,
    box: false,
    boxColor: "#000000",
    sizeFactor: 1.15,
    pro: true,
  },
];

export function getPreset(id: string | undefined): CaptionStyle {
  return CAPTION_PRESETS.find((p) => p.id === id) ?? CAPTION_PRESETS[1];
}

export function hexToAss(hex: string, alpha = 0): string {
  const clean = hex.replace("#", "").padEnd(6, "0").slice(0, 6);
  const r = clean.slice(0, 2);
  const g = clean.slice(2, 4);
  const b = clean.slice(4, 6);
  const a = Math.max(0, Math.min(255, Math.round(alpha))).toString(16).padStart(2, "0");
  return `&H${a}${b}${g}${r}`.toUpperCase();
}

const assTime = (seconds: number) => {
  const s = Math.max(0, seconds);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = (s % 60).toFixed(2).padStart(5, "0");
  return `${h}:${String(m).padStart(2, "0")}:${sec}`;
};

const escapeAss = (text: string) =>
  text.replace(/\\/g, "\\\\").replace(/\{/g, "\\{").replace(/\}/g, "\\}").replace(/\n/g, "\\N");

type Chunk = { words: Word[]; text: string };

function chunkWords(words: Word[], maxChars: number): Chunk[] {
  const chunks: Chunk[] = [];
  let current: Word[] = [];
  const flush = () => {
    if (!current.length) return;
    chunks.push({
      words: current,
      text: current.map((w) => w.word).join(" ").replace(/\s+([,.!?;:])/g, "$1"),
    });
    current = [];
  };
  for (let i = 0; i < words.length; i += 1) {
    const word = words[i];
    const next = words[i + 1];
    current.push(word);
    const textLen = current.map((w) => w.word).join(" ").length;
    const gap = next ? next.start - word.end : 0;
    const endsSentence = /[.!?]$/.test(word.word);
    if (!next || textLen >= maxChars || gap > 0.7 || endsSentence || current.length >= 6) {
      flush();
    }
  }
  flush();
  return chunks;
}

/**
 * Wraps one caption chunk onto at most two lines, keeping the active-word
 * highlight on the right word. Without this, a long chunk runs past the frame
 * edge because the ASS file disables automatic wrapping.
 */
function layoutChunk(
  chunk: Chunk,
  activeIndex: number,
  style: CaptionStyle,
  maxChars: number,
  highlight: string,
  primary: string,
) {
  const lines: string[] = [];
  let line = "";
  let lineLength = 0;
  for (let index = 0; index < chunk.words.length; index += 1) {
    const display = style.uppercase ? chunk.words[index].word.toUpperCase() : chunk.words[index].word;
    const safe = escapeAss(display);
    const token = index === activeIndex ? `{\\c${highlight}}${safe}{\\c${primary}}` : safe;
    const addition = lineLength ? display.length + 1 : display.length;
    if (lineLength && lineLength + addition > maxChars) {
      lines.push(line);
      line = token;
      lineLength = display.length;
    } else {
      line = line ? `${line} ${token}` : token;
      lineLength += addition;
    }
  }
  if (line) lines.push(line);
  return lines.join("\\N");
}

export type AssOptions = {
  words: Word[];
  start: number;
  end: number;
  preset: CaptionPreset;
  width: number;
  height: number;
  position?: "top" | "middle" | "bottom";
  size?: number;
  primaryColor?: string;
  highlightColor?: string;
  captionText?: string;
  /** Family actually installed on the render host; overrides the preset font. */
  fontFamily?: string;
};

/** Builds an ASS subtitle file with word-level active-word highlighting. */
export function buildAss(opts: AssOptions): string {
  const style = getPreset(opts.preset);
  // Use the resolved family so a font that is not installed falls back to one
  // that is, instead of relying on libass substitution.
  const fontFamily = (opts.fontFamily ?? "").trim() || style.font;
  const primary = hexToAss(opts.primaryColor || style.primary);
  const highlight = hexToAss(opts.highlightColor || style.highlight);
  const outline = hexToAss(style.outline);
  const back = style.box ? hexToAss(style.boxColor, 40) : hexToAss("#000000", 160);
  // Type is sized from the frame height, but capped by the frame width so a
  // full line always fits. Bottom captions are lifted clear of the platform UI
  // bar (the comment field, action rail and progress bar on TikTok/Reels).
  const portrait = opts.height > opts.width;
  const fontSize = Math.max(
    18,
    Math.round(
      Math.min(opts.height * 0.048 * style.sizeFactor * (opts.size ?? 1), opts.width * 0.11),
    ),
  );
  const maxChars = Math.max(
    8,
    Math.min(
      30,
      Math.floor((opts.width * (style.box ? 0.78 : 0.84)) / (fontSize * 0.62)),
    ),
  );
  const margin = Math.round(
    opts.height * (opts.position === "middle" ? 0 : portrait ? 0.15 : 0.08),
  );
  const alignment = opts.position === "top" ? 8 : opts.position === "middle" ? 5 : 2;

  const header = `[Script Info]
ScriptType: v4.00+
PlayResX: ${opts.width}
PlayResY: ${opts.height}
WrapStyle: 2
ScaledBorderAndShadow: yes
YCbCr Matrix: TV.709

[V4+ Styles]
Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding
Style: Cap,${fontFamily},${fontSize},${primary},${primary},${outline},${back},${style.bold ? -1 : 0},0,0,0,100,100,0.4,0,${style.box ? 3 : 1},${style.outlineWidth},${style.shadow},${alignment},${Math.round(opts.width * 0.08)},${Math.round(opts.width * 0.08)},${margin},1

[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
`;

  let words = opts.words.filter((w) => w.end > opts.start && w.start < opts.end);
  words = words.map((w) => ({
    word: w.word,
    start: Math.max(0, w.start - opts.start),
    end: Math.min(opts.end - opts.start, Math.max(w.start + 0.05, w.end - opts.start)),
  }));

  const events: string[] = [];

  if (opts.captionText && opts.captionText.trim()) {
    // Manually edited captions replace transcription timing with even distribution.
    const lines = chunkText(opts.captionText, maxChars);
    const duration = opts.end - opts.start;
    const per = duration / Math.max(1, lines.length);
    lines.forEach((line, i) => {
      events.push(
        `Dialogue: 0,${assTime(i * per)},${assTime((i + 1) * per)},Cap,,0,0,0,,${escapeAss(
          style.uppercase ? line.toUpperCase() : line,
        )}`,
      );
    });
  } else if (words.length) {
    const chunks = chunkWords(words, maxChars);
    // Cursor keeps events strictly sequential: overlapping word timings from a
    // provider would otherwise show two captions at once.
    let cursor = 0;
    for (const chunk of chunks) {
      for (let i = 0; i < chunk.words.length; i += 1) {
        const active = chunk.words[i];
        const next = chunk.words[i + 1];
        const start = Math.max(cursor, i === 0 ? active.start - 0.08 : active.start);
        const end = Math.max(start + 0.12, next ? next.start : active.end + 0.25);
        cursor = end;
        events.push(
          `Dialogue: 0,${assTime(start)},${assTime(end)},Cap,,0,0,0,,${layoutChunk(
            chunk,
            i,
            style,
            maxChars,
            highlight,
            primary,
          )}`,
        );
      }
    }
  }

  return `${header}${events.join("\n")}\n`;
}

function chunkText(text: string, maxChars: number): string[] {
  const sentences = text
    .replace(/\s+/g, " ")
    .trim()
    .match(/[^.!?]+[.!?]?/g) ?? [text];
  const lines: string[] = [];
  let current = "";
  for (const sentence of sentences) {
    for (const word of sentence.trim().split(/\s+/).filter(Boolean)) {
      if ((current + " " + word).trim().length > maxChars && current) {
        lines.push(current.trim());
        current = word;
      } else {
        current = `${current} ${word}`.trim();
      }
    }
  }
  if (current) lines.push(current);
  return lines.slice(0, 24);
}
