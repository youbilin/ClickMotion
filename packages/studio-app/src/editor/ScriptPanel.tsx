import { useEffect, useRef, useState } from 'react';
import { api } from '../api';
import { studio, useStore, useTransport } from '../state';
import { editorTimeline, formatTime, isRangeCut, sceneLabel, outputTimeForSource, sourceTimeForOutput } from '../core';
import { editVisualTrack } from '../../../core/editor-operations.js';
import { Icon } from '../components/Icon';
import { SceneEditor } from './SceneEditor';
import type { ScriptAuditReport, VisualScene, VisualSkill } from '../types';

const ROLES = ['hook', 'pain', 'tour', 'mechanism', 'contrast', 'turn', 'action', 'callback', 'outro', 'bridge'];

function ScriptRow({ scene, index, duration }: { scene: VisualScene; index: number; duration: number }) {
  const project = useStore((state) => state.project)!, selected = useStore((state) => state.selection?.id === scene.id), block = project.script.blocks.find((block) => block.sceneId === scene.id);
  const [text, setText] = useState(block?.text || ''), audio = useRef<HTMLAudioElement | null>(null), audioUrl = useRef('');
  const [role, setRole] = useState(block?.role || '');
  const [question, setQuestion] = useState(block?.question || '');
  const [visualAnchor, setVisualAnchor] = useState(block?.visualAnchor || '');
  const [breathAfterMs, setBreathAfterMs] = useState(block?.breathAfterMs || 0);

  useEffect(() => {
    setText(block?.text || '');
    setRole(block?.role || '');
    setQuestion(block?.question || '');
    setVisualAnchor(block?.visualAnchor || '');
    setBreathAfterMs(block?.breathAfterMs || 0);
  }, [block?.text, block?.role, block?.question, block?.visualAnchor, block?.breathAfterMs]);

  useEffect(() => () => { audio.current?.pause(); if (audioUrl.current) URL.revokeObjectURL(audioUrl.current); }, []);

  const save = (patch: Record<string, any> = {}) => {
    const payload = {
      ...block,
      id: block?.id || `blk_${scene.id}`,
      sceneId: scene.id,
      text,
      role: (patch.role ?? role) || undefined,
      question: (patch.question ?? question) || undefined,
      visualAnchor: (patch.visualAnchor ?? visualAnchor) || undefined,
      breathAfterMs: Number(patch.breathAfterMs ?? breathAfterMs) || undefined,
      ...patch,
    };
    studio.action('set_script_blocks', { merge: true, blocks: [payload] });
  };

  const preview = async () => { const voice = project.tracks.audio.voiceovers.find((voice) => voice.id === block?.voiceoverId); if (!voice) return; audio.current?.pause(); if (audioUrl.current) URL.revokeObjectURL(audioUrl.current); audioUrl.current = URL.createObjectURL(await api.blob(api.assetPath(project.projectId, voice.src))); audio.current = new Audio(audioUrl.current); audio.current.play().catch(studio.error); };

  return <div className={`script-row${selected ? ' selected' : ''}`}>
    <button className="script-row-heading" onClick={() => { studio.set({ selection: { track: 'visual', id: scene.id } }); const timeline = editorTimeline(project); const timing = timeline.scenes.find((item: any) => item.id === scene.id); studio.seek(outputTimeForSource(timing.startMs, timeline.cuts)); }}>
      <span className={`scene-number ${scene.type}`}>{index + 1}</span>
      <strong>{sceneLabel(scene)}</strong>
      {block?.role ? <span className="v12-pill">{block.role}</span> : null}
      <small>{(duration / 1000).toFixed(1)}s</small>
    </button>
    <textarea aria-label={`场景${index + 1}解说词`} value={text} placeholder="写下这一镜的解说词…" rows={3} onChange={(event) => setText(event.target.value)} onBlur={() => { if (text !== (block?.text || '')) save({ text }); }}/>
    <details className="script-v12-meta">
      <summary>V12 叙事锚点{visualAnchor ? ` · ${visualAnchor}` : ''}</summary>
      <div className="script-v12-grid">
        <select aria-label="叙事角色" value={role} onChange={(e) => { setRole(e.target.value); save({ role: e.target.value || undefined }); }}>
          <option value="">角色 (role)</option>
          {ROLES.map((r) => <option key={r} value={r}>{r}</option>)}
        </select>
        <input type="number" min={0} max={4000} step={50} placeholder="气口停顿 ms" value={breathAfterMs || ''} onChange={(e) => setBreathAfterMs(Number(e.target.value))} onBlur={() => save({ breathAfterMs: Number(breathAfterMs) || undefined })}/>
      </div>
      <input style={{ marginTop: 5 }} placeholder="本镜回答的观众问题 (question)" value={question} onChange={(e) => setQuestion(e.target.value)} onBlur={() => save({ question: question.trim() || undefined })}/>
      <input style={{ marginTop: 5 }} placeholder="画面视觉锚点 (visualAnchor)" value={visualAnchor} onChange={(e) => setVisualAnchor(e.target.value)} onBlur={() => save({ visualAnchor: visualAnchor.trim() || undefined })}/>
    </details>
    <div className="script-row-actions">
      <button onClick={() => preview().catch(studio.error)} disabled={!block?.voiceoverId}><Icon name="play" size={12}/>试听</button>
      <button disabled={!text.trim()} onClick={() => { save({ text }); studio.job('tts', { blockIds: [block?.id || `blk_${scene.id}`] }).catch(studio.error); }}><Icon name="refresh" size={12}/>重配这一句</button>
      {block?.voiceoverId ? <span className="script-ready">已配音</span> : null}
    </div>
  </div>;
}

export function ScriptPanel() {
  const project = useStore((state) => state.project)!, tab = useStore((state) => state.tab), skills = useStore((state) => state.skills), bgmTracks = useStore((state) => state.bgmTracks);
  const selection = useStore((state) => state.selection);
  const { timeMs } = useTransport();
  const [editing, setEditing] = useState<{ skill?: VisualSkill; index?: number } | null>(null), file = useRef<HTMLInputElement>(null), [kind, setKind] = useState('voice');
  const [skillFilter, setSkillFilter] = useState<'all' | 'builtin' | 'user'>('all');
  const [bgmPlayingId, setBgmPlayingId] = useState<string | null>(null);
  const [transcriptMode, setTranscriptMode] = useState(false);
  const [auditResult, setAuditResult] = useState<ScriptAuditReport | null>(null);
  const [newNoteText, setNewNoteText] = useState('');
  const bgmAudio = useRef<HTMLAudioElement | null>(null), bgmAudioUrl = useRef('');
  const timeline = editorTimeline(project);
  const timelineCuts: { startMs: number; endMs: number; reason?: string }[] = project.director?.timelineCuts || [];
  const reviewNotes = project.reviewNotes || [];
  const openNoteCount = reviewNotes.filter((n) => n.status !== 'resolved').length;

  useEffect(() => () => { bgmAudio.current?.pause(); if (bgmAudioUrl.current) URL.revokeObjectURL(bgmAudioUrl.current); }, []);
  useEffect(() => { const add = (event: Event) => { const detail = (event as CustomEvent).detail; setEditing({ skill: skills.find((skill) => skill.id === detail.skillId), index: detail.index }); }; window.addEventListener('clickvideo:add-skill', add); return () => window.removeEventListener('clickvideo:add-skill', add); }, [skills]);
  const visibleSkills = skills.filter((skill) => skillFilter === 'all' || (skill.source || 'builtin') === skillFilter);

  const previewBgm = async (trackId: string) => {
    if (bgmPlayingId === trackId) { bgmAudio.current?.pause(); setBgmPlayingId(null); return; }
    bgmAudio.current?.pause();
    if (bgmAudioUrl.current) URL.revokeObjectURL(bgmAudioUrl.current);
    bgmAudioUrl.current = URL.createObjectURL(await api.blob(api.bgmAudioPath(trackId)));
    bgmAudio.current = new Audio(bgmAudioUrl.current);
    bgmAudio.current.onended = () => setBgmPlayingId(null);
    await bgmAudio.current.play();
    setBgmPlayingId(trackId);
  };
  const importBgmLibrary = async (value?: File) => {
    if (!value) return;
    const { tracks } = await api.importBgmToLibrary(value);
    studio.set({ bgmTracks: tracks, notice: `已导入「${value.name}」到本地 BGM 库` });
  };
  const importMedia = async (value?: File) => { if (!value) return; const result = await api.importFile(project.projectId, value, kind), id = `${kind}_${crypto.randomUUID().replaceAll('-', '')}`;
    await studio.edit((current) => {
      const startMs = Math.max(0, sourceTimeForOutput(studio.transport.timeMs, timeline.cuts) - (project.director?.intro?.enabled ? project.director.intro.durationMs : 0));
      if (kind === 'voice') current.tracks.audio.voiceovers.push({ id, src: result.src, startMs, durationMs: result.durationMs, origin: 'recorded', volume: 1 });
      if (kind === 'bgm') current.tracks.audio.bgm.push({ id, src: result.src, startMs: 0, durationMs: result.durationMs, loop: true, baseVolume: .2, duckingDb: -14 });
      if (kind === 'camera') current.tracks.webcam.push({ id, src: result.src, startMs, endMs: startMs + result.durationMs, durationMs: result.durationMs, mask: 'circle', layout: { defaultCorner: 'bottom-right', autoDodgeTarget: true, sizeFraction: .22 } });
      if (kind === 'clip') return editVisualTrack(current as any, (scenes: any[]) => scenes.push({ id, type: 'video-clip', src: result.src, durationMs: result.durationMs })) as any; return current;
    }); studio.set({ notice: '素材已加入时间轴' });
  };

  const runScriptAudit = async () => {
    await studio.action('audit_script', {});
    const rep = await api.scriptAudit(project.projectId);
    setAuditResult(rep);
  };

  const copyReviewPrompt = async () => {
    const res = await api.reviewPrompt(project.projectId);
    await navigator.clipboard.writeText(res.prompt);
    studio.set({ notice: `已复制 ${res.openCount} 条待改批注派单指令` });
  };

  const copyProjectSnapshot = async () => {
    const res = await api.snapshot(project.projectId);
    await navigator.clipboard.writeText(res.markdown);
    studio.set({ notice: '已复制精简项目快照 (Markdown)' });
  };

  const submitQuickNote = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!newNoteText.trim()) return;
    const sourceMs = sourceTimeForOutput(timeMs, timeline.cuts);
    const activeScene = timeline.scenes.find((s: any) => sourceMs >= s.startMs && sourceMs < s.endMs);
    const sceneId = selection?.track === 'visual' ? selection.id : (activeScene?.id || project.tracks.visual[0]?.id || null);
    await studio.action('add_review_note', { sceneId, timeMs: Math.round(timeMs), text: newNoteText.trim() });
    setNewNoteText('');
  };

  return <aside className="script-panel">
    <div className="panel-tabs" role="tablist" aria-label="内容面板">
      {[
        { id: 'script', label: '脚本' },
        { id: 'scenes', label: '场景' },
        { id: 'media', label: '素材' },
        { id: 'review', label: openNoteCount ? `批注(${openNoteCount})` : '批注' },
      ].map((item) => (
        <button key={item.id} role="tab" aria-selected={tab === item.id} className={tab === item.id ? 'active' : ''} onClick={() => studio.set({ tab: item.id as any })}>{item.label}</button>
      ))}
    </div>
    <div className="panel-scroll">
      {tab === 'script' ? <>
        <div className="panel-intro">
          <strong>每一镜，讲一句</strong>
          <p>支持 **强调词** 高亮、V12 反漂移体检与点字删剪。</p>
          <div className="parallel-actions" style={{ marginTop: 8 }}>
            <button type="button" className="secondary" onClick={() => runScriptAudit().catch(studio.error)}>反漂移体检</button>
            <button type="button" className={transcriptMode ? 'primary' : 'secondary'} onClick={() => setTranscriptMode((v) => !v)}>{transcriptMode ? '返回脚本框' : '文字删剪'}</button>
          </div>
        </div>
        {auditResult ? <div className={`audit-card ${auditResult.ok ? 'ok' : 'fail'}`}>
          <div className="audit-card-head">
            <strong>{auditResult.ok ? '脚本防漂移通过' : `发现 ${auditResult.errors.length} 个阻断项`}</strong>
            <button type="button" className="text-button" onClick={() => setAuditResult(null)}>收起</button>
          </div>
          {auditResult.errors.map((e, i) => <p key={`e${i}`} className="error-text">• {e}</p>)}
          {auditResult.warnings.slice(0, 4).map((w, i) => <p key={`w${i}`} className="muted">⚠ {w}</p>)}
        </div> : null}
        {transcriptMode ? <div className="transcript-cut-panel">
          <div className="region-row">
            <span>共 {timelineCuts.length} 段删剪</span>
            {timelineCuts.length ? <button type="button" className="text-button" onClick={() => studio.action('clear_transcript_cuts', { onlyTranscript: true })}>恢复全部删剪</button> : null}
          </div>
          {project.tracks.captions.length ? project.tracks.captions.map((cue) => (
            <div key={cue.id} className="transcript-cue-group">
              <small>{formatTime(cue.startMs, true)}</small>
              <div className="transcript-words">
                {(cue.words?.length ? cue.words : [{ word: cue.text, startMs: cue.startMs, endMs: cue.endMs }]).map((w, i) => {
                  const cut = isRangeCut(timelineCuts, w.startMs, w.endMs);
                  return (
                    <button
                      key={`${cue.id}-${i}`}
                      type="button"
                      className={`word-pill${cut ? ' cut' : ''}`}
                      title={`${Math.round(w.startMs)}–${Math.round(w.endMs)}ms · 点击${cut ? '恢复' : '剪掉'}`}
                      onClick={() => studio.action('toggle_transcript_cut', { startMs: w.startMs, endMs: w.endMs, reason: 'transcript' })}
                    >{w.word}</button>
                  );
                })}
              </div>
            </div>
          )) : <div className="panel-empty">暂无词级字幕，先生成配音或识别字幕后再按字删剪。</div>}
        </div> : <>
          {project.tracks.visual.map((scene, index) => { const timing = timeline.scenes.find((item: any) => item.id === scene.id); return <ScriptRow key={scene.id} scene={scene} index={index} duration={timing.durationMs + timing.holdMs}/>; })}
          {!project.tracks.visual.length ? <div className="panel-empty">先添加一个视觉场景，再为它写解说。</div> : null}
        </>}
      </> : null}
      {tab === 'scenes' ? <><div className="panel-intro"><strong>Visual Skills ({visibleSkills.length})</strong><p>拖到主轨，或点击添加。本地目录 ~/.clickvideo/skills/ 热发现。</p></div><div className="parallel-actions" role="group" aria-label="场景来源筛选">{([{ id: 'all', label: '全部' }, { id: 'builtin', label: '内置' }, { id: 'user', label: '本地扩展' }] as const).map((f) => <button key={f.id} className={skillFilter === f.id ? 'primary' : 'secondary'} onClick={() => setSkillFilter(f.id)}>{f.label}</button>)}</div><div className="scene-library">{visibleSkills.map((skill) => <button draggable key={skill.id} className="scene-library-card" onDragStart={(event) => event.dataTransfer.setData('application/clickvideo-skill', skill.id)} onClick={() => setEditing({ skill })}><div className={`skill-thumb ${skill.id}`}><Icon name={skill.id.includes('code') || skill.id.includes('terminal') ? 'code' : skill.id.includes('metric') ? 'zoom' : 'film'} size={25}/><span>{skill.name}</span></div><div><strong>{skill.name}{skill.source === 'user' ? ' · 扩展' : ''}</strong><small>{skill.description}</small></div><Icon name="plus" size={14}/></button>)}</div><button className="secondary full" onClick={() => setEditing({})}><Icon name="code" size={16}/>自定义场景</button></> : null}
      {tab === 'media' ? <><div className="panel-intro"><strong>独立素材轨</strong><p>录音、摄像头与画面可分别调整。</p></div>{[{ id: 'voice', label: '导入真人录音', icon: 'mic', detail: 'WAV / MP3 / M4A' }, { id: 'bgm', label: '添加背景音乐', icon: 'volume', detail: '自动闪避人声' }, { id: 'camera', label: '导入出镜视频', icon: 'camera', detail: 'WebM / MP4' }, { id: 'clip', label: '导入录像片段', icon: 'film', detail: '连续画面加入主轨' }].map((item) => <button className="media-import" key={item.id} onClick={() => { setKind(item.id); if (file.current) { file.current.accept = item.id === 'camera' || item.id === 'clip' ? 'video/mp4,video/webm' : 'audio/*'; file.current.click(); } }}><Icon name={item.icon}/><span><strong>{item.label}</strong><small>{item.detail}</small></span><Icon name="plus" size={14}/></button>)}
        <div className="panel-intro" onDragOver={(e) => e.preventDefault()} onDrop={(e) => { e.preventDefault(); const dropped = e.dataTransfer.files?.[0]; if (dropped) importBgmLibrary(dropped).catch(studio.error); }}><strong>本地音乐 BGM 库 ({bgmTracks.length})</strong><p>内置免版权 + ~/.clickvideo/bgm/，可拖入 MP3/WAV 导入。</p></div>
        <div className="scene-library">{bgmTracks.map((track) => <div key={track.id} className="scene-library-card"><div><strong>{track.name}</strong><small>{track.source === 'builtin' ? '内置' : '本地'} · {Math.round(track.durationMs / 1000)}s{track.bpm ? ` · ${track.bpm} BPM` : ''}</small></div><div className="parallel-actions"><button className="secondary" onClick={() => previewBgm(track.id).catch(studio.error)}>{bgmPlayingId === track.id ? '停止' : '试听'}</button><button className="primary" onClick={() => studio.action('set_bgm_and_sfx', { bgmTrackId: track.id }).catch(studio.error)}>使用</button></div></div>)}</div></> : null}
      {tab === 'review' ? <>
        <div className="panel-intro">
          <strong>人机协同批注 ({openNoteCount} 待处理)</strong>
          <p>可在预览画面开启「批注模式」框选位置，或在此记录修改需求后一键派单给 Agent。</p>
        </div>
        <form onSubmit={submitQuickNote} style={{ marginBottom: 12 }}>
          <textarea rows={2} value={newNoteText} placeholder={`在 ${formatTime(timeMs, true)} 记录一条修改意见…`} onChange={(e) => setNewNoteText(e.target.value)}/>
          <button type="submit" className="secondary full" style={{ marginTop: 6 }} disabled={!newNoteText.trim()}>添加当前时间点批注</button>
        </form>
        {reviewNotes.length ? [...reviewNotes].sort((a, b) => (a.status === b.status ? a.timeMs - b.timeMs : a.status === 'open' ? -1 : 1)).map((note) => (
          <div key={note.id} className={`review-note-card${note.status === 'resolved' ? ' resolved' : ''}`}>
            <div className="review-note-head">
              <button type="button" className="text-button" onClick={() => studio.seek(note.timeMs)}>{formatTime(note.timeMs, true)}{note.sceneId ? ` · ${note.sceneId}` : ''}</button>
              {note.rect ? <span className="v12-pill">框选</span> : null}
            </div>
            <p>{note.text}</p>
            <div className="script-row-actions">
              <button type="button" onClick={() => studio.action('resolve_review_note', { noteId: note.id, resolved: note.status !== 'resolved' })}>
                <Icon name="check" size={12}/>{note.status === 'resolved' ? '重新打开' : '标记已解决'}
              </button>
              <button type="button" className="danger-text" style={{ padding: 4 }} onClick={() => studio.action('delete_review_note', { noteId: note.id })}>
                <Icon name="trash" size={12}/>删除
              </button>
            </div>
          </div>
        )) : <div className="panel-empty">还没有批注。打开预览右上角「批注模式」可直接在画面上框选提问。</div>}
      </> : null}
    </div>
    {tab === 'script' ? <div className="panel-footer"><button className="primary full" disabled={!project.tracks.visual.length} onClick={() => studio.job('tts').catch(studio.error)}><Icon name="mic" size={16}/>生成全片配音</button><button className="text-button" onClick={() => studio.set({ view: 'dubbing' })}>进入真人配音棚</button>{window.__TAURI__ ? <button className="text-button" onClick={() => window.__TAURI__!.core.invoke('desktop_teleprompter_show', { projectId: project.projectId }).catch(studio.error)}>打开隐身提词器</button> : null}</div> : null}
    {tab === 'review' ? <div className="panel-footer">
      <button type="button" className="primary full" onClick={() => copyReviewPrompt().catch(studio.error)}><Icon name="copy" size={15}/>复制 Agent 派单指令</button>
      <button type="button" className="text-button" onClick={() => copyProjectSnapshot().catch(studio.error)}>复制项目精简快照</button>
    </div> : null}
    <input type="file" ref={file} hidden accept={kind === 'camera' || kind === 'clip' ? 'video/mp4,video/webm' : 'audio/*'} onChange={(event) => { importMedia(event.target.files?.[0]).catch(studio.error); event.target.value = ''; }}/>{editing ? <SceneEditor {...editing} onClose={() => setEditing(null)}/> : null}
  </aside>;
}
