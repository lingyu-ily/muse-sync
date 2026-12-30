import { useMemo, useState } from 'react';
import {
  FFXIV_INSTRUMENTS,
  INSTRUMENT_CATEGORIES,
  type FfxivInstrumentId,
  type InstrumentCategoryId,
} from '@muse-sync/shared';
import { Music, Search } from 'lucide-react';

interface InstrumentPickerProps {
  selected: FfxivInstrumentId;
  disabled?: boolean;
  onSelect: (id: FfxivInstrumentId) => void;
}

export function InstrumentPicker({ selected, disabled, onSelect }: InstrumentPickerProps) {
  const [activeCategory, setActiveCategory] = useState<InstrumentCategoryId | 'all'>('all');
  const [query, setQuery] = useState('');

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return FFXIV_INSTRUMENTS.filter((inst) => {
      if (activeCategory !== 'all' && inst.category !== activeCategory) return false;
      if (!q) return true;
      return inst.nameZh.toLowerCase().includes(q) || inst.nameEn.toLowerCase().includes(q);
    });
  }, [activeCategory, query]);

  return (
    <section className="flex flex-col border-b border-eorzea-border/80 pb-3">
      <div className="flex items-center justify-between gap-2 px-3 pt-3 pb-2">
        <h2 className="flex shrink-0 items-center gap-1.5 whitespace-nowrap text-sm font-semibold text-eorzea-ivory">
          <Music className="h-4 w-4 text-eorzea-gold" />
          FFXIV 樂器 (28)
        </h2>
        <div className="relative min-w-0 flex-1 max-w-[136px]">
          <Search className="pointer-events-none absolute left-2 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-eorzea-muted" />
          <input
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="搜尋樂器..."
            className="w-full rounded border border-eorzea-border bg-eorzea-bg/80 py-1 pl-7 pr-2 text-xs text-eorzea-ivory placeholder:text-eorzea-muted/70 focus:border-eorzea-gold focus:outline-none"
          />
        </div>
      </div>

      {/* Category segmented filter */}
      <div className="flex flex-wrap gap-1 px-3 pb-2" role="tablist" aria-label="樂器分類">
        <button
          type="button"
          role="tab"
          aria-selected={activeCategory === 'all'}
          onClick={() => setActiveCategory('all')}
          className={`rounded px-2 py-1 text-xs font-medium transition-colors duration-150 ${
            activeCategory === 'all'
              ? 'bg-eorzea-gold/20 text-eorzea-goldBright ring-1 ring-eorzea-gold/60'
              : 'text-eorzea-muted hover:bg-eorzea-elevated hover:text-eorzea-ivory'
          }`}
        >
          全部
        </button>
        {INSTRUMENT_CATEGORIES.map((cat) => (
          <button
            key={cat.id}
            type="button"
            role="tab"
            aria-selected={activeCategory === cat.id}
            onClick={() => setActiveCategory(cat.id)}
            className={`rounded px-2 py-1 text-xs font-medium transition-colors duration-150 ${
              activeCategory === cat.id
                ? 'bg-eorzea-gold/20 text-eorzea-goldBright ring-1 ring-eorzea-gold/60'
                : 'text-eorzea-muted hover:bg-eorzea-elevated hover:text-eorzea-ivory'
            }`}
          >
            {cat.nameZh}
          </button>
        ))}
      </div>

      {/* Instrument list */}
      <div className="grid max-h-60 grid-cols-2 gap-1.5 overflow-y-auto px-3 pr-2">
        {filtered.map((inst) => {
          const isSelected = inst.id === selected;
          return (
            <button
              key={inst.id}
              type="button"
              disabled={disabled}
              onClick={() => onSelect(inst.id)}
              className={`group flex flex-col items-start rounded border px-2.5 py-1.5 text-left transition-colors duration-150 disabled:cursor-not-allowed disabled:opacity-50 ${
                isSelected
                  ? 'border-eorzea-gold bg-eorzea-gold/15 text-eorzea-goldBright'
                  : 'border-eorzea-border/60 bg-eorzea-bg/40 text-eorzea-ivory hover:border-eorzea-goldDim hover:bg-eorzea-elevated/70'
              }`}
            >
              <span className="w-full truncate text-xs font-medium">{inst.nameZh}</span>
              <span className="w-full truncate text-[11px] text-eorzea-muted">{inst.nameEn}</span>
            </button>
          );
        })}
        {filtered.length === 0 && (
          <p className="col-span-2 py-4 text-center text-xs text-eorzea-muted">找不到符合的樂器</p>
        )}
      </div>
    </section>
  );
}
