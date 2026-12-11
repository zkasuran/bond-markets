// SPDX-License-Identifier: LicenseRef-zkasuran-SAND-1.0
(() => {
  'use strict';

  // This file runs before the stylesheet. With no saved choice CSS follows the OS.
  const root = document.documentElement;
  const themeKey = 'bond-markets-theme';
  const dark = window.matchMedia('(prefers-color-scheme: dark)');
  try {
    const saved = localStorage.getItem(themeKey);
    if (saved === 'light' || saved === 'dark') root.dataset.theme = saved;
  } catch {
    // The page also works when browser storage is disabled.
  }

  document.addEventListener('DOMContentLoaded', () => {
    const toggle = document.querySelector('#theme-toggle');
    const isDark = () => (root.dataset.theme ?? (dark.matches ? 'dark' : 'light')) === 'dark';
    const updateToggle = () => toggle.setAttribute('aria-pressed', String(isDark()));
    updateToggle();
    toggle.hidden = false;
    dark.addEventListener('change', updateToggle);
    toggle.addEventListener('click', () => {
      root.dataset.theme = isDark() ? 'light' : 'dark';
      updateToggle();
      try {
        localStorage.setItem(themeKey, root.dataset.theme);
      } catch {
        // Keep this tab's choice for the rest of the visit.
      }
    });

    // Native details work on touch and without JS. A click holds a hover preview open.
    const nav = document.querySelector('.categories');
    const groups = nav.querySelectorAll('details');
    let pinned;
    function close(group) {
      group.open = false;
      if (pinned === group) pinned = undefined;
    }
    function open(group) {
      for (const other of groups) if (other !== group) close(other);
      group.open = true;
    }
    function closeAll() {
      groups.forEach(close);
    }

    for (const group of groups) {
      const summary = group.querySelector('summary');
      group.addEventListener('pointerenter', event => {
        if (event.pointerType === 'mouse') open(group);
      });
      group.addEventListener('pointerleave', event => {
        if (event.pointerType === 'mouse' && pinned !== group && !group.contains(document.activeElement)) close(group);
      });
      summary.addEventListener('focus', () => open(group));
      summary.addEventListener('click', event => {
        event.preventDefault();
        if (pinned === group) close(group);
        else {
          open(group);
          pinned = group;
        }
      });
      group.addEventListener('focusout', event => {
        if (!group.contains(event.relatedTarget)) close(group);
      });
      group.addEventListener('keydown', event => {
        if (event.key === 'Escape') {
          summary.focus();
          close(group);
        }
        if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
          event.preventDefault();
          open(group);
          const links = Array.from(group.querySelectorAll('a'));
          const current = links.indexOf(document.activeElement);
          const next = event.key === 'ArrowDown' ? current + 1 : (current < 0 ? 0 : current) - 1;
          links[(next + links.length) % links.length].focus();
        }
      });
    }

    nav.addEventListener('click', event => {
      if (event.target.closest('a')) closeAll();
    });
    document.addEventListener('pointerdown', event => {
      if (!nav.contains(event.target)) closeAll();
    });
    window.addEventListener('hashchange', closeAll);
  });
})();
