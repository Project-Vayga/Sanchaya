import { useEffect, useState } from 'react';

export interface DevicePostureInfo {
  width: number;
  height: number;
  isWideSpread: boolean;
  isDualSegment: boolean;
  postureLabel: string;
}

export function useDevicePosture(): DevicePostureInfo {
  const read = (): DevicePostureInfo => {
    const width = typeof window !== 'undefined' ? window.innerWidth : 390;
    const height = typeof window !== 'undefined' ? window.innerHeight : 844;
    const hasSegments =
      typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(horizontal-viewport-segments: 2)').matches;

    const isWideSpread = hasSegments || width >= 760;
    const postureLabel = hasSegments
      ? 'Foldable 2-Leaf'
      : width >= 980
      ? 'Tablet Landscape'
      : width >= 760
      ? 'Unfolded / Tablet'
      : 'Compact Leaf';

    return { width, height, isWideSpread, isDualSegment: hasSegments, postureLabel };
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
