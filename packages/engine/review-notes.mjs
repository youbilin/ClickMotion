import { createProject, normalizeReviewNote, normalizeReviewNotes } from '../core/model.js';
import { redactMetadata } from '../core/privacy-metadata.js';
import { readProject, writeProject } from './workspace.mjs';

export function listReviewNotes(projectPath, { status = 'all' } = {}) {
  const { project } = readProject(projectPath);
  const notes = normalizeReviewNotes(project.reviewNotes || []);
  const filtered = status === 'open'
    ? notes.filter((n) => n.status !== 'resolved')
    : status === 'resolved'
      ? notes.filter((n) => n.status === 'resolved')
      : notes;
  return {
    projectId: project.projectId,
    revision: project.revision,
    notes: filtered,
    openCount: notes.filter((n) => n.status !== 'resolved').length,
    totalCount: notes.length,
  };
}

export function addReviewNote(projectPath, noteInput = {}, options = {}) {
  const { project, projectDir } = readProject(projectPath);
  if (options.expectedRevision !== undefined && options.expectedRevision !== project.revision) {
    throw new Error('The project changed. Reload before editing.');
  }
  const safeInput = redactMetadata(noteInput);
  const normalized = normalizeReviewNote({ ...safeInput, status: 'open', createdAt: Date.now() });
  if (!normalized) throw new Error('Review note text is required.');
  const nextNotes = normalizeReviewNotes([...(project.reviewNotes || []), normalized]);
  const next = createProject({ ...project, reviewNotes: nextNotes });
  const saved = writeProject(projectDir, next, {
    expectedRevision: project.revision,
    updatedBy: options.updatedBy || normalized.author || 'studio',
  });
  const stored = (saved.reviewNotes || []).find((n) => n.id === normalized.id) || normalized;
  return { project: saved, note: stored, revision: saved.revision };
}

export function resolveReviewNote(projectPath, noteId, { resolved = true, expectedRevision, updatedBy = 'studio' } = {}) {
  const { project, projectDir } = readProject(projectPath);
  if (expectedRevision !== undefined && expectedRevision !== project.revision) {
    throw new Error('The project changed. Reload before editing.');
  }
  const notes = normalizeReviewNotes(project.reviewNotes || []);
  const idx = notes.findIndex((n) => n.id === noteId);
  if (idx < 0) throw new Error(`Review note not found: ${noteId}`);
  notes[idx] = normalizeReviewNote({
    ...notes[idx],
    status: resolved ? 'resolved' : 'open',
    resolvedAt: resolved ? Date.now() : null,
  });
  const saved = writeProject(projectDir, createProject({ ...project, reviewNotes: notes }), {
    expectedRevision: project.revision,
    updatedBy,
  });
  return { project: saved, note: notes[idx], revision: saved.revision };
}

export function deleteReviewNote(projectPath, noteId, { expectedRevision, updatedBy = 'studio' } = {}) {
  const { project, projectDir } = readProject(projectPath);
  if (expectedRevision !== undefined && expectedRevision !== project.revision) {
    throw new Error('The project changed. Reload before editing.');
  }
  const notes = normalizeReviewNotes(project.reviewNotes || []);
  const filtered = notes.filter((n) => n.id !== noteId);
  if (filtered.length === notes.length) throw new Error(`Review note not found: ${noteId}`);
  const next = createProject({ ...project, reviewNotes: filtered });
  if (!filtered.length) delete next.reviewNotes;
  const saved = writeProject(projectDir, next, {
    expectedRevision: project.revision,
    updatedBy,
  });
  return { project: saved, deletedId: noteId, revision: saved.revision };
}

export function formatReviewNotesPrompt(project, { projectPath = '', onlyOpen = true } = {}) {
  const all = normalizeReviewNotes(project?.reviewNotes || []);
  const notes = onlyOpen ? all.filter((n) => n.status !== 'resolved') : all;
  if (!notes.length) {
    return `Project "${project?.title || project?.projectId || 'ClickVideo'}" (${projectPath || '.'}) has no open review notes.`;
  }
  const lines = [
    `Apply the following ClickVideo Studio review notes to "${project?.title || project?.projectId}":`,
    projectPath ? `Project Path: ${projectPath}` : null,
    '',
    ...notes.map((n, i) => {
      const box = n.rect
        ? ` | box=(x=${n.rect.x.toFixed(3)}, y=${n.rect.y.toFixed(3)}, w=${n.rect.w.toFixed(3)}, h=${n.rect.h.toFixed(3)})`
        : '';
      return `${i + 1}. [${n.id}] scene=${n.sceneId || 'global'} @ ${n.timeMs}ms${box} — ${n.text}`;
    }),
    '',
    'Recommended workflow: inspect `project_inspect(action="snapshot")`, apply targeted edits via `scene_upsert` / `project_configure`, preview the slice with `render_deliverable(target="video", clipRange=[...])`, and mark fixed items resolved using `project_configure(resolveReviewNoteId="<id>")`.',
  ].filter((line) => line !== null);
  return lines.join('\n');
}
