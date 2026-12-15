// Renders build/icon.svg to build/icon.iconset/*.png with Electron, then iconutil makes the .icns.
const { app, BrowserWindow } = require("electron");
const fs = require("fs");
const path = require("path");
const { execSync } = require("child_process");
app.whenReady().then(async () => {
  const svg = fs.readFileSync(path.join(__dirname, "..", "build", "icon.svg"), "utf8");
  const win = new BrowserWindow({ width: 1024, height: 1024, show: false, transparent: true, frame: false, webPreferences: { offscreen: true } });
  await win.loadURL("data:text/html," + encodeURIComponent(`<html><body style="margin:0;background:transparent">${svg}</body></html>`));
  await new Promise((r) => setTimeout(r, 400));
  const img = await win.webContents.capturePage({ x: 0, y: 0, width: 1024, height: 1024 });
  const dir = path.join(__dirname, "..", "build", "icon.iconset");
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
  for (const [name, size] of [["16x16", 16], ["16x16@2x", 32], ["32x32", 32], ["32x32@2x", 64], ["128x128", 128], ["128x128@2x", 256], ["256x256", 256], ["256x256@2x", 512], ["512x512", 512], ["512x512@2x", 1024]]) {
    fs.writeFileSync(path.join(dir, `icon_${name}.png`), img.resize({ width: size, height: size }).toPNG());
  }
  fs.writeFileSync(path.join(__dirname, "..", "build", "icon.png"), img.toPNG());
  execSync(`iconutil -c icns "${dir}" -o "${path.join(__dirname, "..", "build", "icon.icns")}"`);
  console.log("icon written");
  app.quit();
});
