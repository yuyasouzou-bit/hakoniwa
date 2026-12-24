/** 6色 × 濃さ5段階。上（薄い）から下（濃い）の順。 */
export const PALETTE: { name: string; shades: string[] }[] = [
  { name: "白", shades: ["#FFFFFF", "#D4D4D4", "#9A9A9A", "#555555", "#1A1A1A"] },
  { name: "赤", shades: ["#F9C9C9", "#F08A8A", "#DE3B3B", "#B02222", "#7A1212"] },
  { name: "青", shades: ["#C9DDFB", "#86B2F2", "#2F73DA", "#1F52A8", "#123471"] },
  { name: "黄", shades: ["#FFF3B8", "#FFE26A", "#F5C400", "#B98F00", "#7A5D00"] },
  { name: "緑", shades: ["#CBEBCF", "#86CF90", "#2F9E44", "#21752F", "#124A1C"] },
  { name: "オレンジ", shades: ["#FFDDBD", "#FFB573", "#F2801D", "#B95A0C", "#7D3B05"] },
];

export const BLACK = "#1A1A1A";

export function colorLabel(hex: string): string {
  for (const col of PALETTE) {
    const i = col.shades.findIndex((s) => s.toLowerCase() === hex.toLowerCase());
    if (i >= 0) return `${col.name} ${i + 1}`;
  }
  return hex;
}
