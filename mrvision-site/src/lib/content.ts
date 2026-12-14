import type { ImageMetadata } from 'astro';
import site from '../data/site.json';
import servicesRaw from '../data/services.json';
import projectsRaw from '../data/projects.json';
import clientsRaw from '../data/clients.json';
import teamRaw from '../data/team.json';
import pagesRaw from '../data/pages.json';

const files = import.meta.glob<{ default: ImageMetadata }>('../assets/site/*.{png,jpg,jpeg}', { eager: true });

/** Look up an exported image by file name. */
export function img(name?: string | null): ImageMetadata | undefined {
  return name ? files[`../assets/site/${name}`]?.default : undefined;
}

const corrections = site.corrections as Record<string, string>;
/** Apply the confirmed spelling corrections listed in site.json. */
export const fix = (s: string) => corrections[s] ?? s;

export const plain = (html: string) =>
  html.replace(/<br\s*\/?>/g, ' ').replace(/<[^>]+>/g, ' ').replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim();

export const excerpt = (html: string, max = 150) => {
  const t = plain(html);
  if (t.length <= max) return t;
  return t.slice(0, t.lastIndexOf(' ', max)).replace(/[,;:.\s]+$/, '') + '…';
};

/** Title-case names that the old site stored in capitals; acronyms in brackets are kept. */
const smallWords = new Set(['and', 'of', 'for', 'the', 'in', 'to', 'at', 'on']);
export const titleCase = (s: string) =>
  s === s.toUpperCase() && /[A-Z]{4}/.test(s)
    ? s.toLowerCase().replace(/(^|[\s/(&-])([a-z])/g, (_, a, b) => a + b.toUpperCase())
        .replace(/\b(And|Of|For|The|In|To|At|On)\b/g, (w, _a, i) => (i > 0 && smallWords.has(w.toLowerCase()) ? w.toLowerCase() : w))
        .replace(/\((\w+)\)/g, (_, a) => `(${a.toUpperCase()})`)
        .replace(/\b(Pha|Hse|Feed|Pmc)\b/g, (w) => w.toUpperCase())
    : s;

export const services = servicesRaw.map((s) => ({ ...s, title: titleCase(s.title) }));
export const serviceGroups = [...new Set(services.flatMap((s) => s.tags))];

export const clients = clientsRaw.map((c) => ({ ...c, name: fix(c.name) }));
const clientName = new Map(clients.map((c) => [c.slug, c.name]));

export const projects = projectsRaw.map((p) => {
  const periodFact = p.facts.find((f) => f.label === 'Period')?.value;
  const period = periodFact || p.highlight.replace(/^Period\s*:?\s*/i, '') || '';
  return {
    ...p,
    tags: p.tags.map(titleCase),
    clients: p.clients.map((c) => ({ slug: c.slug, name: clientName.get(c.slug) ?? fix(c.name) })),
    period,
    place: p.facts.find((f) => f.label === 'Place')?.value ?? '',
  };
});
export const projectTags = [...new Set(projects.flatMap((p) => p.tags))];

export const team = teamRaw.map((t) => ({ ...t, name: fix(t.name) }));
export const pages = pagesRaw as Record<string, { title: string; body: string; banner: string | null; bannerTitle: string; bannerSub: string }>;
export { site };
