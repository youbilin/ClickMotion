---
name: clickvideo-story
description: ClickVideo audience planning and plain-language scripts for real desktop workflows, browser demonstrations, and hybrid real-UI + mechanism explainers.
---

# ClickVideo Story & Plain-Language Script Craft

Good explainer videos do not read bullet lists over static screenshots. Every beat answers one clear viewer question by pairing **real visual evidence** with **visualized cause and effect**.

## 1. Narrative Spine for Web & Tool Explainers

Structure a 45–90 second technical explainer around five focused beats:

1. **Hook / Viewer Pain (`s1`, ~7–10s)**: Open with a relatable everyday failure or friction — never start with a dictionary definition ("X 是什么"). Example: codebase filenames turning into `final_v2_最终版` and conflicting edits across folders.
2. **Real Interface Tour (`s2`, ~10–14s)**: Show the real target website in high resolution (`drawWebStage`). Guide the viewer's eye cleanly across 2–3 key landmarks with camera zoom, spotlights, and plain callout badges.
3. **Under-the-Hood Mechanism (`s3`, ~12–16s)**: Switch to `drawSplitExplain` — keep the **real page evidence on the left** while revealing the **invisible mechanism on the right** (e.g., how a branch forks safely, runs automated checks, and merges back into the main timeline without overwriting others' work).
4. **Automated Workflow in Action (`s4`, ~10–14s)**: Show multi-step execution or real cropped UI stages (`drawWebCardStack` or `drawWebClipFrame`) synchronized with an animated pipeline diagram.
5. **Outcome & Payoff Recap (`s5`, ~8–10s)**: Pull back to the concrete benefits viewers walk away with (traceable history, parallel collaboration, automated quality gates) anchored cleanly to real project data.

## 2. Plain-Language Script Discipline (`checkScript`)

In `audience: 'general-public'` Chinese mode, ClickVideo enforces strict readability and spoken pacing:

1. **Pacing Target (`3.6–4.6` Chinese chars/sec)**:
   - Count non-whitespace, non-punctuation characters (`[\u4e00-\u9fffA-Za-z0-9]`) divided by scene duration in seconds.
   - Too dense (`> 5.0 chars/s`) feels rushed and forces subtitles over 2 lines; too sparse (`< 2.8 chars/s`) leaves awkward dead air.
2. **Zero Unexplained Technical Jargon**:
   - Avoid dropping raw acronyms or specialist terms without everyday translation.
   - Prefer plain Chinese concepts:
     - `PR` / `Pull Request` -> **合并请求**
     - `CI/CD` -> **自动化检查流水线**
     - `Commit` -> **改动快照** / **存档记录**
     - `API` -> **系统接口**
     - `Branch` -> **平行分支**
3. **Cue Synchronization (`[cue:id]`)**:
   - Place `[cue:id]` anchors every **2–4 seconds** (`<= 4s` max gap) so camera zooms, optical beams, and diagram state transitions lock onto spoken phrases after TTS synthesis.
4. **No Fake Precision & Grounded Claims**:
   - Every factual claim (`counts`, stars, features) in `blocks` must trace back to verified `facts` collected in G1/plan, or speak strictly about visible mechanisms without invented benchmarks.

## 3. Spoken Copy Example (4.0 chars/s, General Public)

> `[cue:hook]` 团队写代码最怕文件夹里堆满“最终版”和“再改一版”，一覆盖就找不回原来的版本。
> `[cue:repo]` 这就是 GitHub 的项目主页：上面清晰列着每一次改动记录和完整代码目录。
> `[cue:fork]` 有人要加新功能时，不用直接改动主干，先拉出一条互不干扰的平行分支。
> `[cue:merge]` 写完后提交一次合并请求，大家逐行核对差异，检查通过再安全合回主线。
