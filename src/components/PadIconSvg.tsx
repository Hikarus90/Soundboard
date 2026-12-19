import {
  Bell,
  Flame,
  Hand,
  Laugh,
  Mic,
  Music,
  Radio,
  Star,
  Volume2,
  Zap,
} from 'lucide-react';
import type { PadIcon } from '../types/soundboard';

export function PadIconSvg({
  icon,
  className = 'w-5 h-5',
}: {
  icon: PadIcon;
  className?: string;
}) {
  switch (icon) {
    case 'zap':
      return <Zap className={className} />;
    case 'bell':
      return <Bell className={className} />;
    case 'mic':
      return <Mic className={className} />;
    case 'music':
      return <Music className={className} />;
    case 'flame':
      return <Flame className={className} />;
    case 'laugh':
      return <Laugh className={className} />;
    case 'clap':
      return <Hand className={className} />;
    case 'star':
      return <Star className={className} />;
    case 'radio':
      return <Radio className={className} />;
    case 'volume':
    default:
      return <Volume2 className={className} />;
  }
}
