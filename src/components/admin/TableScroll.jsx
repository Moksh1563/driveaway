import React, { useEffect, useRef, useState } from 'react';

// Horizontal scroll box for the admin tables. On a phone most columns (status, actions) sit off to the
// right with no scrollbar showing, so while there is more table to the right a surface-coloured fade
// and a small "Scroll" tag sit on the right edge (the tag at the bottom, so it never covers the column headings). Both are absolutely placed (no layout shift) and
// ignore the pointer, so the hidden cells stay clickable once scrolled into view.
export default function TableScroll({ children, className = '', ...props }) {
  const boxRef = useRef(null);
  const [moreRight, setMoreRight] = useState(false);

  useEffect(() => {
    const box = boxRef.current;
    if (!box) return undefined;
    // 1px slack: fractional widths can leave scrollLeft a hair short of the end
    const update = () => setMoreRight(box.scrollWidth - box.clientWidth - box.scrollLeft > 1);
    update();
    box.addEventListener('scroll', update, { passive: true });
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(update) : null;
    ro?.observe(box);
    if (box.firstElementChild) ro?.observe(box.firstElementChild);
    return () => {
      box.removeEventListener('scroll', update);
      ro?.disconnect();
    };
  }, []);

  return (
    <div className="relative">
      <div ref={boxRef} className={`overflow-x-auto ${className}`} {...props}>
        {children}
      </div>
      <div
        aria-hidden="true"
        className={`pointer-events-none absolute inset-y-0 right-0 w-16 bg-gradient-to-l from-surface to-transparent transition-opacity duration-200 ease-out ${moreRight ? 'opacity-100' : 'opacity-0'}`}
      >
        <span className="absolute bottom-2 right-2 whitespace-nowrap rounded-full border border-line bg-raised px-2 py-0.5 code-label text-[11px] text-muted shadow-sm">
          Scroll →
        </span>
      </div>
    </div>
  );
}
