import type { ReactNode } from 'react';
import { AnimatePresence, m } from 'motion/react';
import { backdropVariants, modalPanelVariants } from '../../motion/presets.js';

interface AnimatedModalProps {
  open: boolean;
  onBackdropClick?: () => void;
  backdropClassName?: string;
  panelClassName: string;
  role?: 'dialog' | 'alertdialog';
  ariaModal?: boolean;
  ariaLabel?: string;
  ariaLabelledBy?: string;
  children: ReactNode;
}

export function AnimatedModal({
  open,
  onBackdropClick,
  backdropClassName = 'fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-sm',
  panelClassName,
  role = 'dialog',
  ariaModal = true,
  ariaLabel,
  ariaLabelledBy,
  children,
}: AnimatedModalProps) {
  return (
    <AnimatePresence>
      {open && (
        <m.div
          variants={backdropVariants}
          initial="hidden"
          animate="visible"
          exit="exit"
          className={backdropClassName}
          onClick={(e) => {
            if (onBackdropClick && e.target === e.currentTarget) {
              onBackdropClick();
            }
          }}
        >
          <m.div
            variants={modalPanelVariants}
            role={role}
            aria-modal={ariaModal}
            aria-label={ariaLabel}
            aria-labelledby={ariaLabelledBy}
            className={panelClassName}
          >
            {children}
          </m.div>
        </m.div>
      )}
    </AnimatePresence>
  );
}
