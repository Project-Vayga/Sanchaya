import React from 'react';

interface BrandMarkProps {
  size?: number;
}

export const BrandMark: React.FC<BrandMarkProps> = ({ size = 26 }) => (
  <svg width={size} height={size} viewBox="0 0 64 64" fill="none" aria-hidden="true">
    <path d="M23 39C14 34 12 21 20 14C28 7 39 9 43 16" stroke="#D89B32" strokeWidth="2.8" strokeLinecap="round" />
    <path d="M26 21C32 16 42 18 45 26C47 32 44 38 39 40" stroke="#D89B32" strokeWidth="2.2" strokeLinecap="round" />
    <path
      d="M32 45C27.5 39.5 26.5 34.5 29.5 29.5C31.2 26.7 32.1 24.4 32 21.5C35.2 25.5 37.2 29.6 36.8 34.8C36.5 38.7 34.3 41.8 32 45Z"
      fill="#D8522B"
    />
    <path
      d="M31.6 42.5C30.3 38.2 31.2 34.8 33 31.8C33.8 30.3 34 28.6 33.4 27C34.9 29.5 34.8 32.2 33.2 35.3C32 37.6 31.6 39.9 31.6 42.5Z"
      fill="#F4B942"
    />
    <path
      d="M12 48.5C19 44.5 26.5 45.8 32 51C37.5 45.8 45 44.5 52 48.5L55 52.5C47 48.5 38.5 49.5 32 55.5C25.5 49.5 17 48.5 9 52.5L12 48.5Z"
      fill="currentColor"
    />
    <path d="M15.5 44.8C21.5 41.8 27.2 43.2 31.4 48.2C26.5 44.8 21 44.2 14.5 46.8L15.5 44.8Z" fill="#D89B32" />
    <path d="M48.5 44.8C42.5 41.8 36.8 43.2 32.6 48.2C37.5 44.8 43 44.2 49.5 46.8L48.5 44.8Z" fill="#D89B32" />
  </svg>
);
