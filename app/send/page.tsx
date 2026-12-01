'use client';
// Opened by the Send sticker bookmarklet from WhatsApp Web. Posts the latest sticker
// back to that WhatsApp Web tab, which sends it with its own media functions.
import {useEffect, useRef, useState} from 'react';
import {loadLatest, type SavedSticker} from '@/lib/store';

const WHATSAPP = 'https://web.whatsapp.com';

export default function SendPage() {
  const [sticker, setSticker] = useState<SavedSticker | null | undefined>(undefined);
  const [url, setUrl] = useState<string | null>(null);
  const [status, setStatus] = useState<{tone?: 'error' | 'ok'; text: string} | null>(null);
  const [sending, setSending] = useState(false);
  const [hasOpener, setHasOpener] = useState(true);
  const sound = useRef<HTMLAudioElement>(null);
  const [soundUrl, setSoundUrl] = useState<string | null>(null);

  useEffect(() => {
    setHasOpener(Boolean(window.opener));
    loadLatest().then(saved => {
      setSticker(saved ?? null);
      if (saved) {
        setUrl(URL.createObjectURL(new Blob([saved.webp], {type: 'image/webp'})));
        setSoundUrl(URL.createObjectURL(new Blob([saved.ogg], {type: 'audio/ogg'})));
      }
    }).catch(() => setSticker(null));
    const listen = (event: MessageEvent) => {
      if (event.origin !== WHATSAPP || event.source !== window.opener || event.data?.type !== 'audio-stickers:result') return;
      if (event.data.status === 'sending') return setStatus({text: 'Uploading and sending…'});
      setSending(false);
      if (event.data.ok) setStatus({tone: 'ok', text: 'Sent. You can close this window.'});
      else setStatus({tone: 'error', text: event.data.error || 'Sending failed'});
    };
    window.addEventListener('message', listen);
    return () => window.removeEventListener('message', listen);
  }, []);

  const send = (toSelf: boolean) => {
    if (!sticker || !window.opener) return;
    setSending(true);
    setStatus({text: 'Handing the sticker to WhatsApp Web…'});
    window.opener.postMessage({
      type: 'audio-stickers:send', webp: sticker.webp, ogg: sticker.ogg, duration: sticker.duration, toSelf
    }, WHATSAPP);
    // If WhatsApp Web never answers, the bookmarklet is not listening there.
    setTimeout(() => setStatus(current => current?.text.startsWith('Handing')
      ? {tone: 'error', text: 'WhatsApp Web did not answer. Click the Send sticker bookmark from the WhatsApp Web tab.'}
      : current), 6000);
  };

  return (
    <div className="send">
      <h1 className="wordmark" style={{fontSize: 18}}>Send to WhatsApp</h1>
      {sticker === undefined && <p className="fineprint">Loading your latest sticker…</p>}
      {sticker === null && <p>No sticker yet. Make one in Audio Stickers first, then click the bookmark again.</p>}
      {sticker && (
        <>
          <div className="checker" onClick={() => { if (sound.current) { sound.current.currentTime = 0; void sound.current.play(); } }}>
            {url && <img src={url} alt="Your latest sticker" />}
          </div>
          {soundUrl && <audio ref={sound} src={soundUrl} />}
          <p className="fineprint">{sticker.name} · {sticker.duration.toFixed(1)} s · click to hear it</p>
          {hasOpener ? (
            <div className="stack">
              <button className="btn" disabled={sending} onClick={() => send(false)}>Send to the open chat</button>
              <button className="btn quiet" disabled={sending} onClick={() => send(true)}>Send to myself</button>
            </div>
          ) : (
            <p className="status" data-tone="error">Open this window with the Send sticker bookmark while web.whatsapp.com is open.</p>
          )}
          {status && <p className="status" data-tone={status.tone}>{status.text}</p>}
        </>
      )}
    </div>
  );
}
