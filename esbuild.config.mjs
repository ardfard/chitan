import * as esbuild from 'esbuild';

// Each entry is bundled into a single classic script next to its source,
// matching the paths referenced by manifest.json and the HTML pages.
const options = {
  entryPoints: [
    'scripts/content.ts',
    'scripts/background.ts',
    'popup/popup.ts',
    'settings/settings.ts'
  ],
  outdir: '.',
  outbase: '.',
  bundle: true,
  format: 'iife',
  target: 'firefox109',
  sourcemap: process.argv.includes('--watch') ? 'inline' : false,
  logLevel: 'info'
};

if (process.argv.includes('--watch')) {
  const ctx = await esbuild.context(options);
  await ctx.watch();
} else {
  await esbuild.build(options);
}
