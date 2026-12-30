import { useEffect, useMemo, useRef } from 'react';
import {
  FFXIV_MAX_NOTE,
  FFXIV_MIN_NOTE,
  applyRangeLimit,
  midiNoteToName,
  type ParsedScore,
} from '@muse-sync/shared';
import { getKeyHintForMidiNote, type KeyboardLayoutMode } from '../../input/keyboardMap.js';
import type { FollowVisualSnapshot } from '../../score/followEngine.js';
import { computeKeyLayout } from '../../score/keyboardGeometry.js';

interface WaterfallCanvasProps {
  score: ParsedScore;
  selectedTrackIds: string[];
  full88: boolean;
  focusMode: boolean;
  ffxivRangeMode: boolean;
  showNoteNames: boolean;
  showKeyHints: boolean;
  keyboardLayout: KeyboardLayoutMode;
  baseOctave: number;
  transpose: number;
  activeNotes: Map<number, string[]>;
  getPlayheadMs: () => number;
  getFollowSnapshot: () => FollowVisualSnapshot;
  scrollLeftSync?: number;
  onScrollHorizontal?: (scrollLeft: number) => void;
}

const LOOKAHEAD_MS = 3200; // 3.2 seconds visible falling down toward the hitline
const PAST_TAIL_MS = 220;

export function WaterfallCanvas(props: WaterfallCanvasProps) {
  const {
    score,
    selectedTrackIds,
    full88,
    focusMode,
    ffxivRangeMode,
    showNoteNames,
    showKeyHints,
    keyboardLayout,
    baseOctave,
    transpose,
    activeNotes,
    getPlayheadMs,
    getFollowSnapshot,
    scrollLeftSync,
    onScrollHorizontal,
  } = props;

  const scrollRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const syncingScrollRef = useRef(false);

  const layout = useMemo(() => computeKeyLayout(full88), [full88]);

  // Pre-flatten displayable notes for selected tracks (and dimmed unselected tracks)
  const renderNotes = useMemo(() => {
    const selectedSet = new Set(selectedTrackIds);
    const allSelected = selectedSet.size === 0;
    const items: Array<{
      id: string;
      midi: number;
      folded: boolean;
      startMs: number;
      endMs: number;
      color: string;
      isMine: boolean;
      label: string;
      keyHint: string | null;
    }> = [];

    for (const track of score.tracks) {
      const isMine = allSelected || selectedSet.has(track.id);
      for (const n of track.notes) {
        const target = applyRangeLimit(n.midi, ffxivRangeMode, 'fold') ?? n.midi;
        items.push({
          id: n.id,
          midi: target,
          folded: target !== n.midi,
          startMs: n.startMs,
          endMs: n.startMs + n.durationMs,
          color: track.color,
          isMine,
          label: midiNoteToName(target),
          keyHint: getKeyHintForMidiNote(target, keyboardLayout, baseOctave, transpose),
        });
      }
    }
    items.sort((a, b) => a.startMs - b.startMs);
    return items;
  }, [score, selectedTrackIds, ffxivRangeMode, keyboardLayout, baseOctave, transpose]);

  // Keep latest props in a ref for zero-restart 60fps animation loop
  const stateRef = useRef({
    layout,
    renderNotes,
    score,
    focusMode,
    ffxivRangeMode,
    showNoteNames,
    showKeyHints,
    activeNotes,
    getPlayheadMs,
    getFollowSnapshot,
  });
  stateRef.current = {
    layout,
    renderNotes,
    score,
    focusMode,
    ffxivRangeMode,
    showNoteNames,
    showKeyHints,
    activeNotes,
    getPlayheadMs,
    getFollowSnapshot,
  };

  // Sync horizontal scroll position from VirtualKeyboard when in Focus Mode
  useEffect(() => {
    const el = scrollRef.current;
    if (!el || scrollLeftSync === undefined) return;
    if (Math.abs(el.scrollLeft - scrollLeftSync) > 1) {
      syncingScrollRef.current = true;
      el.scrollLeft = scrollLeftSync;
      requestAnimationFrame(() => {
        syncingScrollRef.current = false;
      });
    }
  }, [scrollLeftSync]);

  // High-DPI 60fps Canvas Loop
  useEffect(() => {
    let rafId = 0;

    const draw = () => {
      const canvas = canvasRef.current;
      if (!canvas) {
        rafId = requestAnimationFrame(draw);
        return;
      }

      const rect = canvas.getBoundingClientRect();
      const width = Math.max(1, Math.floor(rect.width));
      const height = Math.max(1, Math.floor(rect.height));
      const dpr = Math.min(2, window.devicePixelRatio || 1);

      if (canvas.width !== width * dpr || canvas.height !== height * dpr) {
        canvas.width = width * dpr;
        canvas.height = height * dpr;
      }

      const ctx = canvas.getContext('2d');
      if (!ctx) {
        rafId = requestAnimationFrame(draw);
        return;
      }

      ctx.save();
      ctx.scale(dpr, dpr);

      const st = stateRef.current;
      const playheadMs = st.getPlayheadMs();
      const follow = st.getFollowSnapshot();
      const showMiniGuide = !st.focusMode;
      const guideStripH = showMiniGuide ? 26 : 0;
      const hitY = height - guideStripH - 6;
      const pxPerMs = hitY / LOOKAHEAD_MS;

      // 1. Background Concert Hall Deep Gradient
      const bgGrad = ctx.createLinearGradient(0, 0, 0, height);
      bgGrad.addColorStop(0, '#090D16');
      bgGrad.addColorStop(0.75, '#0D1426');
      bgGrad.addColorStop(1, '#111A30');
      ctx.fillStyle = bgGrad;
      ctx.fillRect(0, 0, width, height);

      // 2. Vertical Piano Key Lanes (subtle shading for black key lanes & C octave dividers)
      for (const whiteNote of st.layout.whiteKeys) {
        const slot = st.layout.byNote.get(whiteNote);
        if (!slot) continue;
        const x = (slot.leftPct / 100) * width;
        if (whiteNote % 12 === 0) {
          ctx.fillStyle = 'rgba(201, 168, 92, 0.14)';
          ctx.fillRect(x, 0, 1, hitY);
        } else {
          ctx.fillStyle = 'rgba(39, 50, 74, 0.22)';
          ctx.fillRect(x, 0, 1, hitY);
        }
      }

      for (const bk of st.layout.blackKeys) {
        const x = (bk.leftPct / 100) * width;
        const w = (bk.widthPct / 100) * width;
        ctx.fillStyle = 'rgba(5, 8, 15, 0.44)';
        ctx.fillRect(x, 0, w, hitY);
      }

      // 3. FFXIV C3–C6 Golden Range Boundary Highlights
      const c3Slot = st.layout.byNote.get(FFXIV_MIN_NOTE);
      const c6Slot = st.layout.byNote.get(FFXIV_MAX_NOTE);
      if (c3Slot && c6Slot) {
        const xStart = (c3Slot.leftPct / 100) * width;
        const xEnd = ((c6Slot.leftPct + c6Slot.widthPct) / 100) * width;
        ctx.fillStyle = 'rgba(201, 168, 92, 0.035)';
        ctx.fillRect(xStart, 0, xEnd - xStart, hitY);

        ctx.strokeStyle = 'rgba(201, 168, 92, 0.36)';
        ctx.lineWidth = 1;
        ctx.setLineDash([4, 4]);
        ctx.beginPath();
        ctx.moveTo(xStart, 0);
        ctx.lineTo(xStart, hitY);
        ctx.moveTo(xEnd, 0);
        ctx.lineTo(xEnd, hitY);
        ctx.stroke();
        ctx.setLineDash([]);
      }

      // 4. Horizontal Measure & Beat Gridlines
      const visStartMs = playheadMs - PAST_TAIL_MS;
      const visEndMs = playheadMs + LOOKAHEAD_MS;

      ctx.font = '600 10px "Noto Sans TC", system-ui, sans-serif';
      for (const m of st.score.measures) {
        if (m.endMs < visStartMs) continue;
        if (m.startMs > visEndMs) break;

        const y = hitY - (m.startMs - playheadMs) * pxPerMs;
        if (y >= 0 && y <= hitY) {
          ctx.strokeStyle = 'rgba(201, 168, 92, 0.28)';
          ctx.lineWidth = 1;
          ctx.beginPath();
          ctx.moveTo(0, y);
          ctx.lineTo(width, y);
          ctx.stroke();

          ctx.fillStyle = 'rgba(231, 203, 130, 0.65)';
          ctx.fillText(`M${m.number}`, 6, Math.max(12, y - 3));
        }

        // Subtle inner beat lines
        const beatMs = (m.endMs - m.startMs) / Math.max(1, m.numerator);
        for (let b = 1; b < m.numerator; b++) {
          const by = hitY - (m.startMs + b * beatMs - playheadMs) * pxPerMs;
          if (by >= 0 && by <= hitY) {
            ctx.strokeStyle = 'rgba(39, 50, 74, 0.35)';
            ctx.lineWidth = 1;
            ctx.beginPath();
            ctx.moveTo(0, by);
            ctx.lineTo(width, by);
            ctx.stroke();
          }
        }
      }

      // 5. Falling Note Bars (draw unselected accompaniment bars softly behind player bars)
      const drawNoteList = (onlyMine: boolean) => {
        for (const n of st.renderNotes) {
          if (n.isMine !== onlyMine) continue;
          if (n.endMs < visStartMs) continue;
          if (n.startMs > visEndMs) break;

          const slot = st.layout.byNote.get(n.midi);
          if (!slot) continue;

          const x = (slot.leftPct / 100) * width + 1;
          const w = Math.max(4, (slot.widthPct / 100) * width - 2);
          const bottomY = hitY - (n.startMs - playheadMs) * pxPerMs;
          const topY = hitY - (n.endMs - playheadMs) * pxPerMs;
          const clampedTop = Math.max(-8, topY);
          const clampedBottom = Math.min(hitY + 4, bottomY);
          const barH = Math.max(8, clampedBottom - clampedTop);

          const isAtHitline = n.startMs <= playheadMs + 55 && n.endMs >= playheadMs - 45;
          const guide = follow.guideNotes.get(n.midi);
          const isCurrentTarget = Boolean(onlyMine && guide && Math.abs(n.startMs - playheadMs) < 90);

          ctx.save();
          ctx.globalAlpha = onlyMine ? (isAtHitline ? 1 : 0.92) : 0.24;

          if (isCurrentTarget || (onlyMine && isAtHitline)) {
            ctx.shadowColor = guide?.hit ? '#34D399' : n.color;
            ctx.shadowBlur = isCurrentTarget ? 14 : 8;
          }

          ctx.fillStyle = guide?.hit && isCurrentTarget ? '#34D399' : n.color;
          ctx.beginPath();
          ctx.roundRect(x, clampedTop, w, barH, 4);
          ctx.fill();

          // Subtle top sheen
          if (onlyMine && barH >= 12) {
            ctx.fillStyle = 'rgba(255, 255, 255, 0.22)';
            ctx.beginPath();
            ctx.roundRect(x + 1, clampedTop + 1, Math.max(2, w - 2), Math.min(4, barH * 0.25), 2);
            ctx.fill();
          }

          // Folded octave indicator
          if (onlyMine && n.folded) {
            ctx.strokeStyle = '#EDE7D9';
            ctx.lineWidth = 1.5;
            ctx.stroke();
          }

          ctx.restore();

          // Optional Note Name / Key Hint text inside bar
          if (onlyMine && (st.showNoteNames || st.showKeyHints) && barH >= 16 && w >= 12) {
            const labelText =
              st.showKeyHints && n.keyHint
                ? st.showNoteNames
                  ? `${n.keyHint}`
                  : n.keyHint
                : st.showNoteNames
                  ? n.label
                  : '';
            if (labelText) {
              ctx.fillStyle = '#090D16';
              ctx.font = `700 ${w >= 20 ? 10 : 8}px "Noto Sans TC", system-ui, sans-serif`;
              ctx.textAlign = 'center';
              ctx.textBaseline = 'bottom';
              ctx.fillText(labelText, x + w / 2, clampedBottom - 2, w - 2);
            }
          }
        }
      };

      drawNoteList(false);
      drawNoteList(true);

      // 6. Glowing Hitline
      ctx.strokeStyle = 'rgba(231, 203, 130, 0.78)';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(0, hitY);
      ctx.lineTo(width, hitY);
      ctx.stroke();

      // 7. Inline Mini Key Guide Strip (when sidebars are open and canvas width != bottom VirtualKeyboard)
      if (showMiniGuide) {
        const y0 = hitY + 2;
        const stripH = height - y0;

        // White mini keys
        for (const whiteNote of st.layout.whiteKeys) {
          const slot = st.layout.byNote.get(whiteNote);
          if (!slot) continue;
          const x = (slot.leftPct / 100) * width;
          const w = (slot.widthPct / 100) * width;
          const guide = follow.guideNotes.get(whiteNote);
          const fb = follow.feedbackNotes.get(whiteNote);
          const held = st.activeNotes.get(whiteNote);

          let fill = '#D8D2C5';
          if (fb === 'wrong') fill = '#F87171';
          else if (fb === 'hit' || guide?.hit) fill = '#34D399';
          else if (guide) fill = guide.color;
          else if (held && held.length > 0) fill = held[held.length - 1];
          else if (st.ffxivRangeMode && (whiteNote < FFXIV_MIN_NOTE || whiteNote > FFXIV_MAX_NOTE)) {
            fill = '#1C2233';
          }

          ctx.fillStyle = fill;
          ctx.fillRect(x + 0.5, y0, Math.max(1, w - 1), stripH);
        }

        // Black mini keys
        for (const bk of st.layout.blackKeys) {
          const x = (bk.leftPct / 100) * width;
          const w = (bk.widthPct / 100) * width;
          const guide = follow.guideNotes.get(bk.note);
          const fb = follow.feedbackNotes.get(bk.note);
          const held = st.activeNotes.get(bk.note);

          let fill = '#141B2D';
          if (fb === 'wrong') fill = '#EF4444';
          else if (fb === 'hit' || guide?.hit) fill = '#10B981';
          else if (guide) fill = guide.color;
          else if (held && held.length > 0) fill = held[held.length - 1];

          ctx.fillStyle = fill;
          ctx.fillRect(x, y0, w, stripH * 0.62);
        }
      }

      ctx.restore();
      rafId = requestAnimationFrame(draw);
    };

    rafId = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(rafId);
  }, []);

  const handleScroll = () => {
    if (syncingScrollRef.current || !scrollRef.current) return;
    onScrollHorizontal?.(scrollRef.current.scrollLeft);
  };

  return (
    <div
      ref={scrollRef}
      onScroll={handleScroll}
      className={`relative h-full w-full overflow-x-auto overflow-y-hidden bg-[#090D16] ${
        focusMode ? 'px-2' : ''
      }`}
    >
      <div
        className="relative mx-auto h-full"
        style={{ minWidth: focusMode ? `${layout.minWidthPx}px` : '100%' }}
      >
        <canvas ref={canvasRef} className="block h-full w-full" />
      </div>
    </div>
  );
}
