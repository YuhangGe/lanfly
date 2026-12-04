import { fileMetaSchema } from '@lanfly/common';
import { execFile } from 'node:child_process';
import { constants } from 'node:fs';
import { open, realpath, stat } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';

import { HttpError } from '../core/http';

const run = promisify(execFile);
const macPicker = `
ObjC.import('AppKit');
const app = $.NSApplication.sharedApplication;
app.setActivationPolicy($.NSApplicationActivationPolicyAccessory);
app.activateIgnoringOtherApps(true);
const panel = $.NSOpenPanel.openPanel;
panel.allowsMultipleSelection = true;
panel.canChooseDirectories = false;
JSON.stringify(panel.runModal === $.NSModalResponseOK ? ObjC.deepUnwrap(panel.URLs.valueForKey('path')) : []);
`;
const windowsPicker = `
Add-Type -AssemblyName System.Windows.Forms
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)
$picker = New-Object System.Windows.Forms.OpenFileDialog
$picker.Multiselect = $true
if ($picker.ShowDialog() -eq 'OK') {ConvertTo-Json -Compress -InputObject @($picker.FileNames)} else {'[]'}
`;
const linuxPicker = `
import json, tkinter as tk
from tkinter import filedialog
root = tk.Tk()
root.withdraw()
print(json.dumps(list(filedialog.askopenfilenames(parent=root) or ())))
`;

export async function chooseNativeFiles(): Promise<string[]> {
  const options = { encoding: 'utf8' as const, maxBuffer: 4 * 1024 * 1024, windowsHide: true };
  try {
    const { stdout } =
      process.platform === 'darwin'
        ? await run('/usr/bin/osascript', ['-l', 'JavaScript', '-e', macPicker], options)
        : process.platform === 'win32'
          ? await run('powershell.exe', ['-NoProfile', '-STA', '-Command', windowsPicker], options)
          : await run('python3', ['-c', linuxPicker], options);
    const files: unknown = JSON.parse(stdout.trim());
    if (
      !Array.isArray(files) ||
      !files.every((file) => typeof file === 'string' && path.isAbsolute(file))
    )
      throw new Error('Invalid picker result');
    return files;
  } catch {
    throw new HttpError(503, 'FILE_PICKER_UNAVAILABLE');
  }
}

export async function selectedFile(selected: string) {
  const file = await realpath(selected);
  const original = await stat(file);
  if (!original.isFile()) throw new HttpError(400, 'FILE_SOURCE_UNAVAILABLE');
  const meta = fileMetaSchema.parse({ name: path.basename(selected), size: original.size });
  return {
    meta,
    async read() {
      const handle = await open(
        file,
        constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0),
      );
      try {
        const current = await handle.stat();
        if (
          !current.isFile() ||
          current.dev !== original.dev ||
          current.ino !== original.ino ||
          current.size !== original.size ||
          current.mtimeMs !== original.mtimeMs
        )
          throw new HttpError(409, 'FILE_SIZE_MISMATCH');
        return handle.createReadStream(original.size ? { end: original.size - 1 } : {});
      } catch (error) {
        await handle.close();
        throw error;
      }
    },
  };
}

export type SelectedFile = Awaited<ReturnType<typeof selectedFile>>;
