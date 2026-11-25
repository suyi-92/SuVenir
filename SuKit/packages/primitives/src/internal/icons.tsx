import React from 'react';
import {
  ArrowDown,
  ArrowRight,
  Check,
  ChevronRight,
  Clock,
  Code2,
  Columns2,
  Copy,
  Download,
  FileText,
  Folder,
  GripVertical,
  Info,
  Layers,
  LayoutGrid,
  LayoutPanelLeft,
  Link2,
  Monitor,
  Moon,
  MoreHorizontal,
  Pause,
  Plus,
  RefreshCw,
  Rows2,
  Save,
  Search,
  Settings,
  SlidersHorizontal,
  Sun,
  Trash2,
  X,
  type LucideProps,
} from 'lucide-react';

export type IconName =
  | 'grid'
  | 'layers'
  | 'layout'
  | 'columns'
  | 'rows'
  | 'grip'
  | 'settings'
  | 'search'
  | 'plus'
  | 'arrow'
  | 'arrow-down'
  | 'pause'
  | 'chevron'
  | 'check'
  | 'close'
  | 'sun'
  | 'moon'
  | 'monitor'
  | 'folder'
  | 'file'
  | 'clock'
  | 'code'
  | 'trash'
  | 'save'
  | 'refresh'
  | 'copy'
  | 'download'
  | 'info'
  | 'link'
  | 'sliders'
  | 'more';

export type IconInput = React.ReactNode | IconName;

const LUCIDE_MAP: Record<IconName, React.ComponentType<LucideProps>> = {
  grid: LayoutGrid,
  layers: Layers,
  layout: LayoutPanelLeft,
  columns: Columns2,
  rows: Rows2,
  grip: GripVertical,
  settings: Settings,
  search: Search,
  plus: Plus,
  arrow: ArrowRight,
  'arrow-down': ArrowDown,
  pause: Pause,
  chevron: ChevronRight,
  check: Check,
  close: X,
  sun: Sun,
  moon: Moon,
  monitor: Monitor,
  folder: Folder,
  file: FileText,
  clock: Clock,
  code: Code2,
  trash: Trash2,
  save: Save,
  refresh: RefreshCw,
  copy: Copy,
  download: Download,
  info: Info,
  link: Link2,
  sliders: SlidersHorizontal,
  more: MoreHorizontal,
};

export function Icon({ name, size = 16 }: { name: IconName; size?: number }) {
  const Comp = LUCIDE_MAP[name];
  return Comp ? <Comp size={size} strokeWidth={1.75} aria-hidden="true" focusable="false" /> : null;
}

export function renderIcon(icon: IconInput | undefined, size = 15): React.ReactNode {
  if (icon == null || icon === false) return null;
  if (typeof icon === 'string' && Object.prototype.hasOwnProperty.call(LUCIDE_MAP, icon)) {
    const Comp = LUCIDE_MAP[icon as IconName];
    return <Comp size={size} strokeWidth={1.75} aria-hidden="true" focusable="false" />;
  }
  return icon;
}
