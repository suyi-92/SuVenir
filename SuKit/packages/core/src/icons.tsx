import React from 'react';
export type IconName = 'grid' | 'layers' | 'layout' | 'columns' | 'rows' | 'grip' | 'settings' | 'search' | 'plus' | 'arrow' | 'arrow-down' | 'pause' | 'chevron' | 'check' | 'close' | 'sun' | 'moon' | 'monitor' | 'folder' | 'file' | 'clock' | 'code' | 'trash' | 'save' | 'refresh' | 'copy' | 'download' | 'info' | 'link' | 'sliders' | 'more';
const paths: Record<IconName, React.ReactNode> = {
  more: <><circle cx="5" cy="12" r=".8"/><circle cx="12" cy="12" r=".8"/><circle cx="19" cy="12" r=".8"/></>,
  grid: <><rect x="3.5" y="3.5" width="6" height="6" rx="1.4"/><rect x="14.5" y="3.5" width="6" height="6" rx="1.4"/><rect x="3.5" y="14.5" width="6" height="6" rx="1.4"/><rect x="14.5" y="14.5" width="6" height="6" rx="1.4"/></>,
  layers: <><path d="m12 3 9 5-9 5-9-5 9-5Z"/><path d="m3 12 9 5 9-5M3 16l9 5 9-5"/></>,
  layout: <><rect x="3" y="4" width="18" height="16" rx="2"/><path d="M8 4v16M8 9h13"/></>,
  columns: <><rect x="3" y="3" width="18" height="18" rx="2"/><path d="M12 3v18"/></>,
  rows: <><rect x="3" y="3" width="18" height="18" rx="2"/><path d="M3 12h18"/></>,
  grip: <><circle cx="6" cy="9" r=".8"/><circle cx="12" cy="9" r=".8"/><circle cx="18" cy="9" r=".8"/><circle cx="6" cy="15" r=".8"/><circle cx="12" cy="15" r=".8"/><circle cx="18" cy="15" r=".8"/></>,
  settings: <><path d="M9.378 5.510L10.283 3.165L13.717 3.165L14.622 5.510A7 7 0 0 1 16.310 6.484L18.792 6.095L20.510 9.070L18.932 11.026A7 7 0 0 1 18.932 12.974L20.510 14.930L18.792 17.905L16.310 17.516A7 7 0 0 1 14.622 18.490L13.717 20.835L10.283 20.835L9.378 18.490A7 7 0 0 1 7.690 17.516L5.208 17.905L3.490 14.930L5.068 12.974A7 7 0 0 1 5.068 11.026L3.490 9.070L5.208 6.095L7.690 6.484A7 7 0 0 1 9.378 5.510Z"/><circle cx="12" cy="12" r="3"/></>,
  search: <><circle cx="10.5" cy="10.5" r="6.5"/><path d="m16 16 5 5"/></>,
  plus: <path d="M12 5v14M5 12h14"/>, arrow: <path d="M4 12h16m-6-6 6 6-6 6"/>,
  'arrow-down': <path d="M12 4v16m-6-6 6 6 6-6"/>,
  pause: <><path d="M8 5v14M16 5v14"/></>,
  chevron: <path d="m9 5 7 7-7 7"/>, check: <path d="m5 12 4 4L19 6"/>,
  close: <path d="m6 6 12 12M6 18 18 6"/>,
  sun: <><circle cx="12" cy="12" r="4"/><path d="M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1 1m12 12 1 1M5 19l1-1M18 6l1-1"/></>,
  moon: <path d="M20 15a9 9 0 0 1-11-11 9 9 0 1 0 11 11Z"/>,
  monitor: <><rect x="3" y="4" width="18" height="13" rx="2"/><path d="M12 17v4M8 21h8"/></>,
  folder: <path d="M3 8V5a1 1 0 0 1 1-1h5l2 3h9a1 1 0 0 1 1 1v11a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V8Z"/>,
  file: <><path d="M14 3H5v18h14V8l-5-5Z"/><path d="M14 3v5h5M8 12h8m-8 4h6"/></>,
  clock: <><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/></>,
  code: <path d="m8 7-5 5 5 5m8-10 5 5-5 5M14 4l-4 16"/>,
  trash: <><path d="M3 6h18M9 6V3h6v3M6 6l1 15h10l1-15M10 10v7m4-7v7"/></>,
  save: <><path d="M4 3h14l3 3v15H3V3h1Z"/><path d="M7 3v6h10V3M7 21v-8h10v8"/></>,
  refresh: <><path d="M20 8a8 8 0 0 0-14-3L3 8m0-5v5h5M4 16a8 8 0 0 0 14 3l3-3m0 5v-5h-5"/></>,
  copy: <><rect x="8" y="8" width="12" height="13" rx="2"/><path d="M15 8V3H3v13h5"/></>,
  download: <><path d="M12 3v12m-5-5 5 5 5-5M4 16v5h16v-5"/></>,
  info: <><circle cx="12" cy="12" r="9"/><path d="M12 11v6m0-10v1"/></>,
  link: <><path d="m10 14 4-4M8 16l-1 1a4 4 0 0 1-6-6l4-4a4 4 0 0 1 6 0M16 8l1-1a4 4 0 0 1 6 6l-4 4a4 4 0 0 1-6 0" transform="translate(0 -1)"/></>,
  sliders: <><path d="M5 3v18M12 3v18M19 3v18"/><path d="M2 8h6m1 8h6m1-10h6"/></>,
};
export function Icon({name, size=18}: {name: IconName; size?: 14|16|18|20|24|32}) {
 return <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.55" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">{paths[name]}</svg>;
}
