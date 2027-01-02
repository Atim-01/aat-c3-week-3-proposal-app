export type KeyFigure = { value: string; label: string };

const NUMBER = String.raw`\d[\d,]*(?:\.\d+)?`;
const WORDS = String.raw`(?:(?!(?:and|or|by|from|to)\b)[\p{L}][\p{L}'’-]*\s+){1,7}?`;
const BOUND = String.raw`(at least|no less than|no more than|at most|up to)\s+`;
const UNCERTAIN = /\b(?:not|never|cannot|if|unless|could|may|might|example|assum\w+)\b/i;
const numeric = (value: string) => Number(value.replace(/[,%]/g, ""));

function target(bound: string | undefined) {
  if (!bound) return "Target";
  return /least|less/i.test(bound) ? "Minimum target" : "Maximum target";
}

/**
 * Up to three headline figures, read only from approved wording. A figure appears only when the
 * same sentence states what it measures, and as a target only when that sentence calls it one.
 * The approved text itself is always printed in full below the figures.
 */
export function keyFigures(summary: string, timeline: string): KeyFigure[] {
  const figures: KeyFigure[] = [];
  const add = (value: string, label: string) => {
    if (label.length <= 90 && !figures.some((item) => item.value === value)) figures.push({ value, label: label.replace(/\s+/g, " ").trim() });
  };
  const sentences = summary.replace(/\*\*|__/g, "").split(/\n+|(?<=[.!?])\s+(?=\p{Lu})/u).filter((sentence) => !UNCERTAIN.test(sentence));
  // Only the first count is used: later ones usually compare parts and mislead without their sentence.
  for (const sentence of sentences) {
    if (figures.length) break;
    for (const match of [...sentence.matchAll(new RegExp(String.raw`(?<![\d.,])(${NUMBER}) of (${NUMBER} (?!(?:in|on|at|for|from|to|by|with)\b)(?:[\p{L}-]+ ){1,5}?[\p{L}-]+)(?=\s*(?:[(.,;]|and\b|$))`, "gu"))].slice(0, 1)) add(match[1]!, `of ${match[2]}`);
  }
  for (const sentence of sentences.filter((item) => /\b(?:target|goal|aim)s?\b/i.test(item))) {
    for (const match of sentence.matchAll(new RegExp(String.raw`\b(?:raise|increase|improve|lift|grow|reduce|cut|lower|decrease)\s+(${WORDS})from\s+(${NUMBER}%)\s+to\s+(?:${BOUND})?(${NUMBER}%)`, "giu"))) {
      add(match[4]!, `${target(match[3])} for ${match[1]!.trim()}, ${numeric(match[4]!) < numeric(match[2]!) ? "down" : "up"} from ${match[2]}`);
    }
    for (const match of sentence.matchAll(new RegExp(String.raw`\b(raise|increase|improve|reduce|cut|lower|decrease)\s+(${WORDS})by\s+(?:${BOUND})?(${NUMBER}%)`, "giu"))) {
      const change = /^(?:reduce|cut|lower|decrease)$/i.test(match[1]!) ? "reduction" : /^improve$/i.test(match[1]!) ? "improvement" : "increase";
      add(match[4]!, `${target(match[3])} ${change} in ${match[2]!.trim()}`);
    }
    for (const match of sentence.matchAll(new RegExp(String.raw`\b${BOUND}(${NUMBER}%)\s+((?:(?!and\b|or\b)[\p{L}-]+\s*){1,5})(?=[.,;]|and\b|$)`, "giu"))) add(match[2]!, `${target(match[1])} for ${match[3]!.trim()}`);
  }
  const duration = timeline.trim().match(/^project duration:\s*((?:\d+|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve)\s+(?:days?|weeks?|months?))\b(?!\s*(?:to|or|[-–—])\s*\S)/i);
  if (duration) add(duration[1]!, "Project duration");
  return figures.length >= 2 ? figures.slice(0, 3) : [];
}
