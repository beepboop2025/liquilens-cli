/**
 * The instrument from liquilens.in/sample/ in text: one co-operative bank under everything that reaches it, on one
 * clock. The site publishes each year as a height in eight steps and as words, never as a figure, so this draws a
 * shape and says a place in the record. It computes nothing.
 */

export interface InstrumentLine {
  id: string;
  layer: string;
  name: string;
  /** Drawn around a middle, such as rain against normal, not from a floor. */
  around_normal: boolean;
  /** One per year: 1 to 8, or null where the record has nothing. */
  steps: (number | null)[];
  says: string[];
}

export interface Instrument {
  schema: string;
  title: string;
  about: string;
  limits: string;
  sources: string;
  page: string;
  read_on: string;
  years: string[];
  opens_at: number;
  drought: number[];
  layers: { id: string; name: string; colour: string }[];
  lines: InstrumentLine[];
  says: [string, string][];
  stories: { at: number; year: string; title: string; text: string; page: string }[];
}

const BLOCKS = " ▁▂▃▄▅▆▇█";
export const NAME_WIDTH = 22;

/** Refuse anything but the shape this draws; a changed file must not become a wrong picture. */
export function readInstrument(value: unknown): Instrument {
  const it = value as Instrument;
  const count = Array.isArray(it?.years) ? it.years.length : 0;
  const within = (n: unknown): n is number => Number.isInteger(n) && (n as number) >= 0 && (n as number) < count;
  const whole =
    it?.schema === "liquilens.instrument.v1" &&
    count > 0 &&
    [it.title, it.about, it.limits, it.sources, it.page].every((text) => typeof text === "string") &&
    within(it.opens_at) &&
    Array.isArray(it.drought) && it.drought.every(within) &&
    Array.isArray(it.layers) &&
    Array.isArray(it.says) && it.says.length === count &&
    Array.isArray(it.stories) && it.stories.every((story) => within(story.at)) &&
    Array.isArray(it.lines) && it.lines.length > 0 &&
    it.lines.every((line) => line.steps?.length === count && line.says?.length === count &&
      line.steps.every((step) => step === null || (Number.isInteger(step) && step >= 1 && step <= 8)));
  if (!whole) throw new Error("the sample's file has a shape this version does not know; update with npm install -g liquilens");
  return it;
}

export function block(step: number | null): string {
  return BLOCKS[step ?? 0]!;
}

/** Which year a written one means: 2008-09, or 2008. Null when it is not on the clock. */
export function yearAt(it: Instrument, text: string): number | null {
  const at = it.years.findIndex((year) => year === text || year.slice(0, 4) === text);
  return at < 0 ? null : at;
}

/** Columns for a year: two when they fit beside the names, else one. */
export function columnsPerYear(it: Instrument, width: number): number {
  return width >= NAME_WIDTH + 2 * it.years.length + 1 ? 2 : 1;
}

/** Calendar years under the lines, each label starting at its own column. */
export function axis(it: Instrument, wide: number): string {
  let out = "";
  it.years.forEach((year, i) => {
    if (Number(year.slice(0, 4)) % 5 === 0 && out.length <= i * wide) out = out.padEnd(i * wide) + year.slice(0, 4);
  });
  return out;
}

function wrap(text: string, width: number): string[] {
  const lines = [""];
  for (const word of text.split(" ")) {
    const last = lines[lines.length - 1]!;
    if (last && last.length + 1 + word.length > width) lines.push(word);
    else lines[lines.length - 1] = last ? `${last} ${word}` : word;
  }
  return lines;
}

/** The whole instrument as plain text, resting on one year. */
export function renderInstrument(it: Instrument, at: number, width: number): string {
  const wide = columnsPerYear(it, width);
  const [title, sentence] = it.says[at]!;
  const out = [`LIQUILENS · ${it.title}`, ...wrap(it.about, width), "", `${it.years[at]}: ${title}`, ...wrap(sentence, width)];
  const beside = NAME_WIDTH + wide * it.years.length + 2;
  let layer = "";
  for (const line of it.lines) {
    if (line.layer !== layer) {
      layer = line.layer;
      out.push("", it.layers.find((one) => one.id === layer)?.name ?? layer);
    }
    const drawn = `  ${line.name}`.padEnd(NAME_WIDTH) + line.steps.map((step) => block(step).repeat(wide)).join("");
    const says = line.says[at]!;
    out.push(beside + says.length <= width ? `${drawn}  ${says}` : drawn);
  }
  const marks = it.years.map((_, i) => (i === at ? "^" : it.drought.includes(i) ? "·" : " ").repeat(wide)).join("");
  out.push(" ".repeat(NAME_WIDTH) + marks.trimEnd(), " ".repeat(NAME_WIDTH) + axis(it, wide));
  out.push("", "^ marks the year. · marks a declared drought.", ...wrap(it.limits, width), "", "Other years with a story:");
  for (const story of it.stories) out.push(`  liquilens sample --year ${story.year}   ${story.title}`);
  out.push("", it.sources);
  return out.join("\n");
}
