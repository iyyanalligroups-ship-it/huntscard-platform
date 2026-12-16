// Child process: compiles Magic Camera tracking targets into a mind-ar
// ".mind" buffer. Runs OUT of the API process because the CPU tensorflow
// backend blocks for tens of seconds, and writes to a temp file the parent
// renames into place. Mirrors the browser compile in
// client-app/src/pages/MagicCamera.jsx (same mind-ar code, same grey
// conversion) -- only the image decoding / downscaling differs.
//
// Input (process.send): { files: [absPath...], maxDim, out }
// Output: sends { ok: true } | { ok: false, error } then exits.
import fs from 'node:fs';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import path from 'node:path';

const require = createRequire(import.meta.url);
const mindRoot = path.dirname(require.resolve('mind-ar/package.json'));
const imp = (rel) => import(pathToFileURL(path.join(mindRoot, 'src', rel)).href);

function decode(buf) {
  if (buf[0] === 0xff && buf[1] === 0xd8) {
    const jpeg = require('jpeg-js');
    const { width, height, data } = jpeg.decode(buf, { useTArray: true, formatAsRGBA: true, maxMemoryUsageInMB: 512 });
    return { width, height, data };
  }
  if (buf[0] === 0x89 && buf[1] === 0x50) {
    const { PNG } = require('pngjs');
    const png = PNG.sync.read(buf);
    return { width: png.width, height: png.height, data: png.data };
  }
  throw new Error('unsupported image format (only JPEG and PNG)');
}

// Area-average downscale (RGBA). Alpha is composited onto white first so a
// transparent PNG doesn't turn black.
function toSize(img, maxDim) {
  const { width, height, data } = img;
  const longest = Math.max(width, height);
  const scale = longest > maxDim ? maxDim / longest : 1;
  const w = Math.max(1, Math.round(width * scale));
  const h = Math.max(1, Math.round(height * scale));
  const out = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) {
    const y0 = Math.floor((y * height) / h);
    const y1 = Math.max(y0 + 1, Math.floor(((y + 1) * height) / h));
    for (let x = 0; x < w; x++) {
      const x0 = Math.floor((x * width) / w);
      const x1 = Math.max(x0 + 1, Math.floor(((x + 1) * width) / w));
      let r = 0, g = 0, b = 0, n = 0;
      for (let yy = y0; yy < y1; yy++) {
        for (let xx = x0; xx < x1; xx++) {
          const i = (yy * width + xx) * 4;
          const a = data[i + 3] / 255;
          r += data[i] * a + 255 * (1 - a);
          g += data[i + 1] * a + 255 * (1 - a);
          b += data[i + 2] * a + 255 * (1 - a);
          n++;
        }
      }
      const o = (y * w + x) * 4;
      out[o] = r / n; out[o + 1] = g / n; out[o + 2] = b / n; out[o + 3] = 255;
    }
  }
  return { width: w, height: h, rgba: out };
}

async function run({ files, maxDim, out }) {
  const tf = await import('@tensorflow/tfjs');
  await tf.setBackend('cpu');
  await tf.ready();
  await imp('image-target/detector/kernels/cpu/index.js');
  const { CompilerBase } = await imp('image-target/compiler-base.js');
  const { buildTrackingImageList } = await imp('image-target/image-list.js');
  const { extractTrackingFeatures } = await imp('image-target/tracker/extract-utils.js');

  class ServerCompiler extends CompilerBase {
    // CompilerBase only needs getContext().drawImage()/getImageData() to
    // read RGBA pixels back -- hand it ours directly instead of a canvas.
    createProcessCanvas(img) {
      return {
        width: img.width,
        height: img.height,
        getContext: () => ({
          drawImage() {},
          getImageData: () => ({ data: img.rgba }),
        }),
      };
    }
    compileTrack({ progressCallback, targetImages, basePercent }) {
      const list = [];
      const percentPerImage = (100 - basePercent) / targetImages.length;
      let percent = 0;
      for (const targetImage of targetImages) {
        const imageList = buildTrackingImageList(targetImage);
        const per = percentPerImage / imageList.length;
        list.push(extractTrackingFeatures(imageList, () => {
          percent += per;
          progressCallback(basePercent + percent);
        }));
      }
      return Promise.resolve(list);
    }
  }

  const images = files.map((f) => toSize(decode(fs.readFileSync(f)), maxDim));
  const compiler = new ServerCompiler();
  await compiler.compileImageTargets(images, () => {});
  const buffer = Buffer.from(compiler.exportData());
  fs.writeFileSync(out, buffer);
}

process.on('message', async (job) => {
  try {
    await run(job);
    process.send({ ok: true }, () => process.exit(0));
  } catch (err) {
    process.send({ ok: false, error: String(err && err.stack || err) }, () => process.exit(1));
  }
});
