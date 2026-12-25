/** The forms of a dashboard page as a person without scripts can send them. Nothing else can be pressed. */

export interface OfferedForm {
  /** What is sent whatever is chosen. */
  hidden: Array<[name: string, value: string]>;
  /** The boxes to tick, inside the form or tied to it by its id. */
  choices: Array<{ name: string; value: string; label: string }>;
  /** The buttons that send it, each with the address it goes to. */
  buttons: Array<{ text: string; action: string }>;
}

const unescaped = (text: string): string =>
  text.replace(/&(lt|gt|quot|#39|#x27|amp);/g, (_, name: string) => ({ lt: '<', gt: '>', quot: '"', amp: '&' })[name] ?? "'");
const attributesOf = (tag: string): Record<string, string> =>
  Object.fromEntries([...tag.matchAll(/([\w-]+)="([^"]*)"/g)].map(([, name, value]) => [name, unescaped(value!)]));

export function formsOf(html: string): OfferedForm[] {
  const main = html.slice(html.indexOf('<main'), html.indexOf('</main>')).replace(/<script[\s\S]*?<\/script>/g, '');
  const boxes = [...main.matchAll(/<input\b[^>]*type="checkbox"[^>]*>/g)].map(([tag]) => attributesOf(tag));
  const allButtons = (html: string) => [...html.matchAll(/<button\b([^>]*)>([^<]*)<\/button>/g)].map(([, button, text]) => ({ ...attributesOf(button!), text: text! }) as Record<string, string>);
  return [...main.matchAll(/<form\b([^>]*)>([\s\S]*?)<\/form>/g)].map(([, tag, body]) => {
    const { id, action = '' } = attributesOf(tag!);
    const inputs = [...body!.matchAll(/<input\b[^>]*>/g)].map(([input]) => attributesOf(input));
    const buttons = [...allButtons(body!).filter((button) => !button.form || button.form === id), ...(id ? allButtons(main.replace(body!, '')).filter((button) => button.form === id) : [])];
    return {
      hidden: inputs.filter((input) => input.type === 'hidden').map(({ name, value }): [string, string] => [name!, value ?? '']),
      choices: [...inputs.filter((input) => input.type === 'checkbox'), ...boxes.filter((box) => id && box.form === id)].map((box) => ({
        name: box.name!, value: box.value!, label: box['aria-label'] ?? '',
      })),
      buttons: buttons.filter((button) => button.type !== 'button').map((button) => ({ text: button.text!, action: button.formaction ?? action })),
    };
  });
}

type Visit = (user: string, path: string, form?: URLSearchParams) => Promise<Response>;

/** Ticks the boxes that `choose` wants and presses the button, all of which have to be on the page at `path`. */
export async function press(visit: Visit, user: string, path: string, button: string, choose: (label: string) => boolean = () => true): Promise<Response> {
  const html = await (await visit(user, path)).text();
  const form = formsOf(html).find(({ buttons }) => buttons.some(({ text }) => text === button));
  if (!form) throw new Error(`there is no button "${button}" on ${path}`);
  const chosen = form.choices.filter(({ label }) => choose(label)).map(({ name, value }): [string, string] => [name, value]);
  return visit(user, form.buttons.find(({ text }) => text === button)!.action, new URLSearchParams([...form.hidden, ...chosen]));
}
