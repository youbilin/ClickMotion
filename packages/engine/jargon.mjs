/**
 * ClickVideo v5 Story Brief, Audience Profiling (Checkpoint 0) & Plain-Language Jargon Auditor.
 *
 * Implements decode-explainer's concept ladder: locks the target audience (`general-public`,
 * `tech-curious`, `engineer`) before production, enforces everyday analogies for general audiences,
 * and flags unexplained technical jargon in narration or on-screen text.
 */

import { normalizeBrief } from '../core/model.js';
import { parseNarrationMarkup } from '../core/captions.js';

export const JARGON_ANALOGY_DICT = Object.freeze({
  protobuf: { analogy: '把纸条折成极小的标准积木块', category: 'serialization' },
  'tls 1.3': { analogy: '锁进别人撬不开的密码保险箱', category: 'security' },
  tls: { analogy: '给信息套上防偷窥的密码箱', category: 'security' },
  aead: { analogy: '自带防拆封条的加密锁', category: 'security' },
  'aes-gcm': { analogy: '高强度防篡改密码锁', category: 'security' },
  tcp: { analogy: '提前铺好的专属直达滑梯', category: 'network' },
  '长连接': { analogy: '一直保持敞开的专属直达通道', category: 'network' },
  ack: { analogy: '快递签收后的“已收到”回执小票', category: 'reliability' },
  synckey: { analogy: '夹在聊天记录本里的编号书签', category: 'sync' },
  apns: { analogy: '手机系统自带的常驻大管家敲门叫醒', category: 'push' },
  rtt: { analogy: '一来一回的送信时间', category: 'network' },
  'b-rep': { analogy: '用精确数学曲面拼出来的实体零件', category: 'cad' },
  mcp: { analogy: '给 AI 装上的万能外接工具插座', category: 'ai' },
  webgl: { analogy: '浏览器自带的实时立体画布', category: 'graphics' },
  pbr: { analogy: '模拟真实世界反光与材质的渲染方式', category: 'graphics' },
  kubernetes: { analogy: '自动调度成百上千台机器的港口总控台', category: 'infra' },
  oauth: { analogy: '只借门禁卡而不交家门钥匙的授权方式', category: 'security' },
  api: { analogy: '软件之间互相点单的标准化窗口', category: 'software' },
  sdk: { analogy: '打包好的现成开发工具箱', category: 'software' },
});

export const COMMON_ACRONYM_ALLOWLIST = new Set([
  'AI', 'UI', 'UX', '2D', '3D', '4K', 'HD', 'MP4', 'PNG', 'PDF', 'URL', 'APP', 'PC',
  'OK', 'VS', 'TV', 'ID', 'VIP', 'FPS', 'BPM', 'CTA', 'QA', 'PR', 'IT', 'OS', 'FAQ', 'CEO', 'CTO',
]);

/**
 * Scans free-form text (outside URLs) for domain acronyms or compound code-like tokens
 * that were not explicitly explained in `analogyMap` or declared in `spokenTerms`.
 */
export function scanDynamicJargon(text, {
  explainedTerms = new Set(),
  spokenTerms = new Set(),
  allowlist = COMMON_ACRONYM_ALLOWLIST,
} = {}) {
  const cleaned = String(text || '').replace(/https?:\/\/[^\s)]+/gi, ' ');
  const found = [];
  const seen = new Set();
  const acronymRe = /\b([A-Z][A-Z0-9]{1,7})\b/g;
  let m;
  while ((m = acronymRe.exec(cleaned)) !== null) {
    const token = m[1];
    const lower = token.toLowerCase();
    if (allowlist.has(token) || seen.has(lower)) continue;
    const isCovered = [...explainedTerms, ...spokenTerms].some((et) => et === lower || et.includes(lower));
    if (!isCovered) {
      seen.add(lower);
      found.push(token);
    }
  }
  return found;
}

/**
 * Audits a project's script blocks and scene props against its target audience profile.
 */
export function auditBriefJargon(project) {
  const brief = normalizeBrief(project?.brief || { audience: 'general-public' });
  const audience = brief.audience;
  const explainedTerms = new Set(
    (brief.analogyMap || []).map((item) => item.term.toLowerCase()),
  );
  const spokenTerms = new Set(
    (brief.spokenTerms || []).map((item) => item.toLowerCase()),
  );

  // Collect all spoken narration + visible scene title/subtitle text
  const texts = [];
  for (const blk of project?.script?.blocks || []) {
    if (blk.text) texts.push({ where: `script:${blk.id}`, text: parseNarrationMarkup(blk.text).plainText });
  }
  for (const sc of project?.tracks?.visual || []) {
    if (sc.props && typeof sc.props === 'object') {
      const flat = [sc.props.title, sc.props.subtitle, sc.props.badge, sc.props.takeaway]
        .filter((s) => typeof s === 'string' && s.trim())
        .join(' ');
      if (flat) texts.push({ where: `scene:${sc.id}`, text: flat });
    }
  }

  const hits = [];
  const dynamicHits = [];
  for (const { where, text } of texts) {
    const lower = text.toLowerCase();
    for (const [term, info] of Object.entries(JARGON_ANALOGY_DICT)) {
      const re = /^[a-z0-9.\s-]+$/i.test(term)
        ? new RegExp(`(?<![a-z0-9])${term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![a-z0-9])`, 'i')
        : new RegExp(term, 'i');
      if (!re.test(lower)) continue;
      const covered = [...explainedTerms].some((et) => et.includes(term) || term.includes(et));
      if (audience === 'general-public' && !covered) {
        hits.push({
          term,
          where,
          severity: 'warn',
          suggestedAnalogy: info.analogy,
          message: `Audience is "general-public", but "${term}" is used in ${where} without an everyday analogy in brief.analogyMap. Consider saying: "${info.analogy}".`,
        });
      }
    }
    if (audience === 'general-public' && where.startsWith('script:')) {
      for (const token of scanDynamicJargon(text, { explainedTerms, spokenTerms })) {
        if (!hits.some((h) => h.where === where && h.term.toLowerCase() === token.toLowerCase())) {
          dynamicHits.push({
            term: token,
            where,
            severity: 'warn',
            message: `Unexplained acronym "${token}" in ${where}. Translate it into everyday Chinese or register it in brief.analogyMap / brief.spokenTerms.`,
          });
        }
      }
    }
  }

  return {
    audience,
    jargonPolicy: brief.jargonPolicy,
    maxOnScreenChars: brief.maxOnScreenChars,
    unexplainedJargonCount: hits.length,
    jargonWarnings: hits,
    dynamicJargonWarnings: dynamicHits,
    ok: audience !== 'general-public' || hits.length === 0,
  };
}
