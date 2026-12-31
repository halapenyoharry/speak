import test from "node:test";
import assert from "node:assert/strict";
import {
  buildTeleprompterModel,
  cleanMarkdown,
  findActiveWordPosition,
  formatMMSS,
} from "./teleprompter.ts";

test("cleanMarkdown strips headings, links, fences, and emphasis markers cleanly", () => {
  const cleaned = cleanMarkdown("## Section Title\n\nRead **bold** from [guide](https://example.com) and `foo`.");
  assert.match(cleaned, /Section Title:/);
  assert.match(cleaned, /Read bold from guide and foo\./);
  assert.doesNotMatch(cleaned, /\*\*/);
});

test("buildTeleprompterModel weights clause timings by syllables and locates active words", () => {
  const model = buildTeleprompterModel("Hello world. Visual telemetry online.", {
    total_duration: 3.0,
    clauses: [
      { text: "Hello world.", start: 0.0, speech_end: 1.0 },
      { text: "Visual telemetry online.", start: 1.2, speech_end: 2.8 },
    ],
  });
  assert.equal(model.words.length, 5);
  assert.equal(model.wordTimings.length, 5);

  const [lineAtStart, wordAtStart] = findActiveWordPosition(model, 0.05, 3.0);
  assert.equal(lineAtStart, 0);
  assert.equal(wordAtStart, 0);

  const [lineNearEnd, wordNearEnd] = findActiveWordPosition(model, 2.7, 3.0);
  assert.ok(lineNearEnd >= 1);
  assert.ok(wordNearEnd >= 0);
});

test("formatMMSS renders zero-padded minutes and seconds", () => {
  assert.equal(formatMMSS(0), "00:00");
  assert.equal(formatMMSS(65.4), "01:05");
});
