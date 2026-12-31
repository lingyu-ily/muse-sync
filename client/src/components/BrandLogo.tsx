interface BrandLogoProps {
  size?: 'sm' | 'md' | 'lg';
  className?: string;
  decorative?: boolean;
}

const SIZE_CLASSES: Record<NonNullable<BrandLogoProps['size']>, string> = {
  sm: 'h-7 w-7 sm:h-8 sm:w-8',
  md: 'h-11 w-11 sm:h-12 sm:w-12',
  lg: 'h-16 w-16',
};

export function BrandLogo({
  size = 'md',
  className = '',
  decorative = true,
}: BrandLogoProps) {
  return (
    <picture className={`inline-flex shrink-0 select-none items-center justify-center ${className}`}>
      <source srcSet="/logo.webp" type="image/webp" />
      <img
        src="/logo.png"
        alt={decorative ? '' : 'Muse-Sync'}
        aria-hidden={decorative ? true : undefined}
        decoding="async"
        draggable={false}
        className={`${SIZE_CLASSES[size]} object-contain drop-shadow-[0_0_10px_rgba(93,217,232,0.22)] transition-transform duration-200 hover:scale-105`}
      />
    </picture>
  );
}
