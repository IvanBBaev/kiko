export function truncateCodePoints(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text;
  let count = 0;
  let end = 0;
  for (const ch of text) {
    if (count === maxChars) return text.slice(0, end);
    end += ch.length;
    count++;
  }
  return text;
}
