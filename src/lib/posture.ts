import { useEffect, useState } from 'react';

export interface DevicePostureInfo {
  width: number;
  height: number;
  aspectRatio: number;
  isLandscapeTablet: boolean;
  isWideSpread: boolean;
  deviceProfile: 'compact' | 'fold-unfolded' | 'tablet-portrait' | 'tablet-landscape';
  postureLabel: string;
}

export function useDevicePosture(): DevicePostureInfo {
  const read = (): DevicePostureInfo => {
    const width = typeof window !== 'undefined' ? window.innerWidth : 390;
    const height = typeof window !== 'undefined' ? window.innerHeight : 844;
    const aspectRatio = width / Math.max(height, 1);

    // Pixel Fold unfolded (~square 0.85-1.22): Single-page
    // iPad Portrait (tall < 0.85): Single-page
    // iPad Landscape / desktop wide (width >= 900 && ratio >= 1.25): 2-page duplex spread
    const isLandscapeTablet = width >= 900 && aspectRatio >= 1.25;
    const isFoldUnfolded = width >= 620 && width < 960 && aspectRatio >= 0.82 && aspectRatio < 1.25;
    const isTabletPortrait = width >= 620 && aspectRatio < 0.82;

    const deviceProfile: DevicePostureInfo['deviceProfile'] = isLandscapeTablet
      ? 'tablet-landscape'
      : isFoldUnfolded
      ? 'fold-unfolded'
      : isTabletPortrait
      ? 'tablet-portrait'
      : 'compact';

    const postureLabel = isLandscapeTablet
      ? 'iPad / Landscape (2-Page)'
      : isFoldUnfolded
      ? 'Fold Unfolded (1-Page)'
      : isTabletPortrait
      ? 'Tablet Portrait (1-Page)'
      : 'Compact Leaf (1-Page)';

    return {
      width,
      height,
      aspectRatio,
      isLandscapeTablet,
      isWideSpread: isLandscapeTablet,
      deviceProfile,
      postureLabel,
    };
  };

  const [info, setInfo] = useState<DevicePostureInfo>(read);

  useEffect(() => {
    const onResize = () => setInfo(read());
    window.addEventListener('resize', onResize);
    window.addEventListener('orientationchange', onResize);
    return () => {
      window.removeEventListener('resize', onResize);
      window.removeEventListener('orientationchange', onResize);
    };
  }, []);

  return info;
}
