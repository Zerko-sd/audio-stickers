'use client';
// A draggable bookmarklet link. React refuses `javascript:` hrefs, so set it on the DOM node.
import {useEffect, useRef, useState} from 'react';
import {bookmarkletBody, type BookmarkletName} from '@/lib/bookmarklet';

export function Bookmarklet({file, label}: {file: BookmarkletName; label: string}) {
  const ref = useRef<HTMLAnchorElement>(null);
  const [ready, setReady] = useState(false);
  const [hint, setHint] = useState(false);

  useEffect(() => {
    let live = true;
    const read = (name: string) => fetch(`/bookmarklets/${name}.js`).then(r => r.text());
    bookmarkletBody(file, location.origin, read).then(body => {
      if (!live || !ref.current) return;
      ref.current.setAttribute('href', 'javascript:' + encodeURIComponent(body));
      setReady(true);
    });
    return () => { live = false; };
  }, [file]);

  return (
    <span>
      <a ref={ref} className="btn quiet small bookmarklet" aria-disabled={!ready}
        onClick={event => { event.preventDefault(); setHint(true); }}>
        {label}
      </a>
      {hint && <span className="fineprint"> Drag this button to your bookmarks bar instead of clicking it.</span>}
    </span>
  );
}
