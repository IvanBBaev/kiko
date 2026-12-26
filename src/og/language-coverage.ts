/** Scripts in the vendored font subset (see UNICODES in scripts/build-og-font.mjs). */
const COVERED_SCRIPTS = new Set(['Latn', 'Grek', 'Cyrl']);

/**
 * Languages written in Latin script whose everyday letters live in the Latin
 * Extended Additional block (U+1E00-1EFF), which the subset leaves out.
 */
const UNCOVERED_LATIN = new Set(['vi', 'yo', 'ig']);

/**
 * Why OG cards may not render correctly in `language`, or null when they will.
 * `name` is the env knob to mention in the message.
 */
export function ogLanguageWarning(name: string, language: string): string | null {
  let locale: Intl.Locale | null = null;
  try {
    locale = new Intl.Locale(language).maximize();
  } catch {
    // Not a language tag at all (e.g. "Brazilian Portuguese") — reported below.
  }

  // A word such as "English" parses as a tag but resolves to no script.
  if (!locale?.script) {
    return (
      `${name}="${language}" is not a known language code (use e.g. "en" or "bg") — the RSS <language> tag will ` +
      'be wrong and Open Graph font coverage cannot be checked'
    );
  }
  if (!COVERED_SCRIPTS.has(locale.script) || UNCOVERED_LATIN.has(locale.language)) {
    return (
      `${name}="${language}" needs letters missing from the Open Graph card font — card titles will show missing ` +
      'glyphs. Widen UNICODES in scripts/build-og-font.mjs and run npm run og:font (posts are not affected)'
    );
  }
  return null;
}

/** Warnings for the configured channel languages, one per distinct language. */
export function ogLanguageWarnings(languages: { site: string; linkedin: string }): string[] {
  const warnings = [ogLanguageWarning('SITE_LANGUAGE', languages.site)];
  if (languages.linkedin.toLowerCase() !== languages.site.toLowerCase()) {
    warnings.push(ogLanguageWarning('LINKEDIN_LANGUAGE', languages.linkedin));
  }
  return warnings.filter((w) => w !== null);
}
