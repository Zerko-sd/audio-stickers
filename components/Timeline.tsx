'use client';
// Two-level trim timeline: an overview of the whole video and a zoomed track with
// trim handles. Long YouTube videos stay precise because handles live in the zoomed view.
import {useEffect, useRef, useState, type PointerEvent as ReactPointerEvent} from 'react';
import {MAX_CLIP, MIN_CLIP} from '@/lib/sticker/convert';

export const PEAK_STEP = 0.02; // seconds per peak value

export function computePeaks(audio: AudioBuffer) {
  const per = Math.max(1, Math.round(audio.sampleRate * PEAK_STEP));
  const count = Math.ceil(audio.length / per);
  const peaks = new Float32Array(count);
  for (let c = 0; c < audio.numberOfChannels; c++) {
    const data = audio.getChannelData(c);
    for (let i = 0; i < count; i++) {
      let peak = 0;
      const end = Math.min(data.length, (i + 1) * per);
      for (let j = i * per; j < end; j += 4) {
        const value = Math.abs(data[j]);
        if (value > peak) peak = value;
      }
      if (peak > peaks[i]) peaks[i] = peak;
    }
  }
  let max = 0.01;
  for (const value of peaks) if (value > max) max = value;
  for (let i = 0; i < count; i++) peaks[i] = Math.sqrt(peaks[i] / max);
  return peaks;
}

export function formatTime(value: number, precise = true) {
  const cs = Math.max(0, Math.round(value * 100));
  const s = Math.floor(cs / 100);
  const base = `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
  return precise ? `${base}.${String(cs % 100).padStart(2, '0')}` : base;
}

function paint(canvas: HTMLCanvasElement | null, peaks: Float32Array, from: number, to: number, bar: number, color: string) {
  if (!canvas) return;
  const ratio = window.devicePixelRatio || 1;
  const width = canvas.clientWidth * ratio;
  const height = canvas.clientHeight * ratio;
  if (!width || !height) return;
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext('2d')!;
  context.clearRect(0, 0, width, height);
  context.fillStyle = color;
  const step = bar * ratio;
  const bars = Math.floor(width / step);
  const first = from / PEAK_STEP;
  const span = (to - from) / PEAK_STEP;
  for (let i = 0; i < bars; i++) {
    const a = Math.floor(first + span * i / bars);
    const b = Math.max(a + 1, Math.floor(first + span * (i + 1) / bars));
    let peak = 0;
    for (let j = a; j < b && j < peaks.length; j++) if (peaks[j] > peak) peak = peaks[j];
    const h = Math.max(ratio, peak * height * 0.86);
    context.fillRect(i * step, (height - h) / 2, Math.max(1, step - ratio), h);
  }
}

type Drag = {kind: 'start' | 'end' | 'move' | 'overview'; x: number; start: number; end: number};

export function Timeline({duration, peaks, start, end, playhead, onChange}: {
  duration: number;
  peaks: Float32Array;
  start: number;
  end: number;
  playhead: number | null;
  onChange: (start: number, end: number, edge: 'start' | 'end' | 'move') => void;
}) {
  const viewLength = Math.min(duration, 40);
  const [viewStart, setViewStart] = useState(0);
  const overviewRef = useRef<HTMLDivElement>(null);
  const detailRef = useRef<HTMLDivElement>(null);
  const overviewCanvas = useRef<HTMLCanvasElement>(null);
  const detailCanvas = useRef<HTMLCanvasElement>(null);
  const drag = useRef<Drag | null>(null);

  // Keep the selection inside the zoomed view.
  useEffect(() => {
    if (start < viewStart || end > viewStart + viewLength) {
      const centred = (start + end) / 2 - viewLength / 2;
      setViewStart(Math.min(duration - viewLength, Math.max(0, centred)));
    }
  }, [start, end, viewStart, viewLength, duration]);

  useEffect(() => {
    const draw = () => {
      paint(overviewCanvas.current, peaks, 0, duration, 2, '#4187a3');
      paint(detailCanvas.current, peaks, viewStart, viewStart + viewLength, 4, '#95b2be');
    };
    draw();
    const observer = new ResizeObserver(draw);
    if (detailRef.current) observer.observe(detailRef.current);
    return () => observer.disconnect();
  }, [peaks, duration, viewStart, viewLength]);

  const round = (value: number) => Math.round(value * 100) / 100;
  const clampMove = (s: number, length: number) => {
    const next = Math.min(duration - length, Math.max(0, s));
    return [round(next), round(next + length)] as const;
  };

  const setEdge = (kind: 'start' | 'end', value: number) => {
    if (kind === 'start') {
      onChange(round(Math.min(end - MIN_CLIP, Math.max(0, end - MAX_CLIP, value))), end, 'start');
    } else {
      onChange(start, round(Math.max(start + MIN_CLIP, Math.min(duration, start + MAX_CLIP, value))), 'end');
    }
  };

  const timeAt = (element: HTMLElement | null, clientX: number, from: number, span: number) => {
    const rect = element!.getBoundingClientRect();
    return from + span * Math.min(1, Math.max(0, (clientX - rect.left) / rect.width));
  };

  const begin = (kind: Drag['kind']) => (event: ReactPointerEvent) => {
    if (event.button !== 0) return;
    event.stopPropagation();
    (event.currentTarget as Element).setPointerCapture(event.pointerId);
    drag.current = {kind, x: event.clientX, start, end};
    if (kind === 'overview') {
      const t = timeAt(overviewRef.current, event.clientX, 0, duration);
      const [s, e] = clampMove(t - (end - start) / 2, end - start);
      onChange(s, e, 'move');
    }
  };

  const move = (event: ReactPointerEvent) => {
    const current = drag.current;
    if (!current) return;
    const length = current.end - current.start;
    if (current.kind === 'overview') {
      const t = timeAt(overviewRef.current, event.clientX, 0, duration);
      const [s, e] = clampMove(t - length / 2, length);
      onChange(s, e, 'move');
    } else if (current.kind === 'move') {
      const rect = detailRef.current!.getBoundingClientRect();
      const shift = (event.clientX - current.x) / rect.width * viewLength;
      const [s, e] = clampMove(current.start + shift, length);
      onChange(s, e, 'move');
    } else {
      setEdge(current.kind, timeAt(detailRef.current, event.clientX, viewStart, viewLength));
    }
  };

  const end_ = () => { drag.current = null; };

  const keys = (kind: 'start' | 'end') => (event: React.KeyboardEvent) => {
    const step = event.shiftKey ? 1 : 0.1;
    const value = kind === 'start' ? start : end;
    const delta = {ArrowLeft: -step, ArrowDown: -step, ArrowRight: step, ArrowUp: step}[event.key];
    if (delta === undefined) return;
    event.preventDefault();
    setEdge(kind, value + delta);
  };

  const pct = (t: number) => `${((t - viewStart) / viewLength) * 100}%`;
  const overviewPct = (t: number) => `${(t / duration) * 100}%`;

  return (
    <div className="timeline">
      <div className="overview" ref={overviewRef} onPointerDown={begin('overview')} onPointerMove={move} onPointerUp={end_}
        title="Click or drag to jump the selection">
        <canvas ref={overviewCanvas} />
        {duration > viewLength && (
          <div className="window" style={{left: overviewPct(viewStart), width: overviewPct(viewLength)}} />
        )}
        <div className="pick" style={{left: overviewPct(start), width: `max(3px, ${overviewPct(end - start)})`}} />
      </div>
      <div className="detail" ref={detailRef} onPointerMove={move} onPointerUp={end_}>
        <canvas ref={detailCanvas} />
        <div className="selection" style={{left: pct(start), width: `${((end - start) / viewLength) * 100}%`}}
          onPointerDown={begin('move')} />
        {playhead !== null && playhead >= viewStart && playhead <= viewStart + viewLength && (
          <div className="playhead" style={{left: pct(playhead)}} />
        )}
        {(['start', 'end'] as const).map(kind => (
          <button key={kind} type="button" className="handle" role="slider"
            aria-label={kind === 'start' ? 'Clip start' : 'Clip end'}
            aria-valuemin={0} aria-valuemax={duration} aria-valuenow={kind === 'start' ? start : end}
            aria-valuetext={formatTime(kind === 'start' ? start : end)}
            style={{left: pct(kind === 'start' ? start : end)}}
            onPointerDown={begin(kind)} onKeyDown={keys(kind)} />
        ))}
      </div>
      <div className="ticks time">
        <span>{formatTime(viewStart, false)}</span>
        <span>{formatTime(viewStart + viewLength / 2, false)}</span>
        <span>{formatTime(viewStart + viewLength, false)}</span>
      </div>
    </div>
  );
}
