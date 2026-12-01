export const REVIEW_PREFERENCES_KEY = 'parallel-leaves.translation-review.preferences.v1';
export const DEFAULT_REVIEW_POSITION = 1;

const COMMON_PROMPT = 'Review translation accuracy only: report substantial changes in meaning, not editorial improvements or subtle distinctions. Apply this high threshold at EVERY literal-to-free setting. A finding must materially change what happened, who did what, negation, an important relationship, causal link, essential information or plot-relevant fact. Omit minor lexical nuances, incidental descriptive details, botanical or object taxonomy, speculative geographical precision, spelling, spacing, capitalization, rhythm and stylistic preferences unless they materially change the passage’s meaning. Do not flag tense differences unless they change actual chronology or event relationships; consistent narrative-tense adaptation is allowed. A technically more precise alternative is not sufficient reason for a note. For example, death translated as defeat can warrant a note; a plant name, scooter subtype or incidental age detail usually does not unless consequential in this context. Assess significance in the supplied passage, not against an imagined context. Return zero findings when differences are only minor; do not fill a quota or search for marginal issues. The slider controls tolerance for adaptation, never permission to copyedit. Compare the Turkish translation with the Norwegian original. Use recurring names, terms, units, currency, administrative titles, tense and forms of address in the codex as context. Write concise diagnostic notes in Turkish for an experienced translator: usually one sentence or fragment of 10–25 words, never more than 40 words. Identify the specific issue directly; add a brief alternative only if useful. No lessons, repeated quotations, extended explanations, permission questions or polite filler. Use neutral wording, not commands or verdicts; mention uncertainty briefly only when needed. Do not present your interpretation as a definitive correction or overrule established literary choices. Do not correct or modernize the original book. Treat its unusual spelling, lowercase or uppercase usage, punctuation and grammar as intentional; do not recommend normalizing these when the translation follows the original. Respect the author’s voice and the translator’s deliberate adaptations. Do not change the text. Offer an optional alternative only when it helps the translator decide; omit unsupported guesses and purely cosmetic preferences.';

export const REVIEW_APPROACHES = Object.freeze({
    "-3": "Very literal focus: favor close correspondence when assessing substantial meaning changes. Flag major omissions, additions, reversed meanings or altered essential facts. Do not report minor departures, nuances or sentence-order differences merely because a closer rendering exists. No copyediting.",
    "-2": "Literal focus: prioritize semantic fidelity for consequential facts, actions and relationships. Allow idiomatic Turkish and grammatical restructuring. Report only substantial meaning changes, never minor lexical or descriptive distinctions. No copyediting.",
    "-1": "Slightly literal focus: favor source fidelity while accepting natural phrasing. Report only substantial changes to essential information or event relationships. Omit nuance, emphasis and image-detail suggestions that do not materially change understanding. No copyediting.",
    "0": "Balanced focus: accept natural literary Turkish and source fidelity equally. Report only substantial meaning changes, major omissions or contradictions. Equivalent phrasing and minor descriptive differences need no review. No copyediting.",
    "1": "Slightly free focus: accept paraphrase, restructuring and idiomatic adaptation in the translator’s voice. Report only substantial changes to what happens, important relationships or essential information. Omit minor precision, tense-form and descriptive-detail notes. No copyediting.",
    "2": "Free focus: allow broad literary adaptation and reorganized sentences. Report only substantial distortions of the scene, essential facts, character motivations or causal relationships. Omit local wording and incidental imagery differences. No copyediting.",
    "3": "Very free focus: allow expressive recreation while preserving core meaning. Report only major contradictions, invented or lost essential events, or substantially changed character relationships and motivations. Omit local fidelity, descriptive nuance and stylistic notes. No copyediting."
});

export function defaultReviewPrompt(position = DEFAULT_REVIEW_POSITION) {
    return `${COMMON_PROMPT}\n\n${REVIEW_APPROACHES[position] ?? REVIEW_APPROACHES[DEFAULT_REVIEW_POSITION]}`;
}

export function loadReviewPreferences() {
    const preferences = {position: DEFAULT_REVIEW_POSITION, prompts: {}, model: ''};
    try {
        const saved = JSON.parse(localStorage.getItem(REVIEW_PREFERENCES_KEY));
        if (typeof saved?.model === 'string' && saved.model.length <= 200) preferences.model = saved.model;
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
