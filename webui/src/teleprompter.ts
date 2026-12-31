import type { TimingMetadata } from "./types";

export interface TeleprompterModel {
  cleanedText: string;
  words: string[];
  lineGroups: string[][];
  wordTimings: [number, number][];
}

export function cleanMarkdown(text: string): string {
  if (!text) return "";
  return text
    .replace(/^\s*```[^\n]*\n?/gm, "\n")
    .replace(/^\s*(?:[*_-]\s*){3,}\s*$/gm, "\n")
    .replace(/(?:^|\s)\*{3,}(?:\s|$)/g, " ")
    .replace(/^\s*#{1,6}\s+(.+?)\s*#*$/gm, "$1:")
    .replace(/!\[([^\]]*)\]\([^)]+\)/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    .replace(/\*{1,3}([^*\n]+?)\*{1,3}/g, "$1")
    .replace(/`+([^`\n]+?)`+/g, "$1")
    .replace(/\*+/g, "")
    .trim();
}

export function estimateSyllables(word: string): number {
  const clean = word.replace(/[^a-zA-Z]/g, "").toLowerCase();
  if (clean.length <= 3) return 1;
  const m = clean.match(/[aeiouy]+/g);
  return m ? Math.max(1, m.length) : 1;
}

export function wrapWordsIntoLines(words: string[], maxChars = 44): string[][] {
  const groups: string[][] = [];
  let current: string[] = [];
  let curLen = 0;

  for (const w of words) {
    const wLen = w.length;
    if (current.length > 0 && curLen + 1 + wLen > maxChars) {
      groups.push(current);
      current = [w];
      curLen = wLen;
    } else {
      current.push(w);
      curLen += current.length === 1 ? wLen : 1 + wLen;
      if (
        w.endsWith(".") ||
        w.endsWith("!") ||
        w.endsWith("?") ||
        (curLen >= 18 && (w.endsWith(",") || w.endsWith(":") || w.endsWith(";")))
      ) {
        groups.push(current);
        current = [];
        curLen = 0;
      }
    }
  }
  if (current.length > 0) groups.push(current);
  return groups;
}

export function buildTeleprompterModel(
  text: string,
  timingMeta?: TimingMetadata | null,
): TeleprompterModel {
  const cleanedText = cleanMarkdown(text || "");
  const words: string[] = [];
  const lineGroups: string[][] = [];
  const wordTimings: [number, number][] = [];

  if (timingMeta && Array.isArray(timingMeta.clauses) && timingMeta.clauses.length > 0) {
    for (const c of timingMeta.clauses) {
      const cWords =
        c.words && c.words.length > 0
          ? c.words
          : (c.text || "").split(/\s+/).filter(Boolean);
      if (!cWords.length) continue;
      const cStart = Number(c.start || 0);
      const cEnd = Number(c.speech_end ?? c.end ?? cStart + 0.2);
      const cDur = Math.max(0.02, cEnd - cStart);

      const cLines = wrapWordsIntoLines(cWords, 44);
      lineGroups.push(...cLines);
      words.push(...cWords);

      const weights = cWords.map(estimateSyllables);
      const totW = weights.reduce((a, b) => a + b, 0) || 1;
      let tCursor = cStart;
      for (const wWeight of weights) {
        const wDur = cDur * (wWeight / totW);
        wordTimings.push([tCursor, tCursor + wDur]);
        tCursor += wDur;
      }
    }
  } else {
    const splitWords = cleanedText.split(/\s+/).filter(Boolean);
    words.push(...splitWords);
    lineGroups.push(...wrapWordsIntoLines(splitWords, 44));
  }

  return { cleanedText, words, lineGroups, wordTimings };
}

export function findActiveWordPosition(
  model: TeleprompterModel,
  elapsed: number,
  duration: number,
): [number, number] {
  const totalWords = model.words.length;
  if (!totalWords || !model.lineGroups.length) return [0, 0];

  let currWordIdx = 0;
  if (model.wordTimings.length === totalWords) {
    for (let i = 0; i < totalWords; i++) {
      if (elapsed >= model.wordTimings[i][0]) {
        currWordIdx = i;
      } else {
        break;
      }
    }
  } else {
    const ratio = duration > 0 ? Math.min(1, Math.max(0, elapsed / duration)) : 0;
    currWordIdx = Math.min(totalWords - 1, Math.max(0, Math.floor(ratio * totalWords)));
  }

  let wordCounter = 0;
  for (let lIdx = 0; lIdx < model.lineGroups.length; lIdx++) {
    const lineWords = model.lineGroups[lIdx];
    if (wordCounter + lineWords.length > currWordIdx) {
      return [lIdx, currWordIdx - wordCounter];
    }
    wordCounter += lineWords.length;
  }
  const lastIdx = model.lineGroups.length - 1;
  return [lastIdx, model.lineGroups[lastIdx].length - 1];
}

export function formatMMSS(sec: number): string {
  if (!Number.isFinite(sec) || sec < 0) return "00:00";
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}
