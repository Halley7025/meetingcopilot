import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { BrowserWindow } from 'electron';
import { IPC, type RegionOptions } from '../shared/protocol';
import { cornerRect, fitPosition, pixelRect } from '../electron/regionGeometry';
import { RegionPicker } from '../electron/regionPicker';

const mock = vi.hoisted(() => ({
  handlers: new Map<string, (...args: any[]) => any>(),
  display: { id: 42, bounds: { x: -1280, y: 0, width: 1280, height: 720 }, scaleFactor: 1.5 },
  capture: vi.fn(), point: vi.fn(), register: vi.fn(), unregister: vi.fn(),
  overlay: vi.fn(), send: vi.fn(), crop: vi.fn(),
}));
vi.mock('electron', () => ({
  BrowserWindow: mock.overlay,
  desktopCapturer: { getSources: mock.capture },
  screen: { getDisplayNearestPoint: () => mock.display, getCursorScreenPoint: mock.point,
    getAllDisplays: () => [mock.display, { id: 1 }] },
  globalShortcut: { isRegistered: () => false, register: mock.register, unregister: mock.unregister },
  ipcMain: {
    handle: (channel: string, fn: () => void) => mock.handlers.set(channel, fn),
    on: (channel: string, fn: () => void) => mock.handlers.set(channel, fn),
  },
}));

const sender = { send: mock.send, isDestroyed: () => false };
const win = { isDestroyed: () => false, isContentProtected: () => true, webContents: sender };
const first = { x: -100, y: 300 };
const pick = (options?: RegionOptions) => mock.handlers.get(IPC.regionPick)!({ sender }, options);
let picker: RegionPicker;

beforeEach(() => {
  vi.useFakeTimers();
  vi.clearAllMocks();
  mock.register.mockReturnValue(true);
  mock.point.mockReturnValue({ x: -400, y: 100 });
  mock.crop.mockReturnValue({ isEmpty: () => false, toDataURL: () => 'crop' });
  mock.capture.mockResolvedValue([{ display_id: '1' }, { display_id: '42', thumbnail: {
    isEmpty: () => false, getSize: () => ({ width: 1600, height: 900 }), crop: mock.crop,
  } }]);
  picker = new RegionPicker(() => win as unknown as BrowserWindow, () => true, () => '');
  picker.hotkeyAvailable = true;
});
afterEach(() => { picker.cancel(); vi.useRealTimers(); });

describe('protected screenshot', () => {
  it('captures only at the opposite corner, with no overlay or full-screen data URL', async () => {
    const result = pick({ first });
    expect(mock.send).toHaveBeenCalledWith(IPC.regionStep, 'second');
    expect(mock.capture).not.toHaveBeenCalled();
    expect(await pick()).toBeNull();
    picker.hotkey();
    expect(await result).toBe('crop');
    expect(mock.capture).toHaveBeenCalledTimes(1);
    expect(mock.crop).toHaveBeenCalledWith({ x: 1100, y: 125, width: 375, height: 250 });
    expect(mock.overlay).not.toHaveBeenCalled();
    expect(mock.unregister).toHaveBeenCalledWith('Escape');
  });

  it('arms the camera button for two shortcuts and discards a cross-screen choice', async () => {
    const result = pick();
    expect(mock.send).toHaveBeenCalledWith(IPC.regionStep, 'first');
    picker.hotkey();
    expect(mock.capture).not.toHaveBeenCalled();
    mock.point.mockReturnValueOnce({ x: 50, y: 20 });
    picker.hotkey();
    expect(await result).toBeNull();
    expect(mock.capture).not.toHaveBeenCalled();
  });

  it('cancels on Escape, timeout or hiding and frees the picker', async () => {
    const result = pick({ first });
    mock.register.mock.calls[0][1]();
    expect(await result).toBeNull();
    const expired = pick();
    vi.advanceTimersByTime(15000);
    expect(await expired).toBeNull();
    const hidden = pick();
    picker.cancel();
    expect(await hidden).toBeNull();
    expect(mock.capture).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('never opens the drag picker automatically when the hotkey is unavailable', async () => {
    picker.hotkeyAvailable = false;
    await expect(pick()).rejects.toThrow('shortcut unavailable');
    expect(mock.overlay).not.toHaveBeenCalled();
    expect(mock.capture).not.toHaveBeenCalled();
  });

  it('rejects an unmatched display and can retry without reusing the old selection', async () => {
    mock.capture.mockResolvedValueOnce([{ display_id: '1' }]);
    const failed = pick({ first });
    picker.hotkey();
    await expect(failed).rejects.toThrow('Display capture unavailable');
    const retry = pick({ first });
    picker.hotkey();
    expect(await retry).toBe('crop');
  });
});

describe('screen coordinates', () => {
  it('rejects tiny regions, overflow, and invalid sizes', () => {
    const b = mock.display.bounds;
    expect(cornerRect(first, { x: -103, y: 60 }, b)).toBeNull();
    expect(pixelRect({ x: 1270, y: 0, width: 12, height: 9 }, b, b)).toBeNull();
    expect(pixelRect({ x: NaN, y: 0, width: 12, height: 9 }, b, b)).toBeNull();
    expect(pixelRect({ x: 1271, y: 0, width: 9, height: 720 }, b, { width: 1600, height: 900 }))
      .toEqual({ x: 1589, y: 0, width: 11, height: 900 });
  });
  it('keeps window position in the target work area on release', () => {
    expect(fitPosition({ x: -500, y: -30, width: 940, height: 560 }, mock.display.bounds))
      .toEqual({ x: -940, y: 0 });
  });
});
