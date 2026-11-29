import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import sharp from 'sharp';

const SIZES = [48, 96] as const;

async function generateIcons(): Promise<void> {
  const dir = import.meta.dirname;
  const svgBuffer = readFileSync(join(dir, 'icon.svg'));

  for (const size of SIZES) {
    await sharp(svgBuffer)
      .resize(size, size)
      .png()
      .toFile(join(dir, `icon-${size}.png`));

    console.log(`Generated ${size}x${size} icon`);
  }
}

generateIcons().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
