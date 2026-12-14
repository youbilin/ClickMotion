/** @typedef {import('./types').EditRecipe} Recipe */
/** @typedef {import('./types').CaptionWordCue} Cue */
/** @typedef {import('./types').CutEntry} Cut */

/** @param {Recipe} recipe @param {Cue[]} cues */
export function applyTranscript(recipe, cues) {
  if (!cues.length) return recipe;
  return { ...recipe, captions: { ...recipe.captions, cues } };
}

/** @param {Recipe} recipe @param {Cut[]} cuts */
export function applyPauses(recipe, cuts) {
  const pauses = cuts.filter(c => c.reason === 'silence');
  const previous = recipe.cuts.filter(c => c.reason === 'silence');
  if (previous.length === pauses.length && pauses.every((c, i) =>
    c.startMs === previous[i].startMs && c.endMs === previous[i].endMs)) return recipe;
  return { ...recipe, cuts: [...recipe.cuts.filter(c => c.reason !== 'silence'), ...pauses] };
}

/** @param {Cut[]} cuts @param {Cue} cue */
export function wordCutState(cuts, cue) {
  const covers = cuts.filter(c => c.startMs <= cue.startMs && c.endMs >= cue.endMs);
  if (covers.some(c => c.reason !== 'transcript' || c.startMs !== cue.startMs || c.endMs !== cue.endMs)) return 'covered';
  return covers.length ? 'cut' : 'active';
}

/** @param {Recipe} recipe @param {Cue} cue */
export function toggleWord(recipe, cue) {
  const state = wordCutState(recipe.cuts, cue);
  if (state === 'covered' || cue.endMs <= cue.startMs) return recipe;
  const { startMs, endMs } = cue;
  const cuts = state === 'cut'
    ? recipe.cuts.filter(c => c.reason !== 'transcript' || c.startMs !== startMs || c.endMs !== endMs)
    : [...recipe.cuts, { id: 'word_' + startMs + '_' + endMs, startMs, endMs, reason: 'transcript' }];
  return { ...recipe, cuts };
}
