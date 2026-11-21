import fs from 'node:fs';
import path from 'node:path';
import { pf1eDb, PF1E_DB_PATH } from '../server/pf1eDb.js';

interface SearchIndexEntry {
  t: string; // title
  u: string; // url path
  c: string; // category
}

interface ParsedRaceTrait {
  name: string;
  description: string;
}

interface ParsedRaceStructured {
  kind: 'race';
  abilityMods: Record<string, number>;
  anyAbilityBonus?: number;
  size?: string;
  creatureType?: string;
  baseSpeedFt?: number;
  slowAndSteady?: boolean;
  senses: string[];
  languages?: string;
  traits: ParsedRaceTrait[];
}

const SITE_DIR = path.resolve(process.cwd(), 'tempData', 'd20pfsrd', 'site');
const INDEX_PATH = path.join(SITE_DIR, 'offline_search_index.json');

function decodeHtmlEntities(str: string): string {
  return str
    .replace(/&#(\d+);/g, (_, code) => String.fromCharCode(Number(code)))
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) =>
      String.fromCharCode(parseInt(hex, 16))
    )
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&ndash;/g, '–')
    .replace(/&mdash;/g, '—');
}

function stripTags(html: string): string {
  return decodeHtmlEntities(
    html
      .replace(/<script[\s\S]*?<\/script>/gi, ' ')
      .replace(/<style[\s\S]*?<\/style>/gi, ' ')
      .replace(/<[^>]+>/g, ' ')
  )
    .replace(/\s+/g, ' ')
    .trim();
}

function extractArticleHtml(fullHtml: string): string {
  const cleaned = fullHtml
    .replace(/<script[\s\S]*?<\/script>/gi, '')
    .replace(/<style[\s\S]*?<\/style>/gi, '');

  const articleMatch =
    cleaned.match(
      /<div[^>]*class="[^"]*article-content[^"]*"[^>]*>([\s\S]*?)<\/div>\s*(?:<\/article>|<footer|<div[^>]*class="[^"]*(?:sidebar|comments|footer))/i
    ) ||
    cleaned.match(/<article[^>]*>([\s\S]*?)<\/article>/i) ||
    cleaned.match(/<main[^>]*>([\s\S]*?)<\/main>/i) ||
    cleaned.match(/<body[^>]*>([\s\S]*?)<\/body>/i);

  return (articleMatch ? articleMatch[1] : cleaned).trim();
}

function parseRaceStructured(html: string): ParsedRaceStructured | null {
  if (
    !/Standard Racial Traits/i.test(html) &&
    !/Ability Score Modifiers/i.test(html)
  ) {
    return null;
  }

  const startIdx = html.search(/Standard Racial Traits/i);
  const section = startIdx !== -1 ? html.slice(startIdx, startIdx + 20000) : html;

  const listItems: Array<{ name: string; text: string }> = [];
  const liRegex = /<li[^>]*>([\s\S]*?)<\/li>/gi;
  let m: RegExpExecArray | null;
  while ((m = liRegex.exec(section)) !== null) {
    const rawLi = m[1];
    const boldMatch = rawLi.match(/^<(?:b|strong)[^>]*>([\s\S]*?)<\/(?:b|strong)>\s*:?\s*([\s\S]*)$/i);
    if (boldMatch) {
      const name = stripTags(boldMatch[1]).replace(/:$/, '').trim();
      const text = stripTags(boldMatch[2]).trim();
      if (name) listItems.push({ name, text });
    }
  }

  if (listItems.length === 0) return null;

  const abilityMods: Record<string, number> = {};
  let anyAbilityBonus: number | undefined;
  let size: string | undefined;
  let creatureType: string | undefined;
  let baseSpeedFt: number | undefined;
  let slowAndSteady = false;
  const senses: string[] = [];
  let languages: string | undefined;
  const traits: ParsedRaceTrait[] = [];

  const abilMap: Array<[RegExp, string]> = [
    [/Strength/i, 'str'],
    [/Dexterity/i, 'dex'],
    [/Constitution/i, 'con'],
    [/Intelligence/i, 'int'],
    [/Wisdom/i, 'wis'],
    [/Charisma/i, 'cha'],
  ];

  for (const item of listItems) {
    const lowerName = item.name.toLowerCase();
    if (lowerName.includes('ability score')) {
      const modRegex = /([+\-–−]\d+)\s+(?:to\s+)?(Strength|Dexterity|Constitution|Intelligence|Wisdom|Charisma)/gi;
      let am: RegExpExecArray | null;
      while ((am = modRegex.exec(item.text)) !== null) {
        const valStr = am[1].replace(/[–−]/g, '-');
        const val = parseInt(valStr, 10);
        for (const [rx, key] of abilMap) {
          if (rx.test(am[2])) {
            abilityMods[key] = val;
            break;
          }
        }
      }
      const anyMatch = item.text.match(
        /([+\-–−]\d+)\s+(?:bonus\s+)?to\s+one\s+ability\s+score/i
      );
      if (anyMatch) {
        anyAbilityBonus = parseInt(anyMatch[1].replace(/[–−]/g, '-'), 10);
      }
    } else if (lowerName === 'size') {
      const szMatch = item.text.match(
        /\b(Fine|Diminutive|Tiny|Small|Medium|Large|Huge|Gargantuan|Colossal)\b/i
      );
      if (szMatch) size = szMatch[1];
    } else if (lowerName === 'type') {
      creatureType = item.text;
    } else if (lowerName.includes('base speed') || lowerName === 'speed') {
      const spMatch = item.text.match(/(\d+)\s*feet/i);
      if (spMatch) baseSpeedFt = parseInt(spMatch[1], 10);
      if (/never modified by armor or encumbrance/i.test(item.text)) {
        slowAndSteady = true;
      }
    } else if (lowerName === 'languages') {
      languages = item.text;
    } else {
      if (
        lowerName.includes('darkvision') ||
        lowerName.includes('low-light vision')
      ) {
        const dvMatch = item.text.match(/(\d+)\s*feet/i);
        senses.push(
          dvMatch ? `${item.name} ${dvMatch[1]} ft.` : item.name
        );
      }
      traits.push({ name: item.name, description: item.text });
    }
  }

  return {
    kind: 'race',
    abilityMods,
    ...(anyAbilityBonus !== undefined ? { anyAbilityBonus } : {}),
    ...(size ? { size } : {}),
    ...(creatureType ? { creatureType } : {}),
    ...(baseSpeedFt !== undefined ? { baseSpeedFt } : {}),
    ...(slowAndSteady ? { slowAndSteady } : {}),
    senses,
    ...(languages ? { languages } : {}),
    traits,
  };
}

function main(): void {
  if (!fs.existsSync(INDEX_PATH)) {
    console.error(`Search index not found at ${INDEX_PATH}`);
    process.exit(1);
  }

  const rawIndex = fs.readFileSync(INDEX_PATH, 'utf8');
  const entries = JSON.parse(rawIndex) as SearchIndexEntry[];
  console.log(`Found ${entries.length} entries in offline_search_index.json`);

  const now = new Date().toISOString();
  const upsert = pf1eDb.prepare(`
    INSERT INTO pf1e_rules (
      slug, title, category, subcategory, summary, content_html,
      structured_json, source_path, is_custom, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)
    ON CONFLICT(slug) DO UPDATE SET
      title = excluded.title,
      category = excluded.category,
      subcategory = excluded.subcategory,
      summary = excluded.summary,
      content_html = excluded.content_html,
      structured_json = excluded.structured_json,
      source_path = excluded.source_path,
      updated_at = excluded.updated_at
  `);

  let imported = 0;
  let raceStructuredCount = 0;
  let skipped = 0;

  pf1eDb.exec('BEGIN');
  try {
    for (const entry of entries) {
      const cleanUrl = (entry.u || '').trim();
      if (!cleanUrl || cleanUrl === '/') {
        skipped++;
        continue;
      }

      const relParts = cleanUrl.replace(/^\/+|\/+$/g, '').split('/');
      const slug = relParts.join('/');
      const htmlPath = path.join(SITE_DIR, ...relParts, 'index.html');
      if (!fs.existsSync(htmlPath)) {
        skipped++;
        continue;
      }

      const rawHtml = fs.readFileSync(htmlPath, 'utf8');
      const contentHtml = extractArticleHtml(rawHtml);
      const plain = stripTags(contentHtml);
      const summary = plain.slice(0, 260);
      const title = decodeHtmlEntities(entry.t || relParts[relParts.length - 1]);
      const category = (entry.c || relParts[0] || 'general').toLowerCase();
      const subcategory = relParts.length > 1 ? relParts[1] : '';

      let structuredObj: Record<string, unknown> = {};
      if (category === 'races') {
        const parsedRace = parseRaceStructured(contentHtml);
        if (parsedRace) {
          structuredObj = parsedRace as unknown as Record<string, unknown>;
          raceStructuredCount++;
        }
      }

      upsert.run(
        slug,
        title,
        category,
        subcategory,
        summary,
        contentHtml,
        JSON.stringify(structuredObj),
        cleanUrl,
        now,
        now
      );
      imported++;
    }
    pf1eDb.exec('COMMIT');
  } catch (err) {
    pf1eDb.exec('ROLLBACK');
    throw err;
  }

  console.log(
    `Imported ${imported} PF1e rules into ${PF1E_DB_PATH} (${raceStructuredCount} structured races, ${skipped} skipped).`
  );
}

main();
