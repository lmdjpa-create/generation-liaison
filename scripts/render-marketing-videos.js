const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const puppeteer = require('puppeteer-core');

const root = path.resolve(__dirname, '..');
const marketingDir = path.join(root, 'marketing');
const tempDir = path.join(marketingDir, '.render');
const edge = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const ffmpeg = path.join(marketingDir, 'tools', 'ffmpeg-9.1-full_build', 'bin', 'ffmpeg.exe');
const scenesUrl = `file://${path.join(marketingDir, 'publicite-scenes.html').replaceAll('\\', '/')}`;
const posterUrl = `file://${path.join(marketingDir, 'publicite-a4.html').replaceAll('\\', '/')}`;
const music = path.join(marketingDir, 'musique-generation-liaison-note-aigue.wav');

function run(command, args) {
  const result = spawnSync(command, args, { cwd: root, encoding: 'utf8' });
  if (result.status !== 0) {
    process.stderr.write(result.stderr || result.stdout || '');
    throw new Error(`Commande échouée: ${command}`);
  }
  return result.stdout;
}

(async () => {
  fs.mkdirSync(tempDir, { recursive: true });

  const browser = await puppeteer.launch({
    executablePath: edge,
    headless: true,
    args: ['--no-sandbox', '--disable-dev-shm-usage']
  });

  const poster = await browser.newPage();
  await poster.setViewport({ width: 794, height: 1123, deviceScaleFactor: 2 });
  await poster.goto(posterUrl, { waitUntil: 'load' });
  await poster.screenshot({ path: path.join(marketingDir, 'publicite-a4-amelioree.png'), type: 'png' });
  await poster.pdf({
    path: path.join(marketingDir, 'publicite-a4-amelioree.pdf'),
    format: 'A4',
    printBackground: true,
    preferCSSPageSize: true
  });
  await poster.close();

  const formats = [
    { name: 'tiktok', width: 1080, height: 1920 },
    { name: 'youtube', width: 1920, height: 1080 },
    { name: 'facebook', width: 1080, height: 1080 }
  ];

  for (const format of formats) {
    const segments = [];
    const page = await browser.newPage();
    await page.setViewport({
      width: format.width,
      height: format.height,
      deviceScaleFactor: 1
    });

    for (let scene = 0; scene <= 3; scene++) {
      let png = path.join(marketingDir, `intro-originale-${format.name}.png`);
      if (scene > 0) {
        await page.goto(`${scenesUrl}?format=${format.name}&scene=${scene}`, { waitUntil: 'load' });
        await new Promise(resolve => setTimeout(resolve, 300));
        png = path.join(tempDir, `${format.name}-${scene}.png`);
        await page.screenshot({ path: png, type: 'png', captureBeyondViewport: true });
      }

      const segment = path.join(tempDir, `${format.name}-${scene}.mp4`);
      segments.push(segment);
      const duration = scene === 0 ? 2.3 : scene === 3 ? 3.5 : 3.8;
      run(ffmpeg, [
        '-y', '-loop', '1', '-i', png, '-t', String(duration), '-r', '30', '-an',
        '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20', '-pix_fmt', 'yuv420p', segment
      ]);
    }
    await page.close();

    const output = path.join(marketingDir, `publicite-${format.name}-amelioree.mp4`);
    run(ffmpeg, [
      '-y', '-filter_complex_threads', '1',
      ...segments.flatMap(segment => ['-i', segment]),
      '-i', music,
      '-filter_complex',
      '[0:v][1:v]xfade=transition=fade:duration=0.3:offset=2[v1];' +
      '[v1][2:v]xfade=transition=fade:duration=0.3:offset=5.5[v2];' +
      '[v2][3:v]xfade=transition=fade:duration=0.3:offset=9,' +
      'fade=t=in:st=0:d=0.2,fade=t=out:st=12.3:d=0.2[v]',
      '-map', '[v]', '-map', '4:a:0', '-t', '12.5',
      '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20',
      '-pix_fmt', 'yuv420p', '-r', '30', '-c:a', 'aac', '-b:a', '192k',
      '-movflags', '+faststart', output
    ]);
  }

  await browser.close();
})();
