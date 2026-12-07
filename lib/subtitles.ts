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

function chunkWords(words: Word[], maxChars = 30): Chunk[] {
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
};

/** Builds an ASS subtitle file with word-level active-word highlighting. */
export function buildAss(opts: AssOptions): string {
  const style = getPreset(opts.preset);
  const primary = hexToAss(opts.primaryColor || style.primary);
  const highlight = hexToAss(opts.highlightColor || style.highlight);
  const outline = hexToAss(style.outline);
  const back = style.box ? hexToAss(style.boxColor, 40) : hexToAss("#000000", 160);
  const fontSize = Math.round(
    opts.height * 0.048 * style.sizeFactor * (opts.size ?? 1),
  );
  const margin = Math.round(opts.height * (opts.position === "middle" ? 0 : 0.07));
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
Style: Cap,${style.font},${fontSize},${primary},${primary},${outline},${back},${style.bold ? -1 : 0},0,0,0,100,100,0.4,0,${style.box ? 3 : 1},${style.outlineWidth},${style.shadow},${alignment},${Math.round(opts.width * 0.08)},${Math.round(opts.width * 0.08)},${margin},1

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
    const lines = chunkText(opts.captionText, 40);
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
    const chunks = chunkWords(words);
    for (const chunk of chunks) {
      for (let i = 0; i < chunk.words.length; i += 1) {
        const active = chunk.words[i];
        const start = i === 0 ? Math.max(0, active.start - 0.08) : active.start;
        const end = i === chunk.words.length - 1 ? active.end + 0.25 : chunk.words[i + 1].start;
        if (end <= start) continue;
        const parts = chunk.words.map((w, idx) => {
          const text = style.uppercase ? w.word.toUpperCase() : w.word;
          const safe = escapeAss(text);
          return idx === i ? `{\\c${highlight}}${safe}{\\c${primary}}` : safe;
        });
        events.push(
          `Dialogue: 0,${assTime(start)},${assTime(end)},Cap,,0,0,0,,${parts.join(" ")}`,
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
    const piece = sentence.trim();
    if (!piece) continue;
    if ((current + " " + piece).trim().length > maxChars && current) {
      lines.push(current.trim());
      current = piece;
    } else {
      current = `${current} ${piece}`.trim();
    }
  }
  if (current) lines.push(current);
  return lines.slice(0, 24);
}
