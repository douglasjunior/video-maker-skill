import path from 'node:path';
import {pathToFileURL} from 'node:url';

type Command = {exe: string; args: string[]; verbatim?: boolean; success?: number[]};

export function exportFileCommands(platform: NodeJS.Platform, file: string, reveal: boolean): Command[] {
  if (platform === 'win32') {
    return [{
      exe: 'explorer.exe',
      args: [reveal ? `/select,"${file}"` : file],
      verbatim: reveal,
      success: [0, 1],
    }];
  }
  if (platform === 'darwin') return [{exe: 'open', args: reveal ? ['-R', file] : [file]}];
  if (!reveal) return [{exe: 'xdg-open', args: [file]}];
  const uri = pathToFileURL(file, {windows: false}).href.replace(/'/g, '%27');
  return [{
    exe: 'gdbus',
    args: ['call', '--session', '--dest', 'org.freedesktop.FileManager1',
      '--object-path', '/org/freedesktop/FileManager1', '--method', 'org.freedesktop.FileManager1.ShowItems', `['${uri}']`, ''],
  }, {exe: 'xdg-open', args: [path.posix.dirname(file)]}];
}
