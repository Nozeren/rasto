/**
 * The tutorial script: what the lesson says and what it does, written by the lesson agent and reviewed by a person
 * (docs/design/video-tutorials.md). Every later stage reads it; this file only describes and checks it.
 *
 * Locators (LOC) are Playwright selector strings: `text=New run`, `role=button[name="Save"]`, `#email`, `css=…`.
 */
import { promises as fs } from 'fs';
import { createHash } from 'crypto';

export type Action =
  | { goto: string }
  | { click: string }
  | { fill: string; text: string }
  | { press: string }
  | { hover: string }
  | { waitFor: string }
  /** Setup only: picks the option with this visible label. */
  | { select: string; option: string }
  | { api: { method: string; path: string; body?: unknown } };

export interface Callout {
  target: string;
  text: string;
}

/** "target": zoom towards what the step uses; "out": back to the whole page; "none": leave the camera where it is. */
export type ZoomHint = 'target' | 'out' | 'none';

export interface Step {
  id: string;
  say: string;
  /** Optional in the file (a step may only show something); always set once loaded. */
  do: Action[];
  callout?: Callout;
  zoom?: ZoomHint;
}

export interface Part {
  title: string;
  steps: Step[];
}

export interface Script {
  title: string;
  slug: string;
  audience?: string;
  language?: string;
  /** Short line above the title on the intro card (default "Tutorial"). */
  eyebrow?: string;
  /** What to watch next, on the end card ("Next: report a bug from a failed test"). */
  next?: string;
  /** displayHost: the host shown in the video's address bar instead of the real one (e.g. rumo.example.com). */
  app: { baseUrl: string; viewport: [number, number]; setup?: Action[]; displayHost?: string };
  intro: { say: string; learn: string[] };
  parts: Part[];
  outro: { say: string; recap: string[] };
}

export type ActionKind = 'goto' | 'click' | 'fill' | 'press' | 'hover' | 'waitFor' | 'select' | 'api';

export function actionKind(action: Action): ActionKind {
  for (const kind of ['goto', 'click', 'fill', 'press', 'hover', 'waitFor', 'select', 'api'] as const) {
    if (kind in action) return kind;
  }
  throw new Error(`unknown action ${JSON.stringify(action)}`);
}

/** The element an action works on, if any. */
export function actionTarget(action: Action): string | undefined {
  if ('click' in action) return action.click;
  if ('fill' in action) return action.fill;
  if ('hover' in action) return action.hover;
  if ('waitFor' in action) return action.waitFor;
  if ('select' in action) return action.select;
  return undefined;
}

export async function loadScript(file: string): Promise<Script> {
  const script = JSON.parse(await fs.readFile(file, 'utf8')) as Script;
  // A step that only shows something (a callout) may leave out `do`.
  for (const part of script.parts ?? []) for (const step of part.steps ?? []) step.do ??= [];
  validate(script);
  return script;
}

function validate(script: Script): void {
  const problems: string[] = [];
  if (!script.title) problems.push('title is missing');
  if (!script.slug || !/^[a-z0-9-]+$/.test(script.slug)) problems.push('slug must be lowercase letters, digits and dashes');
  if (!script.app?.baseUrl) problems.push('app.baseUrl is missing');
  if (!script.intro?.say) problems.push('intro.say is missing');
  if (!script.outro?.say) problems.push('outro.say is missing');
  if (!Array.isArray(script.parts) || script.parts.length === 0) problems.push('parts is empty');
  const ids = new Set<string>();
  for (const [p, part] of (script.parts ?? []).entries()) {
    if (!part.title) problems.push(`parts[${p}].title is missing`);
    for (const step of part.steps ?? []) {
      if (!step.id) problems.push(`a step in "${part.title}" has no id`);
      if (ids.has(step.id)) problems.push(`step id "${step.id}" is used twice`);
      ids.add(step.id);
      if (!step.say) problems.push(`step "${step.id}" has nothing to say`);
      for (const action of step.do ?? []) {
        try {
          actionKind(action);
        } catch (error) {
          problems.push(`step "${step.id}": ${(error as Error).message}`);
        }
      }
    }
  }
  if (problems.length) throw new Error(`the script has problems:\n  ${problems.join('\n  ')}`);
}

export function allSteps(script: Script): Step[] {
  return script.parts.flatMap((part) => part.steps);
}

export function hash(value: unknown): string {
  return createHash('sha256').update(typeof value === 'string' ? value : JSON.stringify(value)).digest('hex').slice(0, 16);
}

/**
 * What the capture depends on: everything the browser does, but not the narration. Editing `say` keeps the capture;
 * changing an action, a callout target or the app redoes it.
 */
export function captureKey(script: Script, baseUrl: string): string {
  return hash({
    v: 3,
    baseUrl,
    viewport: script.app.viewport,
    setup: script.app.setup ?? [],
    steps: allSteps(script).map((step) => ({ id: step.id, do: step.do, callout: step.callout?.target })),
  });
}
