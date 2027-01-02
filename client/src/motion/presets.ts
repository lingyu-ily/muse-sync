import type { Transition, Variants } from 'motion/react';

/**
 * Shared motion presets for Muse-Sync UI transitions & micro-interactions.
 * Tuned for a lively, crisp elastic feel (~5–8% gentle overshoot on enter,
 * fast 140–180ms settle on exit) that never impedes musical performance.
 */

export const SPRING_BOUNCY: Transition = {
  type: 'spring',
  stiffness: 420,
  damping: 24,
  mass: 0.85,
};

export const SPRING_TAB: Transition = {
  type: 'spring',
  stiffness: 460,
  damping: 28,
  mass: 0.8,
};

export const SPRING_SNAPPY: Transition = {
  type: 'spring',
  stiffness: 480,
  damping: 26,
  mass: 0.75,
};

export const EXIT_FAST: Transition = {
  duration: 0.16,
  ease: [0.4, 0, 1, 1],
};

export const PAGE_ENTER: Transition = {
  type: 'spring',
  stiffness: 380,
  damping: 28,
  mass: 0.85,
};

export const PAGE_EXIT: Transition = {
  duration: 0.15,
  ease: [0.4, 0, 1, 1],
};

export const COLLAPSE_ENTER: Transition = {
  type: 'spring',
  stiffness: 400,
  damping: 30,
  mass: 0.85,
};

export const COLLAPSE_EXIT: Transition = {
  duration: 0.17,
  ease: [0.4, 0, 1, 1],
};

export const backdropVariants: Variants = {
  hidden: { opacity: 0 },
  visible: {
    opacity: 1,
    transition: { duration: 0.18, ease: 'easeOut' },
  },
  exit: {
    opacity: 0,
    transition: { duration: 0.15, ease: 'easeIn' },
  },
};

export const modalPanelVariants: Variants = {
  hidden: { opacity: 0, scale: 0.94, y: 14 },
  visible: {
    opacity: 1,
    scale: 1,
    y: 0,
    transition: SPRING_BOUNCY,
  },
  exit: {
    opacity: 0,
    scale: 0.96,
    y: 8,
    transition: EXIT_FAST,
  },
};

export const toastVariants: Variants = {
  hidden: { opacity: 0, y: 18, scale: 0.94 },
  visible: {
    opacity: 1,
    y: 0,
    scale: 1,
    transition: SPRING_SNAPPY,
  },
  exit: {
    opacity: 0,
    y: 12,
    scale: 0.96,
    transition: EXIT_FAST,
  },
};

export const bannerVariants: Variants = {
  hidden: { opacity: 0, height: 0, y: -6 },
  visible: {
    opacity: 1,
    height: 'auto',
    y: 0,
    transition: COLLAPSE_ENTER,
  },
  exit: {
    opacity: 0,
    height: 0,
    y: -6,
    transition: COLLAPSE_EXIT,
  },
};

export const floatingBarVariants: Variants = {
  hidden: { opacity: 0, y: 20, scale: 0.96 },
  visible: {
    opacity: 1,
    y: 0,
    scale: 1,
    transition: SPRING_BOUNCY,
  },
  exit: {
    opacity: 0,
    y: 14,
    scale: 0.97,
    transition: EXIT_FAST,
  },
};

export const tabPanelVariants: Variants = {
  hidden: { opacity: 0, y: 6 },
  visible: {
    opacity: 1,
    y: 0,
    transition: {
      type: 'spring',
      stiffness: 440,
      damping: 30,
      mass: 0.8,
    },
  },
  exit: {
    opacity: 0,
    y: -4,
    transition: { duration: 0.13, ease: [0.4, 0, 1, 1] },
  },
};

export const pageVariants: Variants = {
  hidden: { opacity: 0, y: 10 },
  visible: {
    opacity: 1,
    y: 0,
    transition: PAGE_ENTER,
  },
  exit: {
    opacity: 0,
    y: -6,
    transition: PAGE_EXIT,
  },
};

export const staggerContainerVariants: Variants = {
  hidden: {},
  visible: {
    transition: {
      staggerChildren: 0.055,
      delayChildren: 0.02,
    },
  },
};

export const staggerItemVariants: Variants = {
  hidden: { opacity: 0, y: 14 },
  visible: {
    opacity: 1,
    y: 0,
    transition: SPRING_BOUNCY,
  },
};

export const chatMessageVariants: Variants = {
  hidden: { opacity: 0, y: 10, scale: 0.97 },
  visible: {
    opacity: 1,
    y: 0,
    scale: 1,
    transition: SPRING_SNAPPY,
  },
};
