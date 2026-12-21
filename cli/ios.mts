// The iOS part of setup: Info.ios.plist, the widget files in gen/apple with the fonts and images it bundles, the
// XcodeGen spec that adds the widget extension on activitykit's Swift package, the App Group, and the regenerated
// Xcode project. An app that 0.2 or 0.3 set up loses the plugin's old Swift files on the way (migration.mts).
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readdirSync, rmSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { OLD_MODULES, RETIRED, released, renameCustomViews } from './migration.mjs';
import { newPlist, setTrueKey } from './plist.mjs';
import type { SetupContext, TauriConfig } from './setup.mjs';
import { SetupError, isExecutable, member, parseJson, readText, step, tail, which, writeFile } from './steps.mjs';
import type { PlannedStep } from './steps.mjs';
import { assetSteps, bundledFonts, fontSteps } from './widget-files.mjs';
import {
  SMALL_FAMILY_KEY, SPEC_FILE, WIDGET, addInclude, appGroupOf, drawsSmallFamily, readProject, widgetSpec, writtenBySetup,
} from './xcodegen.mjs';
import type { WidgetSpec, XcodeProject } from './xcodegen.mjs';

/** The widget bundle: activitykit's template, under the name 0.2 and 0.3 gave the plugin's. */
const WIDGET_FILE = 'LiveActivityWidget.swift';
const WIDGET_TEMPLATE = join('templates', 'ios', 'Widget.swift');
/** The app's own file: created once from the template and never written again, but for the names of activitykit. */
const CUSTOM_VIEWS = 'LiveActivityCustomViews.swift';
const CUSTOM_VIEWS_TEMPLATE = new URL('./templates/LiveActivityCustomViews.swift', import.meta.url);
/**
 * The SHA-256 of the LiveActivityCustomViews.swift that setup created before 1.4.2: its views were an empty `[ ]`, which
 * Swift refuses for a dictionary, so the app's build failed. That file, untouched, is replaced (TP-SETUP-11).
 */
const BROKEN_CUSTOM_VIEWS = 'f41437ab62aa5e4302f285bc4bee363359e246d83c2a64abdc740cc64b3c20aa';
const GROUP = /^group\.[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)*$/;
const PLIST_KEY = 'NSSupportsLiveActivities';

/** A spec with the target that the widget extension is added to: Tauri's `<name>_iOS`. */
type ProjectWithApp = XcodeProject & { readonly appTarget: string };

/** What the widget extension is to have beyond its sources: the fonts it bundles, an App Group, the small family. */
type WidgetExtras = Required<Pick<WidgetSpec, 'fonts' | 'appGroup' | 'smallFamily'>>;

/** The app's bundle identifier: the first of project.yml, or the identifier of tauri.conf.json. */
function bundleIdOf(project: XcodeProject, config: TauriConfig): string {
  const id = project.bundleId ?? config.identifier;
  if (typeof id !== 'string' || id === '') {
    throw new SetupError("The app has no identifier in tauri.conf.json and no PRODUCT_BUNDLE_IDENTIFIER in project.yml: the widget extension's is made from it.");
  }
  return id;
}

const IOS_INIT = 'tauri ios init --ci';

/** The app's own Tauri CLI: its @tauri-apps/cli, else cargo's `cargo tauri`, as a program and its first arguments. */
function tauriCli(srcTauri: string, env: NodeJS.ProcessEnv): readonly [string, ...string[]] | undefined {
  const local = join(dirname(srcTauri), 'node_modules', '.bin', 'tauri');
  if (isExecutable(local)) return [local];
  const cargoTauri = which('cargo-tauri', env);
  return cargoTauri ? [cargoTauri, 'tauri'] : undefined;
}

/**
 * On a Mac, the step that makes src-tauri/gen/apple with the app's Tauri CLI when the app has no Xcode project yet,
 * so that the iOS steps can follow in the same run. Undefined when the project is there, elsewhere than on a Mac, or
 * without a Tauri CLI, where the iOS steps report what is left.
 */
export function iosInitStep({ srcTauri, env, platform }: Pick<SetupContext, 'srcTauri' | 'env' | 'platform'>): PlannedStep | undefined {
  if (platform !== 'darwin') return undefined;
  const specPath = join(srcTauri, 'gen', 'apple', 'project.yml');
  if (readText(specPath) !== undefined) return undefined;
  const cli = tauriCli(srcTauri, env);
  if (!cli) return undefined;
  const [program, ...first] = cli;
  return step('ran', IOS_INIT, 'makes src-tauri/gen/apple', () => {
    // Its own output goes to the terminal as it runs: it may install what iOS builds need, which takes a while.
    const result = spawnSync(program, [...first, 'ios', 'init', '--ci'], { cwd: dirname(srcTauri), env, stdio: ['ignore', 'inherit', 'inherit'] });
    if (result.status === 0 && readText(specPath) !== undefined) return undefined;
    const why = result.error ? result.error.message
      : result.status === 0 ? 'it made no src-tauri/gen/apple/project.yml' : `it exited with ${result.status ?? result.signal}; its output is above`;
    return step('todo', IOS_INIT, `${why}. Fix it, then run setup again`);
  });
}

/** The iOS steps. `initPlanned`: a dry run plans `tauri ios init`, so the project is not there yet. */
export function iosSteps(context: SetupContext, { initPlanned = false } = {}): PlannedStep[] {
  const { srcTauri, platform, show } = context;
  if (platform !== 'darwin') return [step('skipped', 'iOS', 'needs a Mac with Xcode')];
  const apple = join(srcTauri, 'gen', 'apple');
  const specPath = join(apple, 'project.yml');
  const yaml = readText(specPath);
  if (yaml === undefined) {
    if (initPlanned) return [step('skipped', 'iOS', 'the widget extension follows `tauri ios init`')];
    return [step('skipped', 'iOS', 'no src-tauri/gen/apple yet: run `tauri ios init`, then run setup again')];
  }
  const project = readProject(yaml);
  const plist = infoPlistStep(context);
  if (project.widget) {
    const detail = `already has a widget extension, ${project.widget}; add the plugin's widget to it by hand (docs/ios-integration.md)`;
    const { files, appGroup, smallFamily } = context;
    const given = [files.fonts.length && '--font', files.assets.length && '--asset', appGroup && '--app-group', smallFamily && '--small-family'].filter(Boolean);
    const left = given.length === 0 ? [] : [step('todo', show(specPath), `${given.join(', ')} not applied: that widget is yours to give fonts, images, an App Group and the small family (docs/ios-integration.md)`)];
    return [plist, step('skipped', show(specPath), detail), ...left];
  }
  if (!hasAppTarget(project)) {
    const detail = `no target named ${project.name ?? '<name>'}_iOS, so setup did not add the widget; see docs/usage.md`;
    return [plist, step('todo', show(specPath), detail)];
  }
  const widget = join(apple, WIDGET);
  const appGroup = appGroupFor(context, apple, project);
  // A spec that setup wrote with the small family keeps it on later runs, as it keeps its App Group.
  const smallFamily = context.smallFamily || drawsSmallFamily(readText(join(apple, SPEC_FILE)));
  const include = includeStep(context, specPath, yaml);
  // XcodeGen lists the files of a folder when it generates, so a new or removed widget file also needs a run.
  const projectSteps = [
    widgetStep(context, widget), ...retiredSteps(context, widget, readText(join(apple, SPEC_FILE))), customViewsStep(context, widget),
    ...fontSteps(context, widget), ...assetSteps(context, widget),
    specStep(context, apple, project, { fonts: bundledFonts(context, widget), appGroup, smallFamily }), include,
  ];
  return [plist, ...projectSteps, xcodegenStep(context, apple, specPath, projectSteps, include)];
}

const hasAppTarget = (project: XcodeProject): project is ProjectWithApp => Boolean(project.appTarget);

/**
 * The App Group of `--app-group`: the group it names, or `group.<app identifier>`. A spec that setup wrote
 * with a group keeps it on later runs.
 */
function appGroupFor({ appGroup, config }: SetupContext, apple: string, project: XcodeProject): string | undefined {
  const kept = appGroupOf(readText(join(apple, SPEC_FILE)));
  const group = typeof appGroup === 'string' ? appGroup : kept ?? (appGroup ? `group.${bundleIdOf(project, config)}` : undefined);
  if (group !== undefined && !GROUP.test(group)) {
    throw new SetupError(`The App Group ${JSON.stringify(group)} must be "group." followed by letters, digits, '-' and '.'.`);
  }
  return group;
}

/**
 * LiveActivityCustomViews.swift belongs to the app: created once, then never written again, except that a file of 0.3
 * takes activitykit's names, its views kept, and the file that setup created before 1.4.2, untouched, is replaced.
 */
function customViewsStep({ show }: SetupContext, widget: string): PlannedStep {
  const path = join(widget, CUSTOM_VIEWS);
  const current = readText(path);
  const stub = readText(CUSTOM_VIEWS_TEMPLATE);
  if (stub === undefined) {
    throw new SetupError('This copy of tauri-plugin-live-activity has no cli/templates/LiveActivityCustomViews.swift. Install the package again.');
  }
  if (current !== undefined && createHash('sha256').update(current).digest('hex') === BROKEN_CUSTOM_VIEWS) {
    return step('updated', show(path), "setup's earlier file did not compile (an empty `[ ]`); it had no views", writeFile(path, stub));
  }
  if (current !== undefined) {
    const renamed = renameCustomViews(current);
    if (renamed === undefined) return step('unchanged', show(path));
    return step('updated', show(path), "activitykit's names for the registry and its types; your views are kept", writeFile(path, renamed));
  }
  return step('created', show(path), 'yours, for custom views; setup never changes it again', writeFile(path, stub));
}

/** Tauri merges src-tauri/Info.ios.plist into the app's Info.plist when it builds. */
function infoPlistStep({ srcTauri, show }: SetupContext): PlannedStep {
  const path = join(srcTauri, 'Info.ios.plist');
  const text = readText(path);
  if (text === undefined) return step('created', show(path), `${PLIST_KEY} = true`, writeFile(path, newPlist(PLIST_KEY)));
  const result = setTrueKey(text, PLIST_KEY);
  if (result.status === 'present') return step('unchanged', show(path));
  if (result.status === 'added') return step('updated', show(path), `${PLIST_KEY} = true`, writeFile(path, result.text));
  if (result.status === 'unreadable') {
    return step('todo', show(path), `add ${PLIST_KEY} = YES to it; setup reads XML plists only`);
  }
  return step('kept', show(path), `it sets ${PLIST_KEY} to something other than true; Live Activities need true`);
}

/** The widget bundle from activitykit's template; one that 0.2 or 0.3 wrote is replaced, one of the app's kept. */
function widgetStep({ activitykit, show }: SetupContext, widget: string): PlannedStep {
  const wanted = readText(join(activitykit.dir, WIDGET_TEMPLATE));
  if (wanted === undefined) throw new SetupError(`The activitykit crate at ${activitykit.dir} has no ${WIDGET_TEMPLATE}.`);
  const path = join(widget, WIDGET_FILE);
  const current = readText(path);
  if (current === undefined) return step('created', show(path), '', writeFile(path, wanted));
  if (current === wanted) return step('unchanged', show(path));
  if (released(WIDGET_FILE, current)) {
    return step('updated', show(path), "activitykit's widget, in place of the one tauri-plugin-live-activity 0.3 wrote", writeFile(path, wanted));
  }
  if (OLD_MODULES.test(current)) {
    return step('todo', show(path), "imports the Swift modules of tauri-plugin-live-activity 0.3, which 0.4 no longer has: draw with ActivityKitWidget's ActivityKitLayoutWidget(), or delete the file and run setup again");
  }
  return step('kept', show(path), "differs from activitykit's template; to take the template, delete it and run setup again");
}

/**
 * The button intent and the custom views registry of 0.2 and 0.3, which activitykit's products replace. A spec changed
 * by hand, which setup keeps, may still name one: XcodeGen would fail without it, so it stays as a step to do.
 */
function retiredSteps({ show }: SetupContext, widget: string, spec: string | undefined): PlannedStep[] {
  const kept = spec !== undefined && !writtenBySetup(spec);
  return RETIRED.flatMap(name => {
    const path = join(widget, name);
    const current = readText(path);
    if (current === undefined) return [];
    if (kept && spec.includes(name)) {
      return [step('todo', show(path), `${SPEC_FILE}, which you changed, still names it: take it out of the spec, then delete it; activitykit's Swift package replaces it`)];
    }
    if (released(name, current)) {
      return [step('removed', show(path), "activitykit's Swift package replaces it", () => { rmSync(path); })];
    }
    return [step('todo', show(path), "changed by hand; activitykit's Swift package replaces it, so move your changes and delete it")];
  });
}

function specStep(
  { plugin, activitykit, config, srcTauri, show }: SetupContext, apple: string, project: ProjectWithApp,
  { fonts, appGroup, smallFamily }: WidgetExtras,
): PlannedStep {
  const path = join(apple, SPEC_FILE);
  const wanted = widgetSpec({
    fonts,
    appGroup,
    smallFamily,
    // XcodeGen writes the entitlements file from the spec, so the App Group goes into the spec, at the app's path.
    appEntitlements: project.entitlements ?? `${project.appTarget}/${project.appTarget}.entitlements`,
    pluginVersion: plugin.version,
    packagePath: join(activitykit.dir, 'swift'),
    appTarget: project.appTarget,
    bundleId: `${bundleIdOf(project, config)}.widget`,
    ...appVersions(config, srcTauri),
    teamGroup: project.settingGroups.includes('app'),
  });
  const current = readText(path);
  if (current === undefined) {
    return step('created', show(path), "the widget extension on activitykit's Swift package, and the button intent and custom views in the app", writeFile(path, wanted));
  }
  if (current === wanted) return step('unchanged', show(path));
  if (!writtenBySetup(current)) {
    // The spec is the app's now: the key that --small-family asks for goes in by hand, as the rest of it did.
    if (smallFamily && !drawsSmallFamily(current)) {
      return step('todo', show(path), `it was changed by hand, so --small-family was not applied: add \`${SMALL_FAMILY_KEY}: true\` to the info properties of ${WIDGET}, or delete the file and run setup again`);
    }
    return step('kept', show(path), 'it was changed by hand; delete it and run setup again to have it written anew');
  }
  return step('updated', show(path), 'for the current plugin, activitykit and app version', writeFile(path, wanted));
}

/** The `version` of Cargo.toml's [package] section. */
function cargoVersion(text = ''): string | undefined {
  let inPackage = false;
  for (const line of text.split('\n')) {
    if (/^\s*\[/.test(line)) inPackage = /^\s*\[package\]\s*$/.test(line);
    else if (inPackage && /^\s*version\s*=/.test(line)) return /"([^"]+)"/.exec(line)?.[1];
  }
  return undefined;
}

/** The app's version where Tauri reads it, so that the extension's version matches the app's. */
function appVersions(config: TauriConfig, srcTauri: string): Pick<WidgetSpec, 'appVersion' | 'buildVersion'> {
  const named = config.version;
  const version = typeof named === 'string' && named.endsWith('.json')
    ? member(parseJson(readText(resolve(srcTauri, named)) ?? ''), 'version')
    : named ?? cargoVersion(readText(join(srcTauri, 'Cargo.toml')));
  const short = /^\d+(\.\d+){0,2}/.exec(String(version ?? ''))?.[0];
  return short ? { appVersion: short, buildVersion: String(member(config.bundle, 'iOS', 'bundleVersion') ?? short) } : {};
}

function includeStep({ show }: SetupContext, specPath: string, yaml: string): PlannedStep {
  const result = addInclude(yaml, SPEC_FILE);
  if (result.status === 'present') return step('unchanged', show(specPath));
  if (result.status === 'added') return step('updated', show(specPath), `includes ${SPEC_FILE}`, writeFile(specPath, result.text));
  return step('todo', show(specPath), `add ${SPEC_FILE} to its include list`);
}

function generatedWithWidget(apple: string): boolean {
  return readdirSync(apple).filter(name => name.endsWith('.xcodeproj'))
    .some(name => readText(join(apple, name, 'project.pbxproj'))?.includes(WIDGET));
}

function xcodegenStep(
  { env, show }: SetupContext, apple: string, specPath: string, projectSteps: readonly PlannedStep[], include: PlannedStep,
): PlannedStep {
  const command = `xcodegen generate --spec ${show(specPath)}`;
  if (include.status === 'todo') return step('skipped', 'Xcode project', 'waits for the include in project.yml');
  const changed = projectSteps.some(item => ['created', 'updated', 'removed'].includes(item.status));
  if (!changed && generatedWithWidget(apple)) return step('unchanged', 'Xcode project');
  const xcodegen = which('xcodegen', env);
  if (!xcodegen) return step('todo', 'Xcode project', `XcodeGen is not on PATH. Install it (brew install xcodegen), then run: ${command}`);
  return step('ran', command, '', () => {
    const result = spawnSync(xcodegen, ['generate', '--spec', specPath], { cwd: apple, env, encoding: 'utf8' });
    if (result.status === 0) return undefined;
    const output = tail(result.stderr || result.stdout || result.error?.message);
    return step('todo', 'Xcode project', `xcodegen failed: ${output}. Fix it, then run: ${command}`);
  });
}
