// Renders every .svg under a folder to a 1024px .png next to it, with Electron. Usage: electron tools/export-svgs.js <dir>
const { app, BrowserWindow } = require("electron");
const fs = require("fs");
const path = require("path");
const root = path.resolve(process.argv[process.argv.length - 1]);
const walk = (d) => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(d, e.name)) : e.name.endsWith(".svg") ? [path.join(d, e.name)] : []));
app.whenReady().then(async () => {
  const win = new BrowserWindow({ width: 1024, height: 1024, show: false, transparent: true, frame: false, webPreferences: { offscreen: true } });
  let n = 0;
  for (const f of walk(root)) {
    const svg = fs.readFileSync(f, "utf8").replace(/^<svg /, '<svg style="width:1024px;height:1024px;display:block" ');
    const tmp = path.join(require("os").tmpdir(), "relay-export.html");
    fs.writeFileSync(tmp, `<html><body style="margin:0;background:transparent">${svg}</body></html>`);
    await win.loadFile(tmp);
    await new Promise((r) => setTimeout(r, 1500));
    const img = await win.webContents.capturePage({ x: 0, y: 0, width: 1024, height: 1024 });
    fs.writeFileSync(f.replace(/\.svg$/, ".png"), img.toPNG());
    n++;
  }
  console.log(`rendered ${n} png files`);
  app.quit();
});
