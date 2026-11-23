import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {root, hash, writeJson} from '../scripts/lib.mjs';
import {parseReleaseUpgradeArgs, resolveReleaseUpgradeInput} from '../scripts/release-upgrade-input.mjs';
import {fixedReleaseLibraryBrand, packageCapabilities} from '../scripts/package-capabilities.mjs';

test('historical release CLI preserves default and accepts one explicit --from archive', () => {
  assert.deepEqual(parseReleaseUpgradeArgs(['new.tgz']), {archive: 'new.tgz', from: undefined});
  assert.deepEqual(parseReleaseUpgradeArgs(['new.tgz', '--from', 'old.tgz']), {archive: 'new.tgz', from: 'old.tgz'});
  assert.deepEqual(parseReleaseUpgradeArgs(['--from', 'old.tgz', 'new.tgz']), {archive: 'new.tgz', from: 'old.tgz'});
  for (const args of [[], ['--from', 'old.tgz'], ['new.tgz', '--from'], ['new.tgz', '--from', '--other'], ['new.tgz', '--other'], ['new.tgz', 'extra.tgz'], ['new.tgz', '--from', 'old.tgz', '--from', 'old.tgz']]) {
    assert.throws(() => parseReleaseUpgradeArgs(args), /Usage:/);
  }
});

test('historical inputs use verified old metadata, preserve 0.2.0 default, and reject invalid identities before writes', async t => {
  await fs.mkdir(path.join(root, '.local'), {recursive: true});
  const projectRoot = await fs.mkdtemp(path.join(root, '.local', 'release-input-test-'));
  t.after(() => fs.rm(projectRoot, {recursive: true, force: true}));
  const releases = path.join(projectRoot, 'releases');
  await fs.mkdir(releases);
  const archives = {};
  for (const [version, pkgName] of [['0.2.0', '@mono-ui/core'], ['0.3.0', '@mono-ui/core'], ['0.4.29', '@sukit/core']]) {
    const prefix = pkgName === '@sukit/core' ? 'sukit-core' : 'mono-ui-core';
    const file = path.join(releases, `${prefix}-${version}.tgz`);
    await fs.writeFile(file, `Identity-only fixture ${version}; not an installable package.\n`);
    await writeJson(file + '.json', {name: pkgName, version, sha256: await hash(file)});
    archives[version] = file;
  }
  const before = await fs.readdir(projectRoot);
  const defaults = await resolveReleaseUpgradeInput({projectRoot, archive: archives['0.4.29']});
  assert.equal(defaults.oldMeta.version, '0.2.0');
  assert.equal(defaults.oldMeta.name, '@mono-ui/core');
  assert.equal(defaults.newMeta.name, '@sukit/core');
  const explicit = await resolveReleaseUpgradeInput({projectRoot, archive: archives['0.4.29'], from: archives['0.3.0']});
  assert.equal(explicit.oldMeta.version, '0.3.0'); assert.equal(explicit.newMeta.version, '0.4.29');
  await assert.rejects(resolveReleaseUpgradeInput({projectRoot, archive: archives['0.3.0'], from: archives['0.3.0']}), /different release versions/);
  await assert.rejects(resolveReleaseUpgradeInput({projectRoot, archive: path.join(projectRoot, 'outside.tgz')}), /formal archives/);
  await assert.rejects(resolveReleaseUpgradeInput({projectRoot, archive: archives['0.4.29'], from: path.join(projectRoot, 'outside.tgz')}), /formal archives/);
  await fs.appendFile(archives['0.3.0'], 'changed');
  await assert.rejects(resolveReleaseUpgradeInput({projectRoot, archive: archives['0.4.29'], from: archives['0.3.0']}), /checksum/);
  await writeJson(archives['0.3.0'] + '.json', {name: '@mono-ui/core', version: '0.3.1', sha256: await hash(archives['0.3.0'])});
  await assert.rejects(resolveReleaseUpgradeInput({projectRoot, archive: archives['0.4.29'], from: archives['0.3.0']}), /name\/version/);
  assert.deepEqual(await fs.readdir(projectRoot), before);
});

test('historical library brand is exact for each fixed archive and remains strict across upgrade and rollback', () => {
  for (const version of ['0.2.0', '0.3.0', '0.4.0']) assert.equal(fixedReleaseLibraryBrand(version), 'Mono UI');
  for (const version of ['0.4.1', '0.4.2', '0.4.3', '0.4.4', '0.4.5', '0.4.6', '0.4.7', '0.4.8', '0.4.9', '0.4.10', '0.4.11', '0.4.12', '0.4.13', '0.4.14', '0.4.15', '0.4.16', '0.4.17', '0.4.18', '0.4.19', '0.4.20', '0.4.21', '0.4.22', '0.4.23', '0.4.24', '0.4.25', '0.4.26', '0.4.27', '0.4.28', '0.4.29', '0.4.30']) assert.equal(fixedReleaseLibraryBrand(version), 'SuKit');
  assert.deepEqual(['0.4.0', '0.4.1', '0.4.0'].map(fixedReleaseLibraryBrand), ['Mono UI', 'SuKit', 'Mono UI']);
  assert.deepEqual(['0.4.1', '0.4.2', '0.4.1'].map(fixedReleaseLibraryBrand), ['SuKit', 'SuKit', 'SuKit']);
  assert.deepEqual(['0.4.2', '0.4.3', '0.4.2'].map(fixedReleaseLibraryBrand), ['SuKit', 'SuKit', 'SuKit']);
  assert.deepEqual(['0.4.3', '0.4.4', '0.4.3'].map(fixedReleaseLibraryBrand), ['SuKit', 'SuKit', 'SuKit']);
  assert.deepEqual(['0.4.4', '0.4.5', '0.4.4'].map(fixedReleaseLibraryBrand), ['SuKit', 'SuKit', 'SuKit']);
  for (const version of ['0.3.1', '0.4.0-consumer-a', '0.4.1-consumer-a', '0.4.1+local', '0.4.2-consumer-a', '0.4.2+local', '0.4.3-consumer-a', '0.4.3+local', '0.4.4-consumer-a', '0.4.4+local', '0.4.5-consumer-a', '0.4.5+local', '0.4.6-consumer-a', '0.4.6+local', '0.4.7-consumer-a', '0.4.7+local', '0.4.8-consumer-a', '0.4.8+local', '0.4.9-consumer-a', '0.4.9+local', '0.4.10-consumer-a', '0.4.10+local', '0.4.11-consumer-a', '0.4.11+local', '0.4.12-consumer-a', '0.4.12+local', '0.4.13-consumer-a', '0.4.13+local', '0.4.14+local', '0.4.15-consumer-a', '0.4.15+local', '0.4.16-consumer-a', '0.4.16+local', '0.4.17-consumer-a', '0.4.17+local', '0.4.21-consumer-a', '0.4.21+local', '0.4.22-consumer-a', '0.4.22+local', '0.4.23-consumer-a', '0.4.23+local', '0.4.24-consumer-a', '0.4.24+local', '0.4.25-consumer-a', '0.4.25+local', '0.4.26-consumer-a', '0.4.26+local', '0.4.27-consumer-a', '0.4.27+local', '0.4.28-consumer-a', '0.4.28+local', '0.4.29-consumer-a', '0.4.29+local', '0.4.30-consumer-a', '0.4.30+local', '0.4.31', '0.5.0', undefined]) {
    assert.throws(() => fixedReleaseLibraryBrand(version), /Unsupported fixed release brand/);
  }
});

test('package capability scope distinguishes synthetic source, exact formal releases, and unsupported archives', () => {
  const current = packageCapabilities({suppliedArchive: false, version: '0.4.11-consumer-a'});
  assert.equal(current.workbenchSizingCapabilities, true);
  assert.equal(current.modelessDialogCapabilities,true);
  assert.equal(current.inlineCheckboxCapabilities,true);
  assert.equal(current.logToneCapabilities,true);
  assert.equal(current.inputModalityCapabilities, true);
  assert.equal(current.formFocusCapabilities, true);
  assert.equal(current.defaultDialogDragCapabilities, true);
  assert.equal(current.dialogActivationCapabilities,true);
  assert.equal(current.selectLongValueCapabilities,true);
  assert.equal(current.dialogDismissCapabilities,true);
  assert.equal(current.dialogContainerFocus,true);
  for (const version of ['0.4.25', '0.4.26', '0.4.27', '0.4.28', '0.4.29', '0.4.30']) assert.equal(packageCapabilities({suppliedArchive:true, version}).dialogContainerFocus, true);
  assert.equal(packageCapabilities({suppliedArchive:true, version:'0.4.30'}).capabilityScope, 'fixed-0.4.30-through-round9-and-pointer-focus-retention');
  assert.equal(packageCapabilities({suppliedArchive:true, version:'0.4.29'}).capabilityScope, 'fixed-0.4.29-through-round9-and-sukit-core-identity');
  assert.equal(packageCapabilities({suppliedArchive:true,version:'0.4.24'}).dialogContainerFocus,undefined);
  const reducedMotion = packageCapabilities({suppliedArchive: true, version: '0.4.24'});
  assert.equal(reducedMotion.capabilityScope, 'fixed-0.4.24-through-round9-and-local-reduced-motion');
  const {capabilityScope: reducedMotionScope, ...reducedMotionChecks} = reducedMotion;
  const {capabilityScope: dismissScope, ...dismissChecks} = packageCapabilities({suppliedArchive: true, version: '0.4.23'});
  assert.deepEqual(reducedMotionChecks, dismissChecks);
  assert.equal(packageCapabilities({suppliedArchive:true,version:'0.4.23'}).dialogDismissCapabilities,true);
  assert.equal(packageCapabilities({suppliedArchive:true,version:'0.4.23'}).capabilityScope,'fixed-0.4.23-through-round9-and-dialog-dismiss');
  assert.equal(packageCapabilities({suppliedArchive:true,version:'0.4.22'}).dialogDismissCapabilities,undefined);
  assert.equal(packageCapabilities({suppliedArchive:true,version:'0.4.22'}).selectLongValueCapabilities,true);
  assert.equal(packageCapabilities({suppliedArchive:true,version:'0.4.21'}).selectLongValueCapabilities,undefined);
  assert.equal(packageCapabilities({suppliedArchive:true,version:'0.4.21'}).dialogActivationCapabilities,true);
  assert.equal(packageCapabilities({suppliedArchive:true,version:'0.4.20'}).dialogActivationCapabilities,undefined);
  const defaultDialogDrag = packageCapabilities({suppliedArchive: true, version: '0.4.17'});
  assert.equal(defaultDialogDrag.capabilityScope, 'fixed-0.4.17-through-round9-and-default-dialog-drag');
  assert.equal(defaultDialogDrag.defaultDialogDragCapabilities, true);
  assert.equal(defaultDialogDrag.formFocusCapabilities, true);
  assert.equal(defaultDialogDrag.inputModalityCapabilities, true);
  assert.equal(packageCapabilities({suppliedArchive: true, version: '0.4.18'}).defaultDialogDragCapabilities, true);
  assert.equal(packageCapabilities({suppliedArchive: true, version: '0.4.18'}).capabilityScope, 'fixed-0.4.18-through-round9-and-dialog-arrow-cursor');
  const modality = packageCapabilities({suppliedArchive: true, version: '0.4.15'});
  assert.equal(modality.capabilityScope, 'fixed-0.4.15-through-round9-and-input-modality');
  assert.equal(modality.inputModalityCapabilities, true);
  assert.equal(modality.formFocusCapabilities, undefined);
  assert.equal(packageCapabilities({suppliedArchive: true, version: '0.4.14'}).inputModalityCapabilities, undefined);
  const formFocus = packageCapabilities({suppliedArchive: true, version: '0.4.16'});
  assert.equal(formFocus.capabilityScope, 'fixed-0.4.16-through-round9-and-form-focus');
  assert.equal(formFocus.formFocusCapabilities, true);
  assert.equal(formFocus.inputModalityCapabilities, true);
  assert.equal(formFocus.logToneCapabilities, true);
  assert.equal(formFocus.defaultDialogDragCapabilities, undefined);
  assert.equal(packageCapabilities({suppliedArchive:true,version:'0.4.14'}).logToneCapabilities,true);
  assert.equal(packageCapabilities({suppliedArchive:true,version:'0.4.13'}).logToneCapabilities,undefined);
  assert.equal(packageCapabilities({suppliedArchive:true,version:'0.4.13'}).inlineCheckboxCapabilities,true);
  assert.equal(packageCapabilities({suppliedArchive:true,version:'0.4.12'}).inlineCheckboxCapabilities,undefined);
  assert.equal(packageCapabilities({suppliedArchive:true,version:'0.4.12'}).modelessDialogCapabilities,true);
  assert.equal(packageCapabilities({suppliedArchive:true,version:'0.4.11'}).modelessDialogCapabilities,undefined);
  const sized = packageCapabilities({suppliedArchive: true, version: '0.4.10'});
  assert.equal(sized.workbenchSizingCapabilities, true);
  assert.equal(packageCapabilities({suppliedArchive: true,version: '0.4.11'}).workbenchSizingCapabilities,true);
  assert.equal(sized.capabilityScope, 'fixed-0.4.10-through-round9-and-workbench-sizing');
  assert.equal(current.round9Capabilities, true); assert.equal(current.consistencyCapabilities, true); assert.match(current.capabilityScope, /^synthetic-/); assert.equal(current.compactLogCapabilities, true);
  const old = packageCapabilities({suppliedArchive: true, version: '0.3.0'});
  assert.deepEqual([old.round7Capabilities, old.round8Capabilities, old.round9Capabilities], [false, false, false]);
  assert.equal(old.consistencyCapabilities, false);
  const formal = packageCapabilities({suppliedArchive: true, version: '0.4.0'});
  assert.equal(formal.capabilityScope, 'fixed-0.4.0-through-round9'); assert.equal(formal.round9Capabilities, true);
  assert.equal(formal.consistencyCapabilities, false);
  const maintenance = packageCapabilities({suppliedArchive: true, version: '0.4.1'});
  assert.equal(maintenance.capabilityScope, 'fixed-0.4.1-through-round9-and-consistency');
  assert.deepEqual([maintenance.round7Capabilities, maintenance.round8Capabilities, maintenance.round9Capabilities, maintenance.consistencyCapabilities], [true, true, true, true]);
  const pathFieldPatch = packageCapabilities({suppliedArchive: true, version: '0.4.2'});
  assert.equal(pathFieldPatch.capabilityScope, 'fixed-0.4.2-through-round9-and-path-field-refinements');
  assert.deepEqual([pathFieldPatch.round7Capabilities, pathFieldPatch.round8Capabilities, pathFieldPatch.round9Capabilities, pathFieldPatch.consistencyCapabilities], [true, true, true, true]);
  const scrollHoverPatch = packageCapabilities({suppliedArchive: true, version: '0.4.3'});
  assert.equal(scrollHoverPatch.capabilityScope, 'fixed-0.4.3-through-round9-and-scroll-hover');
  assert.deepEqual([scrollHoverPatch.round7Capabilities, scrollHoverPatch.round8Capabilities, scrollHoverPatch.round9Capabilities, scrollHoverPatch.consistencyCapabilities], [true, true, true, true]);
  const scrollTrackPatch = packageCapabilities({suppliedArchive: true, version: '0.4.4'});
  assert.equal(scrollTrackPatch.capabilityScope, 'fixed-0.4.4-through-round9-and-scroll-track-hover');
  assert.deepEqual([scrollTrackPatch.round7Capabilities, scrollTrackPatch.round8Capabilities, scrollTrackPatch.round9Capabilities, scrollTrackPatch.consistencyCapabilities], [true, true, true, true]);
  assert.equal(scrollTrackPatch.compactLogCapabilities, false);
  const compactLogs = packageCapabilities({suppliedArchive: true, version: '0.4.5'});
  assert.equal(compactLogs.capabilityScope, 'fixed-0.4.5-through-round9-and-compact-logs');
  assert.equal(compactLogs.compactLogCapabilities, true); assert.equal(compactLogs.round9Capabilities, true);
  assert.equal(Boolean(compactLogs.logToolbarCapabilities), false);
  const toolbarLogs = packageCapabilities({suppliedArchive: true, version: '0.4.6'});
  assert.equal(toolbarLogs.capabilityScope, 'fixed-0.4.6-through-round9-and-log-toolbar');
  assert.equal(toolbarLogs.logToolbarCapabilities, true); assert.equal(toolbarLogs.compactLogCapabilities, true);
  assert.equal(current.logToolbarCapabilities, true);
  assert.equal(Boolean(toolbarLogs.stablePathBusyCapabilities), false);
  const stablePath = packageCapabilities({suppliedArchive: true, version: '0.4.7'});
  assert.equal(stablePath.capabilityScope, 'fixed-0.4.7-through-round9-and-stable-path-busy');
  assert.deepEqual([stablePath.round7Capabilities, stablePath.round8Capabilities, stablePath.round9Capabilities, stablePath.consistencyCapabilities, stablePath.compactLogCapabilities, stablePath.logToolbarCapabilities, stablePath.stablePathBusyCapabilities], [true,true,true,true,true,true,true]);
  assert.equal(current.stablePathBusyCapabilities, true);
  const centeredNotice = packageCapabilities({suppliedArchive: true, version: '0.4.8'});
  assert.equal(centeredNotice.capabilityScope, 'fixed-0.4.8-through-round9-and-notice-icon-alignment');
  assert.deepEqual([centeredNotice.round7Capabilities, centeredNotice.round8Capabilities, centeredNotice.round9Capabilities, centeredNotice.consistencyCapabilities, centeredNotice.compactLogCapabilities, centeredNotice.logToolbarCapabilities, centeredNotice.stablePathBusyCapabilities], [true,true,true,true,true,true,true]);
  assert.equal(Boolean(centeredNotice.panelFillCapabilities), false);
  assert.equal(current.panelFillCapabilities, true);
  const fillingPanels = packageCapabilities({suppliedArchive: true, version: '0.4.9'});
  assert.equal(Boolean(fillingPanels.workbenchSizingCapabilities), false);
  assert.equal(fillingPanels.capabilityScope, 'fixed-0.4.9-through-round9-and-panel-fill');
  assert.deepEqual([fillingPanels.round7Capabilities, fillingPanels.round8Capabilities, fillingPanels.round9Capabilities, fillingPanels.consistencyCapabilities, fillingPanels.compactLogCapabilities, fillingPanels.logToolbarCapabilities, fillingPanels.stablePathBusyCapabilities, fillingPanels.panelFillCapabilities], [true,true,true,true,true,true,true,true]);
  for (const version of ['0.2.0', '0.3.1', '0.4.0-consumer-a', '0.4.1-consumer-a', '0.4.1+local', '0.4.2-consumer-a', '0.4.2+local', '0.4.3-consumer-a', '0.4.3+local', '0.4.4-consumer-a', '0.4.4+local', '0.4.5-consumer-a', '0.4.5+local', '0.4.6-consumer-a', '0.4.6+local', '0.4.7-consumer-a', '0.4.7+local', '0.4.8-consumer-a', '0.4.8+local', '0.4.9-consumer-a', '0.4.9+local', '0.4.10-consumer-a', '0.4.10+local', '0.4.11-consumer-a', '0.4.11+local', '0.4.12-consumer-a', '0.4.12+local', '0.4.13-consumer-a', '0.4.13+local', '0.4.14+local', '0.4.15-consumer-a', '0.4.15+local', '0.4.16-consumer-a', '0.4.16+local', '0.4.17-consumer-a', '0.4.17+local', '0.4.21-consumer-a', '0.4.21+local', '0.4.22-consumer-a', '0.4.22+local', '0.4.23-consumer-a', '0.4.23+local', '0.4.24-consumer-a', '0.4.24+local', '0.4.25-consumer-a', '0.4.25+local', '0.4.26-consumer-a', '0.4.26+local', '0.4.27-consumer-a', '0.4.27+local', '0.4.28-consumer-a', '0.4.28+local', '0.4.29-consumer-a', '0.4.29+local', '0.4.30-consumer-a', '0.4.30+local', '0.4.31', '0.5.0', undefined]) {
    assert.throws(() => packageCapabilities({suppliedArchive: true, version}), /Unsupported supplied archive/);
  }
});

test('current component release is recognized and retains all current-source consumer checks', async () => {
  const {version} = JSON.parse(await fs.readFile(path.join(root, 'packages/core/package.json'), 'utf8'));
  assert.match(version, /^\d+\.\d+\.\d+$/, 'The component manifest must declare an exact formal version');
  assert.equal(fixedReleaseLibraryBrand(version), 'SuKit');
  const {capabilityScope: fixedScope, ...fixedChecks} = packageCapabilities({suppliedArchive: true, version});
  const {capabilityScope: sourceScope, ...sourceChecks} = packageCapabilities({suppliedArchive: false, version: `${version}-consumer-a`});
  assert.ok(fixedScope.startsWith(`fixed-${version}-`));
  assert.match(sourceScope, /^synthetic-/);
  assert.deepEqual(fixedChecks, sourceChecks, 'The current fixed release must run every current-source capability check');
});
