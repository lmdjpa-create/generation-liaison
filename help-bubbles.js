(() => {
  function initializeHelpBubbles() {
    document.querySelectorAll('details[data-help-for], details.info-card').forEach((details, index) => {
      const summary = details.querySelector('summary');
      const bubble = details.querySelector('.gl-help-bubble');
      if (!summary || !bubble) return;
      const selector = details.getAttribute('data-help-for');
      const targets = selector ? [...document.querySelectorAll(selector)] : [summary];
      const triggers = [...new Set([...targets, summary])];
      if (!bubble.id) bubble.id = `gl-help-description-${index + 1}`;
      if (!bubble.hasAttribute('tabindex')) bubble.setAttribute('tabindex', '0');
      for (const target of targets) {
        const descriptions = (target.getAttribute('aria-describedby') || '').split(/\s+/).filter(Boolean);
        if (!descriptions.includes(bubble.id)) {
          target.setAttribute('aria-describedby', [...descriptions, bubble.id].join(' '));
        }
      }
      let timer = null;
      let timerTarget = null;
      const hovering = new Set();
      let automatic = false;
      let mouseOpened = false;
      let lastPointerType = null;
      let anchor = summary;
      let restoringFocus = false;

      function cancelTimer() {
        clearTimeout(timer);
        timer = null;
        timerTarget = null;
      }

      function position() {
        const rect = anchor.getBoundingClientRect();
        bubble.style.maxHeight = '';
        const width = bubble.offsetWidth;
        const availableBelow = Math.max(0, window.innerHeight - rect.bottom - 8);
        const availableAbove = Math.max(0, rect.top - 8);
        const belowAnchor = bubble.offsetHeight <= availableBelow || availableBelow >= availableAbove;
        const available = belowAnchor ? availableBelow : availableAbove;
        bubble.style.maxHeight = `${Math.min(available, window.innerHeight * 0.6, 480)}px`;
        const height = bubble.offsetHeight;
        const left = Math.max(8, Math.min(rect.left, window.innerWidth - width - 8));
        const preferredTop = belowAnchor ? rect.bottom : rect.top - height;
        const top = Math.max(8, Math.min(preferredTop, window.innerHeight - height - 8));
        bubble.style.left = `${left}px`;
        bubble.style.top = `${top}px`;
      }

      function schedule(target) {
        if (details.open || details.parentElement.closest('details:not([open])')) {
          cancelTimer();
          return;
        }
        if (timer !== null && timerTarget === target) return;
        cancelTimer();
        timerTarget = target;
        timer = setTimeout(() => {
          timer = null;
          timerTarget = null;
          if (details.open || details.parentElement.closest('details:not([open])')) return;
          anchor = target;
          automatic = true;
          details.open = true;
          position();
        }, 2000);
      }

      function leave(event) {
        const next = event.relatedTarget;
        const focused = event.type === 'focusout' ? next : document.activeElement;
        if (timer !== null && (hovering.size || triggers.some(target => target.contains(focused)))) return;
        cancelTimer();
        if (next && (details.contains(next) || targets.some(target => target.contains(next)))) return;
        const focusInsideContent = details.contains(document.activeElement) && document.activeElement !== summary;
        if (mouseOpened && event.pointerType === 'mouse' && !focusInsideContent) {
          details.open = false;
          mouseOpened = false;
          automatic = false;
        } else if (automatic && !details.contains(document.activeElement) &&
                   !targets.some(target => target.contains(document.activeElement))) {
          details.open = false;
          automatic = false;
        }
      }

      for (const target of triggers) {
        target.addEventListener('pointerenter', event => {
          if (event.pointerType !== 'touch') {
            hovering.add(target);
            schedule(target);
          }
        });
        target.addEventListener('pointerleave', event => {
          hovering.delete(target);
          leave(event);
        });
        target.addEventListener('focus', () => {
          if (!restoringFocus) schedule(target);
        });
        target.addEventListener('focusout', leave);
        if (target !== summary) target.addEventListener('click', () => {
          cancelTimer();
          if (automatic) details.open = false;
          automatic = false;
        });
      }
      details.addEventListener('pointerleave', leave);
      details.addEventListener('focusout', leave);
      summary.addEventListener('pointerdown', event => { lastPointerType = event.pointerType; });
      summary.addEventListener('click', (event = {}) => {
        cancelTimer();
        automatic = false;
        mouseOpened = !details.open && event.detail > 0 && lastPointerType === 'mouse';
        lastPointerType = null;
        anchor = summary;
      });
      details.addEventListener('toggle', () => {
        if (details.open) position();
        else { automatic = false; mouseOpened = false; }
      });
      details.dataset.helpEnhanced = 'true';
      window.addEventListener('scroll', () => {
        if (details.open) position();
      }, true);
      window.addEventListener('resize', () => {
        if (details.open) position();
      });
      document.addEventListener('keydown', event => {
        if (event.key === 'Escape') {
          cancelTimer();
          if (details.open) {
            const focusInsideBubble = bubble.contains(document.activeElement);
            details.open = false;
            automatic = false;
            if (focusInsideBubble) {
              restoringFocus = true;
              try {
                anchor.focus({ preventScroll: true });
              } finally {
                restoringFocus = false;
              }
            }
          }
        }
      });
    });

    document.querySelectorAll('details.landing-disclosure, details[data-close-on-mouse-leave]').forEach(details => {
      const summary = details.querySelector('summary');
      if (!summary) return;
      let pointerType = null;
      let mouseOpened = false;
      summary.addEventListener('pointerdown', event => { pointerType = event.pointerType; });
      summary.addEventListener('click', event => {
        mouseOpened = !details.open && event.detail > 0 && pointerType === 'mouse';
        pointerType = null;
      });
      details.addEventListener('pointerenter', event => {
        if (event.pointerType === 'mouse' && details.open && !details.contains(document.activeElement)) {
          mouseOpened = true;
        }
      });
      details.addEventListener('pointerleave', event => {
        if (event.pointerType !== 'mouse' || !details.open || !mouseOpened) return;
        if (event.relatedTarget && details.contains(event.relatedTarget)) return;
        if (details.contains(document.activeElement) && document.activeElement !== summary) return;
        details.open = false;
        mouseOpened = false;
      });
      details.addEventListener('toggle', () => { if (!details.open) mouseOpened = false; });
    });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initializeHelpBubbles);
  } else {
    initializeHelpBubbles();
  }
})();
