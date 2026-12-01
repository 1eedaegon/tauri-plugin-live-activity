// `tauri-plugin-live-activity/setup`: the setup command as a module, for a tool that sets up an app for the plugin.
// What it exports is part of the package's promise since 1.1 (README, Supported versions).
import { NPM_VERSION, SetupError } from './setup.mjs';
import { widgetFiles } from './widget-files.mjs';

export { main } from './main.mjs';
export type { CommandIo, ExitStatus } from './main.mjs';

/** This package's version. The crate of the same version goes with it: `cargo add tauri-plugin-live-activity@=<version>`. */
export const version: string = NPM_VERSION;

/** The files of `setup --font` and `--asset`, as the command line names them. */
export interface WidgetFileOptions {
  readonly fonts?: readonly string[] | undefined;
  readonly assets?: readonly string[] | undefined;
}

/**
 * The message with which `setup` would refuse one of these files, or undefined when it takes them all. It reads the
 * files from `cwd`, writes nothing and needs no app there, so a tool can ask before it changes anything of the app.
 */
export function widgetFileError(cwd: string, { fonts = [], assets = [] }: WidgetFileOptions = {}): string | undefined {
  try {
    widgetFiles(cwd, { fonts, assets });
    return undefined;
  } catch (error) {
    if (error instanceof SetupError) return error.message;
    throw error;
  }
}
