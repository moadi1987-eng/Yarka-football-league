// Controlled React 18 component, loaded by the static Hebrew client.
(function () {
  'use strict';
  const scores = [1, 1.5, 2, 2.5, 3, 3.5, 4, 4.5, 5];
  const star = 'M12 2.2 15 8.45 21.9 9.4 16.9 14.2 18.1 21 12 17.75 5.9 21 7.1 14.2 2.1 9.4 9 8.45Z';

  window.LeagueRatingInput = function LeagueRatingInput({ value, onRate, disabled = false }) {
    const { createElement: h, useRef, useState } = window.React;
    const buttons = useRef([]);
    const [hover, setHover] = useState(null);
    const selected = scores.includes(Number(value)) ? Number(value) : null;
    const preview = disabled ? selected : hover ?? selected;
    const firstTabStop = selected ?? scores[0];

    function choose(score) {
      setHover(null);
      if (!disabled && score !== selected) onRate(score);
    }

    function navigate(event, i) {
      if (disabled || event.altKey || event.metaKey || event.ctrlKey) return;
      // Scores increase towards the left. Space and Enter use the native button click.
      const next = { ArrowLeft: i + 1, ArrowUp: i + 1, ArrowRight: i - 1,
        ArrowDown: i - 1, Home: 0, End: scores.length - 1 }[event.key];
      if (!Number.isInteger(next)) return;
      event.preventDefault();
      const target = Math.max(0, Math.min(scores.length - 1, next));
      buttons.current[target].focus();
      choose(scores[target]);
    }

    function option(score) {
      const i = scores.indexOf(score);
      return h('button', {
        key: score, type: 'button', role: 'radio', className: 'yfr-option',
        ref: el => { buttons.current[i] = el; },
        'aria-label': 'דירוג ' + score + ' מתוך 5', 'aria-checked': selected === score,
        // Keep keyboard focus while the parent saves the new rating.
        'aria-disabled': disabled, tabIndex: !disabled && score === firstTabStop ? 0 : -1,
        onPointerEnter: e => { if (!disabled && e.pointerType === 'mouse') setHover(score); },
        onKeyDown: e => navigate(e, i), onClick: () => choose(score)
      }, h('span', { dir: 'ltr' }, score));
    }

    return h('div', { className: 'yfr-input', dir: 'rtl' },
      h('div', { className: 'yfr-track', role: 'radiogroup', 'aria-label': 'דירוג השחקן',
        'aria-disabled': disabled, onPointerLeave: () => setHover(null) },
      [1, 2, 3, 4, 5].map(n => {
        const fill = preview >= n ? 'full' : preview === n - 0.5 ? 'half' : 'empty';
        return h('div', { className: 'yfr-star', key: n },
          h('svg', { viewBox: '0 0 24 24', 'aria-hidden': true, focusable: false,
            strokeWidth: 1.5, strokeLinejoin: 'round' },
            h('path', { className: 'yfr-base', d: star }),
            h('path', { className: 'yfr-' + fill, d: star })),
          n > 1 && option(n - 0.5), option(n));
      })),
      h('output', { className: 'yfr-score', dir: 'ltr', 'aria-hidden': true }, preview ?? '—'));
  };
})();
