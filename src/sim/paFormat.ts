/**
 * Formats condensed MTA station names and PA strings into natural spoken English
 * so Web Speech synthesis reads "34th Street, Herald Square" rather than "34 S T".
 */

export function toOrdinal(n: number): string {
  const abs = Math.abs(Math.trunc(n));
  const mod100 = abs % 100;
  if (mod100 >= 11 && mod100 <= 13) return `${n}th`;
  switch (abs % 10) {
    case 1:
      return `${n}st`;
    case 2:
      return `${n}nd`;
    case 3:
      return `${n}rd`;
    default:
      return `${n}th`;
  }
}

function expandSubwayTerms(input: string): string {
  let s = input
    // Strip parenthetical route/structure tags such as "(Bridge)" or "(Elevated)"
    .replace(/\s*\([^)]*\)/g, '')
    // Pause naturally between compound station halves ("34 St–Herald Sq", "Vernon Blvd-Jackson Av")
    .replace(/\s*[–—-]\s*/g, ', ');

  // Directional prefixes before street numbers ("W 4 St" -> "West 4 St", "E 180 St" -> "East 180 St")
  s = s
    .replace(/\bW\.?\s+(\d+)\b/g, 'West $1')
    .replace(/\bE\.?\s+(\d+)\b/g, 'East $1')
    .replace(/\bN\.?\s+(\d+)\b/g, 'North $1')
    .replace(/\bS\.?\s+(\d+)\b/g, 'South $1');

  // Numbered streets & avenues -> spoken ordinals ("34 St" -> "34th Street", "5 Av" -> "5th Avenue")
  s = s
    .replace(/\b(\d+)\s+St\.?\b/gi, (_, num: string) => `${toOrdinal(Number(num))} Street`)
    .replace(/\b(\d+)\s+Av(?:e)?\.?\b/gi, (_, num: string) => `${toOrdinal(Number(num))} Avenue`);

  // Leading "St" / "St." in saint names ("St. George", "St Lawrence", "St Mary's")
  s = s.replace(
    /\bSt\.?\s+(?=(?:Lawrence|George|Mary|Nicholas|Marks|John)\b)/gi,
    'Saint '
  );

  // Remaining "St" after a name ("Canal St", "Main St", "Grand St", "St Mary's St")
  s = s.replace(/(?<=[A-Za-z']\s)\bSt\.?\b/gi, 'Street');

  // General NYC transit abbreviations
  s = s
    .replace(/\bAv(?:e)?\.?\b/gi, 'Avenue')
    .replace(/\bSq\.?\b/gi, 'Square')
    .replace(/\bWash\.?\b/gi, 'Washington')
    .replace(/\bBlvd\.?\b/gi, 'Boulevard')
    .replace(/\bPl\.?\b/gi, 'Place')
    .replace(/\bHts\.?\b/gi, 'Heights')
    .replace(/\bCtr\.?\b/gi, 'Center')
    .replace(/\bPkwy\.?\b/gi, 'Parkway')
    .replace(/\bRd\.?\b/gi, 'Road')
    .replace(/\bDr\.?\b/gi, 'Drive')
    .replace(/\bJct\.?\b/gi, 'Junction')
    .replace(/\bYds\.?\b/gi, 'Yards')
    .replace(/\bNYU\b/g, 'N Y U');

  return s.replace(/\s*,\s*,+/g, ',').replace(/\s{2,}/g, ' ').trim();
}

export function formatStationNameForSpeech(rawName: string): string {
  return expandSubwayTerms(rawName);
}

export function formatAnnouncementForSpeech(text: string): string {
  // Expand without collapsing deliberate sentence periods
  return expandSubwayTerms(text);
}
