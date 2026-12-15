import { BrowserWindow, desktopCapturer, globalShortcut, ipcMain, screen } from 'electron';
import type { Display, Point, Rectangle } from 'electron';
import { join } from 'node:path';
import { IPC, type RegionOptions, type RegionStep } from '../shared/protocol';
import { cornerRect, pixelRect } from './regionGeometry';

type Selection = { display: Display; rect: Rectangle };

/** One selection at a time, including the asynchronous desktop capture. */
export class RegionPicker {
  private busy = false;
  private cancelled = false;
  private nextCorner?: (point: Point) => void;
  private cancelSelection?: () => void;
  private overlay?: BrowserWindow;
  private background?: string;
  private finishDrag?: (rect: Rectangle | null) => void;
  hotkeyAvailable = false;

  constructor(
    private readonly main: () => BrowserWindow | null,
    private readonly protectedWindows: () => boolean,
    private readonly overlayHtml: () => string,
  ) {
    ipcMain.handle(IPC.regionPick, (event, options?: RegionOptions) => {
      const win = this.main();
      if (!win || win.isDestroyed() || event.sender !== win.webContents) return null;
      return this.pick(win, options);
    });
    ipcMain.handle(IPC.regionImage, event =>
      event.sender === this.overlay?.webContents ? this.background : null);
    ipcMain.on(IPC.regionRect, (event, rect: Rectangle) => {
      if (event.sender === this.overlay?.webContents) this.finishDrag?.(rect);
    });
    ipcMain.on(IPC.regionCancel, event => {
      if (event.sender === this.overlay?.webContents || event.sender === this.main()?.webContents) this.cancel();
    });
  }

  hotkey(): void {
    const point = screen.getCursorScreenPoint();
    if (this.busy) this.nextCorner?.(point);
    else this.main()?.webContents.send(IPC.shotHotkey, point);
  }

  cancel(): void {
    this.cancelled = true;
    this.cancelSelection?.();
    this.finishDrag?.(null);
  }

  private corners(win: BrowserWindow, first?: Point): Promise<Selection | null> {
    return new Promise(resolve => {
      const hint = (step: RegionStep) => {
        if (!win.isDestroyed() && !win.webContents.isDestroyed()) win.webContents.send(IPC.regionStep, step);
      };
      let escape = false;
      const timer = setTimeout(() => finish(null), 15000);
      const finish = (result: Selection | null) => {
        clearTimeout(timer);
        this.nextCorner = this.cancelSelection = undefined;
        if (escape) globalShortcut.unregister('Escape');
        hint(null);
        resolve(result);
      };
      this.cancelSelection = () => finish(null);
      try {
        if (!globalShortcut.isRegistered('Escape')) escape = globalShortcut.register('Escape', this.cancelSelection);
      } catch { /* The inline cancel button and timeout still work. */ }
      this.nextCorner = point => {
        if (!first) {
          first = point;
          hint('second');
          return;
        }
        const display = screen.getDisplayNearestPoint(first);
        const rect = cornerRect(first, point, display.bounds);
        finish(rect ? { display, rect } : null);
      };
      hint(first ? 'second' : 'first');
    });
  }

  private async pick(win: BrowserWindow, options: RegionOptions = {}): Promise<string | null> {
    if (this.busy) return null;
    this.busy = true;
    this.cancelled = false;
    try {
      const protectedMode = this.protectedWindows();
      const useCorners = protectedMode && !options.drag;
      if (useCorners && !this.hotkeyAvailable) throw new Error('Screenshot shortcut unavailable');
      const selection = useCorners ? await this.corners(win, options.first) : null;
      if (this.cancelled || (useCorners && !selection)) return null;
      if (protectedMode && !win.isContentProtected()) throw new Error('Capture protection unavailable');
      const display = selection?.display ?? screen.getPrimaryDisplay();
      const { bounds, scaleFactor } = display;
      const sources = await desktopCapturer.getSources({
        types: ['screen'],
        thumbnailSize: {
          width: Math.round(bounds.width * scaleFactor),
          height: Math.round(bounds.height * scaleFactor),
        },
      });
      if (this.cancelled || win.isDestroyed()) return null;
      const source = sources.find(s => s.display_id === String(display.id)) ??
        (sources.length === 1 && screen.getAllDisplays().length === 1 ? sources[0] : undefined);
      if (!source || source.thumbnail.isEmpty()) throw new Error('Display capture unavailable');
      const full = source.thumbnail;
      const rect = selection?.rect ?? await this.drag(bounds, full.toDataURL());
      if (!rect || this.cancelled) return null;
      const crop = pixelRect(rect, bounds, full.getSize());
      if (!crop) return null;
      const image = full.crop(crop);
      if (image.isEmpty()) throw new Error('Empty region');
      return image.toDataURL();
    } finally {
      this.busy = false;
      this.background = this.finishDrag = undefined;
      const overlay = this.overlay;
      this.overlay = undefined;
      if (overlay && !overlay.isDestroyed()) overlay.destroy();
    }
  }

  private drag(bounds: Rectangle, background: string): Promise<Rectangle | null> {
    this.background = background;
    const ov = this.overlay = new BrowserWindow({
      ...bounds, show: false, frame: false, alwaysOnTop: true, skipTaskbar: true,
      ...(process.platform === 'win32' ? { transparent: true, backgroundColor: '#00000000' } : {}),
      hasShadow: false, resizable: false, movable: false, fullscreenable: false,
      enableLargerThanScreen: true,
      webPreferences: { preload: join(__dirname, '../preload/index.js'), contextIsolation: true },
    });
    ov.setContentProtection(true);
    ov.setAlwaysOnTop(true, 'screen-saver');
    return new Promise((resolve, reject) => {
      this.finishDrag = resolve;
      ov.once('closed', () => resolve(null));
      ov.webContents.once('render-process-gone', () => resolve(null));
      void ov.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(this.overlayHtml()))
        .then(() => ov.webContents.executeJavaScript('window.regionReady'))
        .then(ready => {
          if (ov.isDestroyed() || this.cancelled) return resolve(null);
          if (!ready) throw new Error('Region picker unavailable');
          // Windows may report false while the HWND is hidden. Only reveal
          // the decoded image after checking the mapped transparent window.
          ov.show();
          if (process.platform === 'win32') {
            if (!ov.isContentProtected()) throw new Error('Region protection unavailable');
            return ov.webContents.executeJavaScript("document.body.style.visibility='visible'");
          }
        }).catch(reject);
    });
  }
}
