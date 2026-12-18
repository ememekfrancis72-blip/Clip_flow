import fs from "node:fs/promises";
import sharp from "sharp";

const SRC_ICON = "public/brand/01clip-icon-1024.png";
const SRC_LOGO = "public/brand/01clip-logo-transparent.png";
const FONT_DIR = "node_modules/dejavu-fonts-ttf/ttf";
const FONT_CONFIG = "/tmp/fonts.conf";

await sharp(SRC_ICON).resize(512).png().toFile("public/brand/icon-512.png");
await sharp(SRC_ICON).resize(192).png().toFile("public/brand/icon-192.png");

// Maskable: dark background, the mark inside the safe zone (80% of the size).
const icon512 = await sharp(SRC_ICON).resize(512).png().toBuffer();
await sharp({
  create: { width: 512, height: 512, channels: 3, background: "#090811" },
})
  .composite([{ input: icon512, gravity: "center" }])
  .png()
  .toFile("public/brand/icon-maskable-512.png");

const icon192 = await sharp(SRC_ICON).resize(192).png().toBuffer();
await sharp({
  create: { width: 192, height: 192, channels: 3, background: "#090811" },
})
  .composite([{ input: icon192, gravity: "center" }])
  .png()
  .toFile("public/brand/icon-maskable-192.png");

const logo180 = await sharp(SRC_LOGO).resize(180).png().toBuffer();
await sharp({ create: { width: 180, height: 180, channels: 3, background: "#090811" } })
  .composite([{ input: logo180, gravity: "center" }])
  .png()
  .toFile("app/apple-icon.png");

const wordmark = Buffer.from(
  `<svg xmlns="http://www.w3.org/2000/svg" width="900" height="230" viewBox="0 0 900 230">
  <defs>
    <linearGradient id="mark-grad" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="#C77DFF"/>
      <stop offset="0.45" stop-color="#A855F7"/>
      <stop offset="1" stop-color="#5B21B6"/>
    </linearGradient>
  </defs>
  <rect width="900" height="230" fill="#090811"/>
  <g transform="translate(120 95) scale(0.30) translate(-512 -512)">
    <image href="01clip-icon-1024.png" width="1024" height="1024"/>
  </g>
  <text x="480" y="150" fill="white" font-family="DejaVu Sans" font-weight="bold" font-size="132" letter-spacing="-2">01CLIP</text>
  <text x="484" y="196" fill="#C77DFF" font-family="DejaVu Sans" font-size="30">Turn long videos into moments worth sharing.</text>
</svg>`,
);

await sharp(wordmark, { density: 144 })
  .resize(1200, 630)
  .png()
  .toFile("public/brand/og-image.png");

// Favicon: the supplied mark on the app dark background.
const faviconSvg = `<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="1024" viewBox="0 0 1024 1024">
  <rect width="1024" height="1024" fill="#090811"/>
  <g transform="translate(200 200) scale(0.625)"><image href="${SRC_ICON}" width="1024" height="1024"/></g>
</svg>`;
const { data, info } = await sharp(Buffer.from(faviconSvg), { density: 144 })
  .resize(1024)
  .png()
  .toBuffer({ resolveWithObject: true });
await fs.writeFile("public/brand/favicon.svg", `<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="1024" viewBox="0 0 1024 1024"><rect width="1024" height="1024" fill="#090811"/><image href="01clip-icon-1024.png" width="1024" height="1024"/></svg>
`);
console.log("favicon.svg written", info.width + "x" + info.height);

console.log("Brand assets rebuilt from the supplied PNGs.");
