---
name: clickvideo-story
description: ClickVideo v6 audience planning and plain-language scripts for real desktop workflows, browser demonstrations and illustrated explanations.
---

# ClickVideo v6 Story & Audience Craft (`Checkpoint 0`)

Match each verb to what the viewer can actually verify. A guide can demonstrate where an option is documented. Claim a successful action only with evidence of its outcome. Check `render_capture_preview` early for subtitle occlusion and missing actions. On an approved storyboard, cite the frame and issue for `rework_production_shot` and check that the revision addresses it.

Read the user's phrasing for exclusions, intent and visible success criteria. In `plan_production`, keep stated constraints in `requirements` and inferred actions in `interpretation.workflow`. Each entry needs an action, a source kind (`desktop`, `continuous` or `browser`) and a distinct visible result. Set `access` to `unknown` when unverified. Resolve `nextQuestion` and preserve the order even when the workflow returns to an earlier app. Use one block per recorded segment and cue the relevant moments. After G3 compare `review_production_shot` frames with the actual words. Cite frame times and revise unsupported claims. Watch `render_rough_cut` for pacing before final delivery.

Use `plan_production` before writing. Keep user statements separate from hypotheses, refine the viewer outcome and resolve access to evidence. Give each mandatory point a G1 fact with `covers`, then reference its ID in the relevant block's `factRefs`. Write a block per intended shot with timed `[cue:id]` markers; verify the final result against real pixels. Check the returned `review.coverage` after G2. A link proves traceability, not truth. The explanation recipes below never mandate an animation in place of real evidence.

## Mandatory Rule: Lock Audience Before Writing One Word of Script
For v6 follow `clickvideo-workflow` first. Preview `plan_story_brief` with `previewOnly: true`. Establish audience, the viewer question, intended outcome and visual sources before writing. For tasks inspect the actual starting state, action and result before narrating. Never invent UI, measurements or a fictional scenario to fill missing requirements. Ask for material or revise scope with the user if a required result cannot be shown. Analogy rules below apply only to explanations.
- **`general-public`** *(default for Vibe 知识大赏 & explainers)*:
  - **High Depth, Low Jargon (硬核深水·生活演法 — NEVER Fairy-Tale Dumbing Down!)**:
    - Plain language does **NOT** mean shallow bedtime stories! Keep the **real, surprising engineering insight, paradoxes, and concrete numbers** (e.g., "面对面坐着 1 米，为什么消息却要绕道 1200 公里？", "180 毫秒 vs 眨眼 300 毫秒", "进地铁隧道掉成 0 格信号后为什么不丢不重？", "把微信划掉杀后台，锁屏怎么还能响？").
    - **Ban Textbook Narration ("读课文")**: NEVER write flat sequential declarative prose ("第一步…第二步…第三步…"). Every scene MUST follow **Question / Stress-Test → Visual Mechanism Demo → Aha! Twist**.
  - **Analogy + Real Mechanism**: Act out every concept through a concrete everyday conflict scenario (cafe Wi-Fi eavesdropper, traffic-light race vs express lane, subway tunnel blackout, swiped-away sleeping app) so the viewer *sees* WHY the mechanism exists.
  - **Zero Naked Acronyms**: Never drop `Protobuf`, `TLS 1.3 AEAD`, `TCP`, `ACK`, `SyncKey`, `APNs`, `RTT`, `B-rep` without first making the concrete physical mechanism crystal clear.
  - **≤ 12 On-Screen Characters per Label**: Keep ZERO explanatory paragraphs on screen! Put data stamps (`180 ms`, `#102 → #105`, `快 4.8×`) and crisp 2–5 word anchors on screen while narration + calm Songti/Kaiti subtitles carry the full story.
- **`tech-curious`**: Show the concrete stress-test demo first, then pair it cleanly with the real technical label (`书签游标 · SyncKey`).
- **`engineer`**: Direct technical precision (code, protocol fields, benchmarks) while still obeying Video ≠ PPT and Anti-Textbook active visual demos.

## Mandatory Retention & Pacing Architecture (0–5s Cold Open + Escalation Ladder)
1. **0–5.5s Explosive Cold-Open Hook (NO Slow Setup!)**:
   - **0.0–0.8s**: Drop an immediate high-contrast numeric/visual shock on frame 1 (e.g. `3万 vs 40万`, `1米 → 2400km`).
   - **0.8–3.2s**: Open narration with the central counter-intuitive paradox — zero throat-clearing!
   - **3.2–5.5s**: Flash-preview 2–3 climax moments coming up + state the viewing promise.
2. **Escalation Re-Hook Ladder (No Flat Parallel Lists)**:
   - Every scene ending MUST escalate the dilemma/stakes to hook the viewer into the next scene (e.g., Trap → Counter-Move → Bigger Trap → Masterstroke!).
3. **Minimal Chapter Progress HUD**:
   - Include a restrained top-right chapter indicator (`02 / 05 · 章节短标`) across main acts so viewers sense crisp forward momentum.
4. **Target Sweet Spot**: Tighten copy to `~90–115s` high-density storytelling (cut filler transitions; every sentence drives a visible state change).

## Qwen-Audio-3.1 Voice Casting & Multi-Character Role-Play
Call `get_user_presets` to inspect `ttsCatalog` before casting voices.
- **Model Default & Compatibility**: Default to **`qwen-audio-3.1-tts-flash`** (full magnetic/child/roleplay/dialect catalog, fast, supports `instruction` + `languageHints` + SSML + native word timestamps). Switch to **`qwen-audio-3.1-tts-plus`** only when explicitly requesting flagship fidelity, and ONLY with its 4 official flagship voices (`xunanchuan_v3.1`, `longanlingxin_v3.1`, `longanhuan_v3.1`, `longanfengyue_v3.1`) or custom plus-cloned voices (mixing flash-only voices on `plus` fails with Bailian error 411).
- **Curated Voice Picks**:
  - **Magnetic Male**: `xunanchuan_v3.1` (default, 许南川 — magnetic sincere storyteller, flash & plus + dialects), `longshu_v3.1` (龙书 — calm magnetic broadcast), `longxiaocheng_v3.1` (龙小诚 — deep magnetic bass), `longtian_v3.1` (龙天 — magnetic rational), `longsanshu_v3.1` (龙三叔 — steady textured audiobook).
  - **Magnetic / Textured Female**: `xuyanchu_v3.1` (许言初 — calm magnetic), `longxiaobai_v3.1` (龙小白 — magnetic textured), `longyue_v3.1` (龙悦 — warm magnetic), `baianran_v3.1` (白安然 — deep breathy cinema narrator), `loongbella_v3.1` (Bella — sharp magnetic bilingual ZH/EN), `longanlingxin_v3.1` (龙安灵心 — gentle, flash & plus).
  - **Child Voices (all 6)**: `longke_v3.1` (懵懂童声), `longjielidou_v3.1` (天真男童), `longniuniu_v3.1` (阳光男童), `longshanshan_v3.1` (戏剧童声), `longling_v3.1` (稚气女童), `longpaopao_v3.1` (飞天泡泡女童).
  - **Role-Play & Character**: `libai_v3.1` (古代诗仙), `longanyuanfei_v3.1` (高傲妃子音), `longhuohuo_v3.1` (顽皮少年), `longlaotie_v3.1` (东北直率), `longanchong_v3.1` (激情带货).
- **Multi-Character Casting**: Define `cast: [{ id, name, voice, model?, rolePreset?, instructions?, languageHints?, speed? }]` in `set_script_blocks` (or `synthesize_voiceover`), then bind each block via `speaker` plus optional line-specific `instructions` / `rolePreset` / `languageHints`. When using `languageHints` (e.g. `["zh-sh"]`, `["zh-yue"]`, `["zh-ne"]`, `["ja"]`), pass ONE code at a time and do NOT repeat the dialect name inside `instructions`.
- **Cinema Subtitles for Dialogue**: Captions retain `speaker` / `speakerName` metadata and stay clean film subtitles by default (`showSpeakerLabel: false`); only enable `set_caption_style({ showSpeakerLabel: true })` when multi-character dialogue needs explicit name prefixes.

## Progressive References
- `references/analogy-cookbook.md` — Concrete everyday physical metaphors for networking, security, AI, databases, and compilers.
- `references/jargon-banlist.md` — Terms forbidden to appear naked in `general-public` mode and their plain-language replacements.
