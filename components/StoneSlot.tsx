"use client";

import { useEffect, useRef } from "react";
import { ringAt } from "@/lib/rings";
import { liftStone, placeStone, stone, type Scene } from "@/lib/stone";

/** Marks where the stone sits on a page. */
export default function StoneSlot({ className, rings = 9, active = -1, drifts = NONE, pace = 1, onHover, onPick, children }:
  Partial<Scene> & { className: string; onHover?: (ring: number) => void; onPick?: (ring: number) => void; children?: React.ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => { placeStone(ref.current!, { rings, active, drifts, pace }); });
  useEffect(() => { const el = ref.current!; return () => liftStone(el); }, []);
  function at(event: React.MouseEvent) {
    const box = ref.current!.getBoundingClientRect(), r = Math.min(box.width, box.height) / 2;
    return ringAt((event.clientX - box.left - box.width / 2) / r, (event.clientY - box.top - box.height / 2) / r, rings, stone.time);
  }
  return (
    <div ref={ref} className={"stone-slot " + className} data-live={onPick ? "" : undefined}
      onPointerMove={onHover && (e => onHover(at(e)))}
      onPointerLeave={onHover && (() => onHover(-1))}
      onClick={onPick && (e => { const ring = at(e); if (ring >= 0) onPick(ring); })}>
      {children}
    </div>
  );
}
const NONE: Scene["drifts"] = [];
