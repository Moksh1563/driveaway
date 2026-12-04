import { useEffect } from 'react';

/** "Fleet" becomes "Fleet - Driveaway". */
export const pageTitle = (title) => `${title} - Driveaway`;

/**
 * Sets a page's own title once it is known (a car's name, an invoice number). App.jsx sets a
 * per-route title in a layout effect; this passive effect runs after it, so the page's title wins.
 *
 * An optional description replaces the site-wide meta description while the page is shown, and the
 * site-wide one comes back when it leaves. Only search engines that run JavaScript see it; link
 * previews read the static tags in index.html.
 */
export default function usePageTitle(title, description) {
  useEffect(() => {
    if (title) document.title = pageTitle(title);
  }, [title]);

  useEffect(() => {
    const meta = document.querySelector('meta[name="description"]');
    if (!description || !meta) return undefined;
    const siteWide = meta.getAttribute('content');
    meta.setAttribute('content', description);
    return () => meta.setAttribute('content', siteWide);
  }, [description]);
}
