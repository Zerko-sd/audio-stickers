'use client';
// Shows the video with a draggable, resizable crop box. Crop values are fractions of the frame.
import {useEffect, useLayoutEffect, useRef, useState, type PointerEvent as ReactPointerEvent, type RefObject} from 'react';
import type {Crop} from '@/lib/sticker/convert';

type Corner = 'nw' | 'ne' | 'sw' | 'se';
type Drag = {mode: 'move' | Corner; x: number; y: number; crop: Crop};

export function squareCrop(width: number, height: number, around?: Crop): Crop {
  const side = around ? Math.min(around.w * width, around.h * height) : Math.min(width, height);
  const w = side / width;
  const h = side / height;
  const cx = around ? around.x + around.w / 2 : 0.5;
  const cy = around ? around.y + around.h / 2 : 0.5;
  return {
    w, h,
    x: Math.min(1 - w, Math.max(0, cx - w / 2)),
    y: Math.min(1 - h, Math.max(0, cy - h / 2))
  };
}

export function CropStage({url, videoRef, size, crop, square, onCrop, children}: {
  url: string | null;
  videoRef: RefObject<HTMLVideoElement | null>;
  size: {width: number; height: number} | null;
  crop: Crop;
  square: boolean;
  onCrop: (crop: Crop) => void;
  children?: React.ReactNode;
}) {
  const stageRef = useRef<HTMLDivElement>(null);
  const [box, setBox] = useState({width: 0, height: 0});
  const drag = useRef<Drag | null>(null);

  useLayoutEffect(() => {
    const stage = stageRef.current;
    if (!stage || !size) return;
    const fit = () => {
      const scale = Math.min(stage.clientWidth / size.width, stage.clientHeight / size.height);
      setBox({width: Math.floor(size.width * scale), height: Math.floor(size.height * scale)});
    };
    fit();
    const observer = new ResizeObserver(fit);
    observer.observe(stage);
    return () => observer.disconnect();
  }, [size]);

  useEffect(() => {
    const stop = () => { drag.current = null; };
    window.addEventListener('pointerup', stop);
    return () => window.removeEventListener('pointerup', stop);
  }, []);

  const begin = (mode: Drag['mode']) => (event: ReactPointerEvent) => {
    if (event.button !== 0) return;
    event.stopPropagation();
    (event.currentTarget as Element).setPointerCapture(event.pointerId);
    drag.current = {mode, x: event.clientX, y: event.clientY, crop};
  };

  const move = (event: ReactPointerEvent) => {
    const current = drag.current;
    if (!current || !size || !box.width) return;
    const dx = (event.clientX - current.x) / box.width;
    const dy = (event.clientY - current.y) / box.height;
    const c = current.crop;
    if (current.mode === 'move') {
      onCrop({...c, x: Math.min(1 - c.w, Math.max(0, c.x + dx)), y: Math.min(1 - c.h, Math.max(0, c.y + dy))});
      return;
    }
    const east = current.mode.includes('e');
    const south = current.mode.includes('s');
    const ax = east ? c.x : c.x + c.w;  // opposite corner stays fixed
    const ay = south ? c.y : c.y + c.h;
    const px = (east ? c.x + c.w : c.x) + dx;
    const py = (south ? c.y + c.h : c.y) + dy;
    const minPx = 0.08 * Math.min(size.width, size.height);
    const maxW = (east ? 1 - ax : ax) * size.width;
    const maxH = (south ? 1 - ay : ay) * size.height;
    let wpx = Math.min(maxW, Math.max(minPx, (east ? px - ax : ax - px) * size.width));
    let hpx = Math.min(maxH, Math.max(minPx, (south ? py - ay : ay - py) * size.height));
    if (square) wpx = hpx = Math.min(Math.max(wpx, hpx), maxW, maxH);
    const w = wpx / size.width;
    const h = hpx / size.height;
    onCrop({w, h, x: east ? ax : ax - w, y: south ? ay : ay - h});
  };

  return (
    <div className="stage" ref={stageRef} onPointerMove={move}>
      {url && size ? (
        <div className="frame" style={{width: box.width, height: box.height}}>
          <video ref={videoRef} src={url} muted playsInline preload="auto" />
          <div className="crop" onPointerDown={begin('move')} style={{
            left: `${crop.x * 100}%`, top: `${crop.y * 100}%`, width: `${crop.w * 100}%`, height: `${crop.h * 100}%`
          }}>
            {(['nw', 'ne', 'sw', 'se'] as Corner[]).map(corner => (
              <span key={corner} className="corner" data-corner={corner} onPointerDown={begin(corner)} />
            ))}
          </div>
        </div>
      ) : (
        <div className="empty">{children}</div>
      )}
    </div>
  );
}
