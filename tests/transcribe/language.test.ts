/**
 * Language preservation tests. Run with `npm run test:language`.
 */
import assert from "node:assert/strict";
import { loadTranscriptPayload, normalizeLanguageCode, parseManualTranscript } from "../../lib/transcribe";

// A stored transcript keeps its original language instead of being reset to English.
const stored = JSON.stringify({
  text: "Bonjour tout le monde",
  language: "fr",
  segments: [{ start: 0, end: 1, text: "Bonjour tout le monde" }],
  alignment: "segment",
  provider: "stored",
});
const loaded = loadTranscriptPayload(stored);
assert.equal(loaded.language, "fr", "stored language is preserved");

// Manual transcripts do not assume English.
const manual = parseManualTranscript(
  "00:00:01,000 --> 00:00:04,000\nBonjour tout le monde",
  10,
);
assert.notEqual(manual.language, "en", "manual transcript does not default to English");

// A Spanish transcript keeps its language.
const storedEs = JSON.stringify({
  text: "Hola mundo",
  language: "es",
  segments: [{ start: 0, end: 1, text: "Hola mundo" }],
  alignment: "segment",
  provider: "stored",
});
assert.equal(loadTranscriptPayload(storedEs).language, "es", "Spanish language is preserved");

assert.equal(normalizeLanguageCode("Hindi"), "hi");
assert.equal(normalizeLanguageCode("English"), "en");
assert.equal(normalizeLanguageCode("French"), "fr");
assert.equal(normalizeLanguageCode("Spanish"), "es");
assert.equal(normalizeLanguageCode("Portuguese"), "pt");
assert.equal(normalizeLanguageCode("Arabic"), "ar");
assert.equal(normalizeLanguageCode("HINDI"), "hi");
assert.equal(normalizeLanguageCode("hi-IN"), "hi");
assert.equal(normalizeLanguageCode("auto"), undefined);

console.log("✓ language preservation checks passed");
