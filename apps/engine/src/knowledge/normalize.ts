/** Unify alef/yeh/teh-marbuta variants and strip tatweel + diacritics, so FTS and queries match. */
export const normalizeArabic = (text: string): string =>
  text
    .replace(/[أإآ]/g, "ا") // أ إ آ → ا
    .replace(/ة/g, "ه") // ة → ه
    .replace(/ى/g, "ي") // ى → ي
    .replace(/[ـً-ْ]/g, ""); // tatweel, tanween..sukun
