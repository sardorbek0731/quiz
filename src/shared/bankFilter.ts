import { questionText } from "./questionCopies.ts";

export const normalizeTopic = (s: string) =>
  questionText(s)
    .toLowerCase()
    .replace(/['‘’ʻʼ]/gu, "'")
    .replace(/\p{Pd}/gu, "-");
export const bankWords = (s: string) =>
  normalizeTopic(s).match(
    /[\p{L}\p{M}\p{N}]+(?:'[\p{L}\p{M}\p{N}]*)*|[^\s\p{L}\p{M}\p{N}']+/gu,
  ) ?? [];

export function bankFilter(q: string, topic: string, type: string) {
  const label = normalizeTopic(topic);
  const parts = [...new Set(bankWords(q))].sort((a, b) => b.length - a.length);
  function matches(row: { type: string; topic: string; text: string }) {
    if (
      (type && row.type !== type) ||
      (label && normalizeTopic(row.topic) !== label)
    )
      return false;
    if (!parts.length) return true;
    const terms = bankWords(row.topic + " " + row.text);
    return parts.every((part) => terms.some((w) => w.startsWith(part)));
  }
  return { parts, matches };
}
