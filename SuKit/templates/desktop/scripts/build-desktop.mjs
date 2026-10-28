import {spawnSync} from 'node:child_process';
import {createRequire} from 'node:module';

// Preserve Tauri's argument/config parsing. Only communicate bundle selection to
// beforeBuildCommand, where Tauri has resolved the target and config overrides.
const args = process.argv.slice(2);
const options = args.slice(0, args.indexOf('--') < 0 ? args.length : args.indexOf('--'));
let bundles;
for (let index = 0; index < options.length; index++) {
  const option = options[index];
  // CLI 2.8.4 permits grouped value-free d/v/h/V flags before b. Other short
  // options (r/t/f/c) consume their suffix as a value; never search inside it.
  // Unknown options and all argument validation remain Tauri's responsibility.
  const shortBundle = /^-[dvhV]*b(.*)$/.exec(option);
  const attached = option.startsWith('--bundles=') ? option.slice('--bundles='.length)
    : shortBundle ? shortBundle[1].replace(/^=/, '') : undefined;
  if (option !== '--bundles' && attached === undefined) continue;
  bundles ??= [];
  if (attached) bundles.push(...attached.split(','));
  while (options[index + 1] && !options[index + 1].startsWith('-')) bundles.push(...options[++index].split(','));
}
if (options.includes('--no-bundle')) bundles = [];
const environment = {...process.env};
delete environment.MONO_UI_BUILD_BUNDLES;
if (bundles !== undefined) environment.MONO_UI_BUILD_BUNDLES = JSON.stringify(bundles);
const require = createRequire(import.meta.url);
const result = spawnSync(process.execPath, [require.resolve('@tauri-apps/cli/tauri.js'), 'build', ...args], {stdio: 'inherit', env: environment, windowsHide: true});
if (result.error) throw result.error;
process.exitCode = result.status ?? 1;
