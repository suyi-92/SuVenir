// Explicit official-input support: an arbitrary older or future archive must not
// silently be treated as the latest source merely because it is not 0.3.0.
export function fixedReleaseLibraryBrand(version) {
  if (['0.2.0', '0.3.0', '0.4.0'].includes(version)) return 'Mono UI';
  if (['0.4.1', '0.4.2', '0.4.3', '0.4.4', '0.4.5', '0.4.6', '0.4.7', '0.4.8', '0.4.9', '0.4.10', '0.4.11', '0.4.12', '0.4.13', '0.4.14', '0.4.15', '0.4.16', '0.4.17', '0.4.18', '0.4.19', '0.4.20', '0.4.21', '0.4.22', '0.4.23', '0.4.24', '0.4.25', '0.4.26', '0.4.27', '0.4.28', '0.4.29', '0.4.30'].includes(version)) return 'SuKit';
  throw new Error(`Unsupported fixed release brand for version ${JSON.stringify(version)}. Expected a supported exact release from 0.2.0 through 0.4.30.`);
}

export function packageCapabilities({suppliedArchive, version}) {
  if (!suppliedArchive) return {
    capabilityScope: 'synthetic-current-source-through-round9',
    panelFillCapabilities: true, workbenchSizingCapabilities: true, modelessDialogCapabilities: true, inlineCheckboxCapabilities: true, logToneCapabilities: true,
    inputModalityCapabilities: true, formFocusCapabilities: true, defaultDialogDragCapabilities: true, dialogActivationCapabilities: true, selectLongValueCapabilities: true, dialogDismissCapabilities: true, dialogContainerFocus: true,
    round7Capabilities: true, round8Capabilities: true, round9Capabilities: true,
    consistencyCapabilities: true, compactLogCapabilities: true, logToolbarCapabilities: true, stablePathBusyCapabilities: true,
  };
  if (version === '0.3.0') return {
    capabilityScope: 'fixed-0.3.0-through-round6',
    round7Capabilities: false, round8Capabilities: false, round9Capabilities: false,
    consistencyCapabilities: false, compactLogCapabilities: false,
  };
  if (version === '0.4.0') return {
    capabilityScope: 'fixed-0.4.0-through-round9',
    round7Capabilities: true, round8Capabilities: true, round9Capabilities: true,
    consistencyCapabilities: false, compactLogCapabilities: false,
  };
  if (version === '0.4.1') return {
    capabilityScope: 'fixed-0.4.1-through-round9-and-consistency',
    round7Capabilities: true, round8Capabilities: true, round9Capabilities: true,
    consistencyCapabilities: true, compactLogCapabilities: false,
  };
  if (version === '0.4.2') return {
    capabilityScope: 'fixed-0.4.2-through-round9-and-path-field-refinements',
    round7Capabilities: true, round8Capabilities: true, round9Capabilities: true,
    consistencyCapabilities: true, compactLogCapabilities: false,
  };
  if (version === '0.4.3') return {
    capabilityScope: 'fixed-0.4.3-through-round9-and-scroll-hover',
    round7Capabilities: true, round8Capabilities: true, round9Capabilities: true,
    consistencyCapabilities: true, compactLogCapabilities: false,
  };
  if (version === '0.4.4') return {
    capabilityScope: 'fixed-0.4.4-through-round9-and-scroll-track-hover',
    round7Capabilities: true, round8Capabilities: true, round9Capabilities: true,
    consistencyCapabilities: true, compactLogCapabilities: false,
  };
  if (version === '0.4.5') return {
    capabilityScope: 'fixed-0.4.5-through-round9-and-compact-logs',
    round7Capabilities: true, round8Capabilities: true, round9Capabilities: true,
    consistencyCapabilities: true, compactLogCapabilities: true,
  };
  if (version === '0.4.6') return {
    capabilityScope: 'fixed-0.4.6-through-round9-and-log-toolbar',
    round7Capabilities: true, round8Capabilities: true, round9Capabilities: true,
    consistencyCapabilities: true, compactLogCapabilities: true, logToolbarCapabilities: true,
  };
  if (version === '0.4.7') return {
    capabilityScope: 'fixed-0.4.7-through-round9-and-stable-path-busy',
    round7Capabilities: true, round8Capabilities: true, round9Capabilities: true,
    consistencyCapabilities: true, compactLogCapabilities: true, logToolbarCapabilities: true, stablePathBusyCapabilities: true,
  };
  if (version === '0.4.8') return {
    capabilityScope: 'fixed-0.4.8-through-round9-and-notice-icon-alignment',
    round7Capabilities: true, round8Capabilities: true, round9Capabilities: true,
    consistencyCapabilities: true, compactLogCapabilities: true, logToolbarCapabilities: true, stablePathBusyCapabilities: true,
  };
  if (version === '0.4.9') return {
    capabilityScope: 'fixed-0.4.9-through-round9-and-panel-fill',
    round7Capabilities: true, round8Capabilities: true, round9Capabilities: true,
    consistencyCapabilities: true, compactLogCapabilities: true, logToolbarCapabilities: true, stablePathBusyCapabilities: true, panelFillCapabilities: true,
  };
  if (version === '0.4.10' || version === '0.4.11') return {
    capabilityScope: `fixed-${version}-through-round9-and-workbench-sizing`,
    round7Capabilities: true, round8Capabilities: true, round9Capabilities: true,
    consistencyCapabilities: true, compactLogCapabilities: true, logToolbarCapabilities: true, stablePathBusyCapabilities: true, panelFillCapabilities: true, workbenchSizingCapabilities: true,
  };
  if (version === '0.4.30') return {
    ...packageCapabilities({suppliedArchive: true, version: '0.4.29'}),
    capabilityScope: 'fixed-0.4.30-through-round9-and-pointer-focus-retention',
  };
  if (version === '0.4.29') return {
    ...packageCapabilities({suppliedArchive: true, version: '0.4.28'}),
    capabilityScope: 'fixed-0.4.29-through-round9-and-sukit-core-identity',
  };
  if (['0.4.25', '0.4.26', '0.4.27', '0.4.28'].includes(version)) return {
    ...packageCapabilities({suppliedArchive: true, version: '0.4.24'}),
    capabilityScope: `fixed-${version}-through-round9-and-dialog-container-focus`, dialogContainerFocus: true,
  };
  if (version === '0.4.24') return {
    ...packageCapabilities({suppliedArchive: true, version: '0.4.23'}),
    capabilityScope: 'fixed-0.4.24-through-round9-and-local-reduced-motion',
  };
  if (version === '0.4.23') return {
    ...packageCapabilities({suppliedArchive: true, version: '0.4.22'}),
    capabilityScope: 'fixed-0.4.23-through-round9-and-dialog-dismiss', dialogDismissCapabilities: true,
  };
  if (version === '0.4.22') return {
    ...packageCapabilities({suppliedArchive: true, version: '0.4.21'}),
    capabilityScope: 'fixed-0.4.22-through-round9-and-select-long-value', selectLongValueCapabilities: true,
  };
  if (version === '0.4.21') return {
    ...packageCapabilities({suppliedArchive: true, version: '0.4.20'}),
    capabilityScope: 'fixed-0.4.21-through-round9-and-dialog-activation', dialogActivationCapabilities: true,
  };
  if (version === '0.4.20') return {
    ...packageCapabilities({suppliedArchive: true, version: '0.4.19'}),
    capabilityScope: 'fixed-0.4.20-through-round9-and-grip-icon',
  };
  if (version === '0.4.19') return {
    ...packageCapabilities({suppliedArchive: true, version: '0.4.18'}),
    capabilityScope: 'fixed-0.4.19-through-round9-and-split-icons',
  };
  if (version === '0.4.18') return {
    ...packageCapabilities({suppliedArchive: true, version: '0.4.17'}),
    capabilityScope: 'fixed-0.4.18-through-round9-and-dialog-arrow-cursor',
  };
  if (version === '0.4.17') return {
    ...packageCapabilities({suppliedArchive: true, version: '0.4.16'}),
    capabilityScope: 'fixed-0.4.17-through-round9-and-default-dialog-drag', defaultDialogDragCapabilities: true,
  };
  if (version === '0.4.16') return {
    ...packageCapabilities({suppliedArchive: true, version: '0.4.15'}),
    capabilityScope: 'fixed-0.4.16-through-round9-and-form-focus', formFocusCapabilities: true,
  };
  if (version === '0.4.15') return {
    ...packageCapabilities({suppliedArchive: true, version: '0.4.14'}),
    capabilityScope: 'fixed-0.4.15-through-round9-and-input-modality', inputModalityCapabilities: true,
  };
  if (version === '0.4.14') return {
    ...packageCapabilities({suppliedArchive:true,version:'0.4.13'}),
    capabilityScope:'fixed-0.4.14-through-round9-and-log-tones',logToneCapabilities:true,
  };
  if (version === '0.4.13') return {
    capabilityScope: 'fixed-0.4.13-through-round9-and-inline-checkbox',
    round7Capabilities:true,round8Capabilities:true,round9Capabilities:true,consistencyCapabilities:true,compactLogCapabilities:true,logToolbarCapabilities:true,stablePathBusyCapabilities:true,panelFillCapabilities:true,workbenchSizingCapabilities:true,modelessDialogCapabilities:true,inlineCheckboxCapabilities:true,
  };
  if (version === '0.4.12') return {
    capabilityScope: 'fixed-0.4.12-through-round9-and-modeless-dialog',
    round7Capabilities: true, round8Capabilities: true, round9Capabilities: true,
    consistencyCapabilities: true, compactLogCapabilities: true, logToolbarCapabilities: true, stablePathBusyCapabilities: true, panelFillCapabilities: true, workbenchSizingCapabilities: true, modelessDialogCapabilities: true,
  };
  throw new Error(`Unsupported supplied archive version ${JSON.stringify(version)}. This consumer supports exact fixed releases 0.3.0 through 0.4.30 with their original capabilities, or the no-argument current-source synthetic check.`);
}
