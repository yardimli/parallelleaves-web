export const REVIEW_PREFERENCES_KEY = 'parallel-leaves.translation-review.preferences.v1';
export const DEFAULT_REVIEW_POSITION = 1;

const COMMON_PROMPT = 'Review the Turkish translation against the Norwegian original for meaningful consistency and spelling concerns. Use recurring names, terms, units, currency, administrative titles, tense and forms of address in the codex as context. Write concise diagnostic notes in Turkish for an experienced translator: usually one sentence or fragment of 10–25 words, never more than 40 words. Identify the specific issue directly; add a brief alternative only if useful. No lessons, repeated quotations, extended explanations, permission questions or polite filler. Use neutral wording, not commands or verdicts; mention uncertainty briefly only when needed. Do not present your interpretation as a definitive correction or overrule established literary choices. Do not correct or modernize the original book. Treat its unusual spelling, lowercase or uppercase usage, punctuation and grammar as intentional; do not recommend normalizing these when the translation follows the original. Respect the author’s voice and the translator’s deliberate adaptations. Do not change the text. Offer an optional alternative only when it helps the translator decide; omit unsupported guesses and purely cosmetic preferences.';

export const REVIEW_APPROACHES = Object.freeze({
    '-3': 'Very literal focus: closely compare concrete meanings, agents, negation, quantities, direction, imagery, repetitions and the order of information. Give special attention to omissions, additions and shifts away from the source, even when the Turkish reads fluently. Where the distinction matters, suggest a closer rendering that remains grammatical Turkish. Do not demand word-for-word calques or copy Norwegian syntax mechanically; identify meaningful departures briefly, without treating them as automatic errors.',
    '-2': 'Literal focus: favor close semantic and image-level correspondence. Look for changes to details, emphasis, recurring wording and narrative progression. Accept Turkish grammar, idioms and necessary restructuring, but suggest reconsidering paraphrases that obscure a meaningful source distinction. Treat each alternative as an option rather than a rule.',
    '-1': 'Slightly literal focus: prioritize fidelity to meaning and distinctive details while allowing natural Turkish phrasing. Suggest closer wording when a paraphrase noticeably weakens an image, changes emphasis or loses a useful nuance. Do not flag harmless changes in word order, sentence length or idiomatic expression.',
    '0': 'Balanced focus: weigh semantic fidelity and natural literary Turkish equally. Accept restructuring and idiomatic equivalents when they preserve meaning, tone, imagery and narrative effect. Raise a concern only when there is a concrete loss, addition, inconsistency or change of effect; do not prefer literal wording or freer phrasing merely for its own sake.',
    '1': 'Slightly free focus: lean toward fluent, idiomatic literary Turkish and the translator’s established voice. Allow paraphrase, sentence restructuring, changes in word order and nonliteral idiomatic equivalents when they preserve the passage’s meaning and effect. Do not suggest moving closer to the original solely because the wording differs. Focus suggestions on meaningful changes to facts, relationships, significant imagery, voice or internal consistency, and on clear Turkish spelling concerns.',
    '2': 'Free focus: give substantial room to literary adaptation, rhythm, idiomatic substitution and reorganized sentences. Judge whether the Turkish conveys the scene, emotional force, characterization and narrative function rather than matching individual words. Suggest review when an adaptation changes an important fact, motivation, relationship or central image, loses a significant effect, or conflicts with established choices. Avoid minor lexical-fidelity notes.',
    '3': 'Very free focus: use the broadest latitude for expressive literary recreation while preserving the work’s core meaning. Accept substantial rephrasing, rhythm changes, sentence splitting or merging, and equivalent imagery when the narrative purpose and authorial effect survive. Limit suggestions to consequential contradictions, lost essential content, unsupported events or character motives, major shifts of voice, recurring-term inconsistencies and clear Turkish spelling problems. Freedom is not permission to invent plot or erase essential meaning; do not propose literalization as a goal.'
});

export function defaultReviewPrompt(position = DEFAULT_REVIEW_POSITION) {
    return `${COMMON_PROMPT}\n\n${REVIEW_APPROACHES[position] ?? REVIEW_APPROACHES[DEFAULT_REVIEW_POSITION]}`;
}

export function loadReviewPreferences() {
    const preferences = {position: DEFAULT_REVIEW_POSITION, prompts: {}};
    try {
        const saved = JSON.parse(localStorage.getItem(REVIEW_PREFERENCES_KEY));
        if (Number.isInteger(saved?.position) && saved.position >= -3 && saved.position <= 3) preferences.position = saved.position;
        for (const position of Object.keys(REVIEW_APPROACHES)) {
            if (typeof saved?.prompts?.[position] === 'string' && saved.prompts[position].length <= 20000) preferences.prompts[position] = saved.prompts[position];
        }
    } catch { /* A blocked or corrupt localStorage must not prevent review. */ }
    return preferences;
}

export function saveReviewPreferences(preferences) {
    try { localStorage.setItem(REVIEW_PREFERENCES_KEY, JSON.stringify(preferences)); }
    catch { /* Continue with the current dialog settings when storage is unavailable. */ }
}

export function reviewPrompt(preferences) {
    return preferences.prompts[preferences.position] ?? defaultReviewPrompt(preferences.position);
}
