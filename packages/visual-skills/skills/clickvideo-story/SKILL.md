---
name: clickvideo-story
description: ClickVideo v1.0.0 (V12) story architecture & anti-drift script craft — thesis/takeaway anchors, block roles & visual anchors, dynamic jargon governance, dial-aware pacing, opening cliche bans, Edit-by-Transcript reversible cuts, and one-take voice split-take workflow.
---

# ClickVideo Story & Anti-Drift Script Craft (V12 / `v1.0.0`)

Good videos never drift into dictionary lectures or AI filler over disconnected slides. Every beat answers one specific viewer question by binding **spoken thought** directly to **visible causal change**.

## 1. Anti-Drift Brief & Block Contract (`auditScriptGovernance`)

Anchor every project at `plan` with explicit non-drift guardrails:
- **`brief.thesis`**: One sharp claim the entire film proves.
- **`brief.endingTakeaway`**: The single operational rule or insight viewers leave with.
- **`brief.coreMetaphor`**: Physical analogy grounding abstract mechanics (e.g. "Passport vs Residence Permit").
- **`brief.outOfScope[]`**: Adjacent tangents explicitly forbidden from entering the script.
- **`brief.spokenTerms[]` / `brief.mustInclude[]` / `brief.mustAvoid[]`**: Enforced directly against the **spoken narration** (with `mustAvoid` + `outOfScope` banned from appearing anywhere in spoken blocks).

Every entry in `script.blocks` carries structural metadata reviewed automatically into `production/script-review.md`:
- `role`: `'hook' | 'pain' | 'tour' | 'mechanism' | 'contrast' | 'turn' | 'action' | 'callback' | 'outro' | 'bridge'`
- `question`: Viewer question this beat resolves (also powers `chapters.txt` in `publish_pack`)
- `visualAnchor`: Exact object/state visible on screen while these words play
- `breathAfterMs`: Intentional silence window after this beat (exempted from motion-freeze penalties so big turns land)
- `designedHolds`: `[{ startMs, endMs, reason }]` intentional reading or contemplation pauses ("fast actions, slow meanings")

## 2. Spoken Copy Discipline (Audited Automatically by `checkScript`)

1. **Banned Opening Clichés & AI Slop**: Never open with empty greetings or textbook prompts ("大家好欢迎收看", "什么是 X", "在数字化时代", "让我们一起来"). Start immediately with concrete tension, contradiction, or visible failure.
2. **Short Spoken Clauses (`<= 22` CJK chars)**: Keep sentences breathe-ready and easy to subtitle in 1–2 crisp lines. Avoid multi-clause run-on sentences.
3. **Zero Unexplained Acronyms (Dynamic Jargon Scan)**: Every technical acronym (`ASN`, `PR`, `API`, `CIDR`, `BGP`) either gets replaced by everyday wording or is immediately paired on first spoken mention with plain explanation (`自治系统编号`) + mapped in `brief.analogyMap`.
4. **Dial-Aware Pacing & Text Policy**:
   - Standard `clock: 'voice'` (`general-public`): target **3.6–4.6 Chinese chars/sec** with `[cue:id]` tags every **<= 4s**.
   - `clock: 'reads'` or `textPolicy: 'none'` (visual/silent essays): spoken pace relaxes cleanly to **[1.2, 4.6] chars/s** so visual pacing breathes without forcing rushed chatter.
   - Run `production_plan({ projectPath, auditScript: true })` (or `clickvideo script-audit`, or Studio **ScriptPanel -> 反漂移体检**) after drafting to verify 0 errors and inspect warnings in `production/script-review.md`.

## 3. Five-Beat Spine, One-Take Voice & Edit-by-Transcript

1. **Hook / Pain (`role: 'hook' | 'pain'`)**: Visible consequence first — zero throat clearing.
2. **Real Evidence (`role: 'tour'`)**: High-DPI DOM or real data view anchored to clear landmarks.
3. **Mechanism (`role: 'mechanism'`)**: Reveal why the symptom happens using spatial cause-and-effect paired cleanly with real evidence.
4. **Turn / Contrast (`role: 'contrast' | 'turn'`)**: Highlight the rule flip or failure vs working path, followed by `breathAfterMs` (~500ms) before payoff.
5. **Callback / Takeaway (`role: 'callback' | 'outro'`)**: Echo the opening visual/metaphor with `brief.endingTakeaway` + real source citation.

- **One-Take Human Recording (`split_take`)**: When a human speaker reads the whole script in one continuous audio file and restarts flubbed lines mid-take, call `voice_produce({ projectPath, action: 'split_take', audioPath, transcriptWords })` (or Studio Dubbing **智能拆条 (保留最后一遍)**) — ClickVideo finds the **last clean take** for every block, slices per-block WAVs, rebuilds word cues + captions, and realigns the timeline automatically.
- **Edit-by-Transcript Reversible Cuts (`transcriptCuts`)**: Click word pills in Studio **ScriptPanel -> Edit by Transcript** (or call `project_configure({ projectPath, transcriptCuts: { mode: 'toggle', startMs, endMs } })`). `toggleTimeCut` updates non-destructive source-time cuts in `director.timelineCuts` so picture, captions, cues, and PCM audio stay sample-accurate and 100% undoable.

## Progressive References
- `references/analogy-cookbook.md`
- `references/jargon-banlist.md`
