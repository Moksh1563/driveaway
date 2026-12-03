import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { flushSync } from 'react-dom';

const ThemeContext = createContext();

const readStoredTheme = () => {
  try {
    return localStorage.getItem('driveaway_theme') || 'dark';
  } catch {
    return 'dark';
  }
};

export const ThemeProvider = ({ children }) => {
  const [theme, setTheme] = useState(readStoredTheme);

  useEffect(() => {
    const root = document.documentElement;
    root.classList.toggle('dark', theme === 'dark');
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute('content', theme === 'dark' ? '#0C0C0D' : '#ECEAE6');
    try {
      localStorage.setItem('driveaway_theme', theme);
    } catch {
      /* storage unavailable */
    }
  }, [theme]);

  // Switch every colour on the same frame (transitions are off while the theme changes). Where the
  // browser supports View Transitions, the new theme then spreads as a circle from the toggle the
  // visitor pressed, the same gesture as the paint wipe on the home hero. Reduced motion, or no
  // support, swaps at once.
  // The theme the visitor last asked for, updated on the click itself: a second click while the
  // first switch is still animating flips from that, not from the page's not-yet-updated class
  const wanted = useRef(theme);
  const toggleTheme = useCallback((event) => {
    const root = document.documentElement;
    const next = wanted.current === 'dark' ? 'light' : 'dark';
    wanted.current = next;
    const apply = () => {
      root.classList.toggle('dark', next === 'dark');
      flushSync(() => setTheme(next));
    };
    root.classList.add('theme-switching');
    const release = () => requestAnimationFrame(() => requestAnimationFrame(() => root.classList.remove('theme-switching')));

    const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (!document.startViewTransition || reduce) {
      apply();
      window.setTimeout(release, 0);
      return;
    }
    const rect = event?.currentTarget?.getBoundingClientRect?.();
    root.style.setProperty('--theme-x', rect ? `${rect.left + rect.width / 2}px` : '50%');
    root.style.setProperty('--theme-y', rect ? `${rect.top + rect.height / 2}px` : '0px');
    root.classList.add('theme-wipe');
    const transition = document.startViewTransition(apply);
    // A quick second click skips this animation (its theme still applies); that is expected
    transition.ready.catch(() => {});
    transition.finished.finally(() => {
      root.classList.remove('theme-wipe');
      release();
    });
  }, []);

  const value = useMemo(() => ({ theme, toggleTheme }), [theme, toggleTheme]);

  return <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>;
};

// eslint-disable-next-line react-refresh/only-export-components
export const useTheme = () => {
  const context = useContext(ThemeContext);
  if (!context) throw new Error('useTheme must be used within ThemeProvider');
  return context;
};

export default ThemeContext;
