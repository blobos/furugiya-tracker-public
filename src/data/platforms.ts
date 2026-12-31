import { PlatformConfig, PlatformType } from '../types';

/**
 * One distinct hue per enabled platform — compact-card initials and grid/row badges read
 * `badgeBg` / `badgeBorder` / `badgeText`:
 *
 *   rakuten red-500   mercari blue-500   vector_park green-500
 *   bazzstore purple-500   trefac yellow-400   kindal gray-300
 *
 * Separation is perceptual distance (OKLab), not raw saturation: blue vs purple is the
 * tightest pair at 0.186 (violet-500 would close it to 0.137). The -500 steps are each hue's
 * most saturated shade that still clears 4.5:1 on the dark badge; yellow peaks one step
 * lighter. Parked platforms keep their old hue -- they never reach the feed.
 */

export const PLATFORM_CONFIGS: Record<PlatformType, PlatformConfig> = {
  mercari: {
    id: 'mercari',
    name: 'Mercari Japan',
    shortName: 'Mercari',
    initial: 'M',
    color: '#3b82f6',
    badgeBg: 'bg-blue-500/10',
    badgeBorder: 'border-blue-500/30',
    badgeText: 'text-blue-500',
    iconName: 'ShoppingBag'
  },
  rakuten: {
    id: 'rakuten',
    name: 'Rakuten (Used)',
    shortName: 'Rakuten',
    initial: 'R',
    color: '#ef4444',
    badgeBg: 'bg-red-500/10',
    badgeBorder: 'border-red-500/30',
    badgeText: 'text-red-500',
    iconName: 'Layers'
  },
  '2ndstreet': {
    id: '2ndstreet',
    name: '2nd Street Japan',
    shortName: '2nd Street',
    initial: '2',
    color: '#10b981',
    badgeBg: 'bg-emerald-500/10',
    badgeBorder: 'border-emerald-500/30',
    badgeText: 'text-emerald-400',
    iconName: 'Store'
  },
  ragtag: {
    id: 'ragtag',
    name: 'RAGTAG Tokyo',
    shortName: 'RAGTAG',
    initial: 'R',
    color: '#14b8a6',
    badgeBg: 'bg-teal-500/10',
    badgeBorder: 'border-teal-500/30',
    badgeText: 'text-teal-400',
    iconName: 'Sparkles'

  },
  kindal: {
    id: 'kindal',
    name: 'Kindal Archives',
    shortName: 'Kindal',
    initial: 'K',
    color: '#d1d5db',
    badgeBg: 'bg-gray-500/10',
    badgeBorder: 'border-gray-500/30',
    badgeText: 'text-gray-300',
    iconName: 'Tag'
  },
  trefac: {
    id: 'trefac',
    name: 'Trefac Style',
    shortName: 'Trefac',
    initial: 'T',
    color: '#facc15',
    badgeBg: 'bg-yellow-500/10',
    badgeBorder: 'border-yellow-500/30',
    badgeText: 'text-yellow-400',
    iconName: 'Compass'
  },
  vector_park: {
    id: 'vector_park',
    name: 'Vector Park',
    shortName: 'Vector Park',
    initial: 'V',
    color: '#22c55e',
    badgeBg: 'bg-green-500/10',
    badgeBorder: 'border-green-500/30',
    badgeText: 'text-green-500',
    iconName: 'Store'
  },
  bazzstore: {
    id: 'bazzstore',
    name: 'Bazzstore',
    shortName: 'Bazzstore',
    initial: 'B',
    color: '#a855f7',
    badgeBg: 'bg-purple-500/10',
    badgeBorder: 'border-purple-500/30',
    badgeText: 'text-purple-500',
    iconName: 'Tag'
  }
};
