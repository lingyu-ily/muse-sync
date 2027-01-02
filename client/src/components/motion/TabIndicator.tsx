import { m } from 'motion/react';
import { SPRING_TAB } from '../../motion/presets.js';

interface TabIndicatorProps {
  layoutId: string;
  className?: string;
}

export function TabIndicator({
  layoutId,
  className = 'bg-eorzea-gold',
}: TabIndicatorProps) {
  return (
    <m.span
      layoutId={layoutId}
      transition={SPRING_TAB}
      aria-hidden="true"
      className={`pointer-events-none absolute right-0 bottom-0 left-0 h-0.5 ${className}`}
    />
  );
}
