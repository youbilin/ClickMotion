import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';

export class EvidenceGateError extends Error {
  constructor(message, errors = []) {
    super(message);
    this.name = 'EvidenceGateError';
    this.errors = errors;
  }
}

const VAGUE_HYPE_RE = /(?:提升高达数倍|极大赋能|革命性突破|颠覆性升级|大幅提升(?!\s*\d)|10x\s+faster\b|exponentially\s+better)/i;

function scanRepositoryAnchors(targetPath, maxFiles = 24) {
  const abs = resolve(targetPath);
  if (!existsSync(abs)) {
    throw new EvidenceGateError(`Target repository/path does not exist: ${abs}`);
  }
  const st = statSync(abs);
  const files = [];
  if (st.isFile()) {
    files.push(abs);
  } else {
    const walk = (dir) => {
      if (files.length >= maxFiles) return;
      for (const name of readdirSync(dir)) {
        if (files.length >= maxFiles) return;
        if (name === 'node_modules' || name === '.git' || name === 'target' || name === 'dist' || name === 'dist-web') continue;
        const full = join(dir, name);
        const s = statSync(full);
        if (s.isDirectory()) walk(full);
        else if (/\.(mjs|js|ts|tsx|rs|md|json)$/i.test(name)) files.push(full);
      }
    };
    walk(abs);
  }

  return files.map((file) => {
    const rel = st.isFile() ? file : relative(abs, file).replaceAll('\\', '/');
    const content = readFileSync(file, 'utf8');
    const lines = content.split(/\r?\n/).length;
    const symbols = [];
    for (const m of content.matchAll(/(?:export\s+(?:async\s+)?(?:function|class|const)|pub\s+(?:fn|struct|enum))\s+([A-Za-z0-9_]+)/g)) {
      if (symbols.length < 6) symbols.push(m[1]);
    }
    return { filePath: rel, lines, symbols };
  });
}

/**
 * Validates Stage 1 research evidence strictly against ClickMotion depth-first gates.
 */
export function validateResearchEvidence(research) {
  const errors = [];
  if (!research || typeof research !== 'object') {
    throw new EvidenceGateError('Research document must be an object.', ['missing research object']);
  }

  const insight = String(research.nonObviousInsight || '').trim();
  if (insight.length < 12) {
    errors.push('Stage 1 Gate: nonObviousInsight is required (>= 12 chars explaining why intuition is wrong).');
  }
  if (VAGUE_HYPE_RE.test(insight)) {
    errors.push(`Stage 1 Gate: nonObviousInsight contains banned vague hype ("${insight}").`);
  }

  const proofs = Array.isArray(research.hardProofs) ? research.hardProofs : [];
  if (proofs.length < 2) {
    errors.push(`Stage 1 Gate: at least 2 verifiable hardProofs are required (got ${proofs.length}).`);
  }
  proofs.forEach((p, idx) => {
    if (!p || typeof p !== 'object') {
      errors.push(`hardProofs[${idx}] must be an object`);
      return;
    }
    const claim = String(p.claim || '').trim();
    const hasAnchor = Boolean(
      (typeof p.filePath === 'string' && p.filePath.trim())
      || (typeof p.symbol === 'string' && p.symbol.trim())
      || (typeof p.command === 'string' && p.command.trim())
      || (p.metricValue !== undefined && p.metricValue !== null && String(p.metricValue).trim())
      || (typeof p.beforeAfter === 'string' && p.beforeAfter.trim()),
    );
    if (!claim) {
      errors.push(`hardProofs[${idx}].claim is required`);
    }
    if (!hasAnchor) {
      errors.push(`hardProofs[${idx}] lacks verifiable source anchor (filePath / symbol / command / metricValue / beforeAfter)`);
    }
    if (VAGUE_HYPE_RE.test(claim)) {
      errors.push(`hardProofs[${idx}].claim contains vague unsupported hype: "${claim}"`);
    }
  });

  const tradeOffs = Array.isArray(research.tradeOffs) ? research.tradeOffs : [];
  if (tradeOffs.length < 1 || tradeOffs.some((t) => typeof t !== 'string' || !t.trim())) {
    errors.push('Stage 1 Gate: at least 1 explicit tradeOffs entry (boundary/cost) is required.');
  }

  if (errors.length > 0) {
    throw new EvidenceGateError(`Evidence mining failed Stage 1 Gate:\n- ${errors.join('\n- ')}`, errors);
  }
  return { ok: true, errors: [] };
}

export function renderResearchMarkdown(research) {
  const lines = [
    `# Research Brief: ${research.topic}`,
    '',
    research.targetPath ? `> Source target: \`${research.targetPath}\`` : '',
    '',
    '## 1. Non-Obvious Insight (反直觉核心洞察)',
    research.nonObviousInsight,
    '',
    '## 2. Hard Proofs (可核验硬证据)',
    ...research.hardProofs.map((p, idx) => {
      const anchor = [
        p.filePath ? `file: \`${p.filePath}\`` : '',
        p.symbol ? `symbol: \`${p.symbol}\`` : '',
        p.command ? `cmd: \`${p.command}\`` : '',
        p.metricValue !== undefined ? `metric: \`${p.metricValue}\`` : '',
        p.beforeAfter ? `diff: ${p.beforeAfter}` : '',
      ]
        .filter(Boolean)
        .join(' · ');
      return `${idx + 1}. **${p.claim}** (${anchor})`;
    }),
    '',
    '## 3. Trade-offs & Boundaries (适用边界与代价)',
    ...research.tradeOffs.map((t) => `- ${t}`),
    '',
  ];
  if (Array.isArray(research.repoAnchors) && research.repoAnchors.length > 0) {
    lines.push('## 4. Inspected Repository Files');
    for (const a of research.repoAnchors.slice(0, 12)) {
      lines.push(`- \`${a.filePath}\` (${a.lines} lines${a.symbols?.length ? `, exports: ${a.symbols.slice(0, 4).join(', ')}` : ''})`);
    }
    lines.push('');
  }
  return lines.filter((l, i, arr) => !(l === '' && arr[i - 1] === '')).join('\n');
}

/**
 * Stage 1: Evidence Mining — inspects real target path (if given) and enforces Stage 1 evidence gates.
 */
export function mineRepositoryEvidence({
  targetPath = null,
  topic = '',
  nonObviousInsight = '',
  hardProofs = [],
  tradeOffs = [],
  urls = [],
} = {}) {
  const repoAnchors = targetPath ? scanRepositoryAnchors(targetPath) : [];
  const research = {
    schema: 'clickmotion.research/1',
    topic: String(topic || 'Technical Mechanism Deep Dive').trim(),
    targetPath: targetPath ? String(targetPath) : null,
    urls: Array.isArray(urls) ? urls : [],
    nonObviousInsight: String(nonObviousInsight || '').trim(),
    hardProofs: Array.isArray(hardProofs) ? hardProofs : [],
    tradeOffs: Array.isArray(tradeOffs) ? tradeOffs : [],
    repoAnchors,
    minedAt: new Date().toISOString(),
  };

  validateResearchEvidence(research);
  return {
    research,
    markdown: renderResearchMarkdown(research),
  };
}
