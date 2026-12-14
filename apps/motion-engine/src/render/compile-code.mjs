export async function compileCodeSteps(timeline) {
  const scenes = timeline.segments.filter((seg) => seg.primitive === 'code-magic-move');
  if (!scenes.length) return;
  const { createHighlighter, bundledLanguages } = await import('shiki');
  const { codeToKeyedTokens, createMagicMoveMachine } = await import('@shikijs/magic-move/core');
  const languages = scenes.map(({ props }) => props.lang || props.language || 'typescript');
  const langs = [...new Set(languages.filter((lang) => Object.hasOwn(bundledLanguages, lang)))];
  const highlighter = await createHighlighter({ themes: ['github-dark', 'github-light'], langs });
  try {
    for (const [index, seg] of scenes.entries()) {
      const lang = langs.includes(languages[index]) ? languages[index] : 'text';
      const theme = (seg.palette || timeline.palette) === 'editorial-paper' ? 'github-light' : 'github-dark';
      const machine = createMagicMoveMachine((code) => codeToKeyedTokens(highlighter, code, { lang, theme }));
      const steps = seg.props.steps?.length ? seg.props.steps : [{ atMs: 0, code: seg.props.code || '// empty' }];
      seg.props.steps = [...steps].sort((a, b) => (a.atMs || 0) - (b.atMs || 0)).map((step) => {
        const code = String(step.code || '').replace(/\r\n?/g, '\n').replace(/\t/g, '  ');
        const { current } = machine.commit(code);
        return { ...step, code, tokens: current.tokens.map(({ key, content, color, offset }) =>
          ({ key, content, color: color || current.fg, offset })) };
      });
    }
  } finally {
    highlighter.dispose();
  }
}
