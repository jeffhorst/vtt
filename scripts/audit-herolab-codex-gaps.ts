import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { DatabaseSync } from 'node:sqlite';

const HL_DATA_DIR =
  process.env.HL_DATA_DIR || 'C:\\ProgramData\\Hero Lab\\data\\pathfinder';
const POR_DIR = process.env.POR_DIR || process.argv[2] || '';
const PF1E_DB_PATH = path.resolve(process.cwd(), 'data', 'pf1e.sqlite');
const REPORT_DIR = path.resolve(process.cwd(), 'data', 'reports');

interface ZipEntry {
  name: string;
  compressionMethod: number;
  compressedSize: number;
  uncompressedSize: number;
  localHeaderOffset: number;
}

function readZipEntries(buf: Buffer): ZipEntry[] {
  // Find End of Central Directory record (0x06054b50)
  let eocd = -1;
  const minOffset = Math.max(0, buf.length - 65557);
  for (let i = buf.length - 22; i >= minOffset; i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd === -1) return [];

  const totalEntries = buf.readUInt16LE(eocd + 10);
  let offset = buf.readUInt32LE(eocd + 16);
  const entries: ZipEntry[] = [];

  for (let i = 0; i < totalEntries && offset + 46 <= buf.length; i++) {
    if (buf.readUInt32LE(offset) !== 0x02014b50) break;
    const compressionMethod = buf.readUInt16LE(offset + 10);
    const compressedSize = buf.readUInt32LE(offset + 20);
    const uncompressedSize = buf.readUInt32LE(offset + 24);
    const nameLen = buf.readUInt16LE(offset + 28);
    const extraLen = buf.readUInt16LE(offset + 30);
    const commentLen = buf.readUInt16LE(offset + 32);
    const localHeaderOffset = buf.readUInt32LE(offset + 42);
    const name = buf.toString('utf8', offset + 46, offset + 46 + nameLen);
    entries.push({
      name,
      compressionMethod,
      compressedSize,
      uncompressedSize,
      localHeaderOffset,
    });
    offset += 46 + nameLen + extraLen + commentLen;
  }
  return entries;
}

function extractZipEntryText(buf: Buffer, entry: ZipEntry): string | null {
  const lh = entry.localHeaderOffset;
  if (lh + 30 > buf.length || buf.readUInt32LE(lh) !== 0x04034b50) return null;
  const nameLen = buf.readUInt16LE(lh + 26);
  const extraLen = buf.readUInt16LE(lh + 28);
  const dataStart = lh + 30 + nameLen + extraLen;
  const slice = buf.subarray(dataStart, dataStart + entry.compressedSize);
  if (entry.compressionMethod === 0) {
    return slice.toString('utf8');
  }
  if (entry.compressionMethod === 8) {
    try {
      return zlib.inflateRawSync(slice).toString('utf8');
    } catch {
      return null;
    }
  }
  return null;
}

function decodeXmlEntities(s: string): string {
  return s
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_m, n) => String.fromCharCode(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_m, h) =>
      String.fromCharCode(parseInt(h, 16))
    );
}

function normalizeName(raw: string): string {
  return decodeXmlEntities(raw)
    .toLowerCase()
    .replace(/\([^)]*\)/g, ' ') // strip parenthetical qualifiers like (Longsword), (3pp), (Combat)
    .replace(/\[[^\]]*\]/g, ' ')
    .replace(/['’`]/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

function normalizeStrict(raw: string): string {
  return decodeXmlEntities(raw)
    .toLowerCase()
    .replace(/['’`]/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

function getAttr(tagStr: string, attr: string): string {
  const re = new RegExp(`\\b${attr}="([^"]*)"`, 'i');
  const m = tagStr.match(re);
  return m ? decodeXmlEntities(m[1]).trim() : '';
}

function extractTagAttrs(
  xml: string,
  tagName: string,
  attrName = 'name'
): string[] {
  const out: string[] = [];
  const re = new RegExp(`<${tagName}\\b([^>]*)/?>`, 'gi');
  let m: RegExpExecArray | null;
  while ((m = re.exec(xml)) !== null) {
    const val = getAttr(m[1], attrName);
    if (val) out.push(val);
  }
  return out;
}

function extractSectionXml(xml: string, sectionTag: string): string {
  const re = new RegExp(
    `<${sectionTag}\\b[^>]*>([\\s\\S]*?)</${sectionTag}>`,
    'i'
  );
  const m = xml.match(re);
  return m ? m[1] : '';
}

interface CodexIndex {
  byCategory: Map<string, Set<string>>;
  byCategoryStrict: Map<string, Set<string>>;
  allNormalized: Set<string>;
  allStrict: Set<string>;
  categoryStats: Array<{
    category: string;
    total: number;
    structured: number;
    withSourceHint: number;
  }>;
  totalRules: number;
}

function loadCodexIndex(): CodexIndex {
  const db = new DatabaseSync(PF1E_DB_PATH, { readOnly: true });
  const rows = db
    .prepare(
      'SELECT category, title, structured_json, content_html FROM pf1e_rules'
    )
    .all() as Array<{
    category: string;
    title: string;
    structured_json: string;
    content_html: string;
  }>;

  const byCategory = new Map<string, Set<string>>();
  const byCategoryStrict = new Map<string, Set<string>>();
  const allNormalized = new Set<string>();
  const allStrict = new Set<string>();
  const statsMap = new Map<
    string,
    { total: number; structured: number; withSourceHint: number }
  >();

  const sourceRe =
    /(?:^|>|\s)(?:Source|PZO\d+|Pathfinder\s+(?:Roleplaying Game|Player Companion|Campaign Setting|Adventure Path|Module|Unchained))/i;

  for (const r of rows) {
    const cat = r.category || 'unknown';
    if (!byCategory.has(cat)) byCategory.set(cat, new Set());
    if (!byCategoryStrict.has(cat)) byCategoryStrict.set(cat, new Set());
    const st = statsMap.get(cat) ?? {
      total: 0,
      structured: 0,
      withSourceHint: 0,
    };
    st.total++;
    if (r.structured_json && r.structured_json.length > 2) st.structured++;
    if (r.content_html && sourceRe.test(r.content_html.slice(0, 4000))) {
      st.withSourceHint++;
    }
    statsMap.set(cat, st);

    const norm = normalizeName(r.title);
    const strict = normalizeStrict(r.title);
    if (norm) {
      byCategory.get(cat)!.add(norm);
      allNormalized.add(norm);
      // Also index "Ghoul, Leng" -> "leng ghoul"
      if (r.title.includes(',')) {
        const parts = r.title.split(',').map((p) => p.trim());
        if (parts.length === 2) {
          const flipped = normalizeName(`${parts[1]} ${parts[0]}`);
          if (flipped) {
            byCategory.get(cat)!.add(flipped);
            allNormalized.add(flipped);
          }
        }
      }
    }
    if (strict) {
      byCategoryStrict.get(cat)!.add(strict);
      allStrict.add(strict);
    }
  }

  db.close();

  const categoryStats = Array.from(statsMap.entries())
    .map(([category, s]) => ({ category, ...s }))
    .sort((a, b) => b.total - a.total);

  return {
    byCategory,
    byCategoryStrict,
    allNormalized,
    allStrict,
    categoryStats,
    totalRules: rows.length,
  };
}

function isInCodex(
  codex: CodexIndex,
  name: string,
  preferredCategories: string[]
): { matched: boolean; matchedIn: string | null } {
  const norm = normalizeName(name);
  const strict = normalizeStrict(name);
  if (!norm) return { matched: true, matchedIn: null };

  // Strip common Hero Lab quantity/enhancement prefixes like "+1 ", "+2 ", "Masterwork "
  const cleanedNorm = norm
    .replace(/^\d+\s+/, '')
    .replace(/^(masterwork|mwk|alchemical silver|cold iron|adamantine|mithral)\s+/, '')
    .trim();

  for (const cat of preferredCategories) {
    const set = codex.byCategory.get(cat);
    const strictSet = codex.byCategoryStrict.get(cat);
    if (
      strictSet?.has(strict) ||
      set?.has(norm) ||
      (cleanedNorm && set?.has(cleanedNorm))
    ) {
      return { matched: true, matchedIn: cat };
    }
  }

  if (
    codex.allStrict.has(strict) ||
    codex.allNormalized.has(norm) ||
    (cleanedNorm && codex.allNormalized.has(cleanedNorm))
  ) {
    return { matched: true, matchedIn: 'other' };
  }

  return { matched: false, matchedIn: null };
}

function main(): void {
  console.log('Loading Codex index from', PF1E_DB_PATH);
  const codex = loadCodexIndex();
  console.log(`Loaded ${codex.totalRules} Codex rules.`);

  // 1. Inventory Hero Lab data directory
  const hlFiles = fs.existsSync(HL_DATA_DIR)
    ? fs.readdirSync(HL_DATA_DIR, { withFileTypes: true })
    : [];
  const pkgFiles = hlFiles
    .filter((f) => f.isFile() && f.name.toLowerCase().endsWith('.pkg'))
    .map((f) => f.name)
    .sort();
  const stockFiles = hlFiles
    .filter((f) => f.isFile() && f.name.toLowerCase().endsWith('.stock'))
    .map((f) => f.name)
    .sort();
  const userFiles = hlFiles
    .filter((f) => f.isFile() && f.name.toLowerCase().endsWith('.user'))
    .map((f) => f.name)
    .sort();
  const hlzFiles = hlFiles
    .filter((f) => f.isFile() && f.name.toLowerCase().endsWith('.hlz'))
    .map((f) => f.name)
    .sort();

  // 2. Parse all .stock files (index.xml -> character names)
  interface StockGapSummary {
    file: string;
    totalChars: number;
    matchedChars: number;
    missingChars: string[];
  }
  const stockSummaries: StockGapSummary[] = [];
  let totalStockChars = 0;
  let totalStockMatched = 0;
  const uniqueStockMissing = new Map<string, string[]>();

  for (const sf of stockFiles) {
    const full = path.join(HL_DATA_DIR, sf);
    const buf = fs.readFileSync(full);
    const entries = readZipEntries(buf);
    const idxEntry = entries.find((e) => e.name.toLowerCase() === 'index.xml');
    if (!idxEntry) continue;
    const xml = extractZipEntryText(buf, idxEntry);
    if (!xml) continue;
    const charsSection = extractSectionXml(xml, 'characters');
    const names = extractTagAttrs(charsSection, 'character', 'name');
    let matched = 0;
    const missing: string[] = [];
    for (const n of names) {
      totalStockChars++;
      const res = isInCodex(codex, n, ['bestiary']);
      if (res.matched) {
        matched++;
        totalStockMatched++;
      } else {
        missing.push(n);
        const key = normalizeStrict(n);
        if (!uniqueStockMissing.has(key)) {
          uniqueStockMissing.set(key, [n, sf]);
        }
      }
    }
    stockSummaries.push({
      file: sf,
      totalChars: names.length,
      matchedChars: matched,
      missingChars: missing,
    });
  }

  // 3. Parse all .user files
  const userThings: Array<{
    file: string;
    id: string;
    name: string;
    compset: string;
    inCodex: boolean;
  }> = [];
  for (const uf of userFiles) {
    const xml = fs.readFileSync(path.join(HL_DATA_DIR, uf), 'utf8');
    const re = /<thing\b([^>]*)>/gi;
    let m: RegExpExecArray | null;
    while ((m = re.exec(xml)) !== null) {
      const id = getAttr(m[1], 'id');
      const name = getAttr(m[1], 'name');
      const compset = getAttr(m[1], 'compset');
      if (!name) continue;
      const res = isInCodex(codex, name, ['magic-items', 'equipment', 'feats', 'traits', 'magic', 'races', 'classes']);
      userThings.push({ file: uf, id, name, compset, inCodex: res.matched });
    }
  }

  // 4. Parse all .por files in G:\My Drive\wpm
  const porFiles = fs.existsSync(POR_DIR)
    ? fs
        .readdirSync(POR_DIR)
        .filter((f) => f.toLowerCase().endsWith('.por'))
        .sort()
    : [];

  type PorEntityBucket =
    | 'races'
    | 'classes'
    | 'feats'
    | 'traits'
    | 'spells'
    | 'magicItems'
    | 'gear'
    | 'skills';

  const bucketTargets: Record<PorEntityBucket, string[]> = {
    races: ['races'],
    classes: ['classes'],
    feats: ['feats'],
    traits: ['traits'],
    spells: ['magic'],
    magicItems: ['magic-items', 'equipment'],
    gear: ['equipment', 'magic-items'],
    skills: ['skills'],
  };

  const porEntityMap: Record<
    PorEntityBucket,
    Map<string, { name: string; matched: boolean; sources: Set<string> }>
  > = {
    races: new Map(),
    classes: new Map(),
    feats: new Map(),
    traits: new Map(),
    spells: new Map(),
    magicItems: new Map(),
    gear: new Map(),
    skills: new Map(),
  };

  const porCharacters: Array<{
    file: string;
    heroName: string;
    hasPortrait: boolean;
    xmlBytes: number;
  }> = [];

  function recordPorEntity(
    bucket: PorEntityBucket,
    rawName: string,
    porFile: string
  ): void {
    const cleaned = rawName.trim();
    if (!cleaned) return;
    const key = normalizeStrict(cleaned);
    if (!key) return;
    const map = porEntityMap[bucket];
    let entry = map.get(key);
    if (!entry) {
      const res = isInCodex(codex, cleaned, bucketTargets[bucket]);
      entry = { name: cleaned, matched: res.matched, sources: new Set() };
      map.set(key, entry);
    }
    entry.sources.add(porFile);
  }

  for (const pf of porFiles) {
    const buf = fs.readFileSync(path.join(POR_DIR, pf));
    const entries = readZipEntries(buf);
    const hasPortrait = entries.some((e) =>
      /^images\/.+\.(png|jpg|jpeg|webp)$/i.test(e.name)
    );
    const xmlEntries = entries.filter((e) =>
      /^statblocks_xml\/.+\.xml$/i.test(e.name)
    );
    for (const xe of xmlEntries) {
      const xml = extractZipEntryText(buf, xe);
      if (!xml) continue;
      const charTagMatch = xml.match(/<character\b([^>]*)>/i);
      const heroName = charTagMatch
        ? getAttr(charTagMatch[1], 'name') || xe.name
        : xe.name;
      porCharacters.push({
        file: pf,
        heroName,
        hasPortrait,
        xmlBytes: xml.length,
      });

      for (const n of extractTagAttrs(xml, 'race', 'name')) {
        recordPorEntity('races', n, pf);
      }
      for (const n of extractTagAttrs(
        extractSectionXml(xml, 'classes'),
        'class',
        'name'
      )) {
        recordPorEntity('classes', n, pf);
      }
      for (const n of extractTagAttrs(
        extractSectionXml(xml, 'feats'),
        'feat',
        'name'
      )) {
        recordPorEntity('feats', n, pf);
      }
      for (const n of extractTagAttrs(
        extractSectionXml(xml, 'traits'),
        'trait',
        'name'
      )) {
        recordPorEntity('traits', n, pf);
      }
      for (const sec of [
        'spellsknown',
        'spellsmemorized',
        'spellbook',
        'spelllike',
      ]) {
        for (const n of extractTagAttrs(
          extractSectionXml(xml, sec),
          'spell',
          'name'
        )) {
          recordPorEntity('spells', n, pf);
        }
      }
      for (const n of extractTagAttrs(
        extractSectionXml(xml, 'magicitems'),
        'item',
        'name'
      )) {
        recordPorEntity('magicItems', n, pf);
      }
      for (const n of extractTagAttrs(
        extractSectionXml(xml, 'gear'),
        'item',
        'name'
      )) {
        recordPorEntity('gear', n, pf);
      }
      for (const n of extractTagAttrs(
        extractSectionXml(xml, 'skills'),
        'skill',
        'name'
      )) {
        recordPorEntity('skills', n, pf);
      }
    }
  }

  // 5. Build JSON & Markdown reports
  fs.mkdirSync(REPORT_DIR, { recursive: true });

  const porBucketSummary = (
    Object.keys(porEntityMap) as PorEntityBucket[]
  ).map((bucket) => {
    const all = Array.from(porEntityMap[bucket].values());
    const missing = all
      .filter((x) => !x.matched)
      .map((x) => ({ name: x.name, files: Array.from(x.sources) }))
      .sort((a, b) => a.name.localeCompare(b.name));
    return {
      bucket,
      uniqueTotal: all.length,
      matched: all.length - missing.length,
      missingCount: missing.length,
      missing,
    };
  });

  const topGapStocks = [...stockSummaries]
    .sort((a, b) => b.missingChars.length - a.missingChars.length)
    .slice(0, 30);

  const reportJson = {
    generatedAt: new Date().toISOString(),
    paths: {
      hlDataDir: HL_DATA_DIR,
      porDir: POR_DIR,
      codexDb: PF1E_DB_PATH,
    },
    inventory: {
      codexTotalRules: codex.totalRules,
      hlPkgCount: pkgFiles.length,
      hlStockCount: stockFiles.length,
      hlHlzCount: hlzFiles.length,
      hlUserCount: userFiles.length,
      porFilesCount: porFiles.length,
      porCharactersCount: porCharacters.length,
    },
    codexStructuralReadiness: codex.categoryStats,
    porCharacters,
    porEntityGaps: porBucketSummary,
    userFileThings: userThings,
    stockPortfolioSummary: {
      stockFilesParsed: stockSummaries.length,
      totalCharacters: totalStockChars,
      matchedCharacters: totalStockMatched,
      missingCharacters: totalStockChars - totalStockMatched,
      uniqueMissingCount: uniqueStockMissing.size,
      topGapStocks: topGapStocks.map((s) => ({
        file: s.file,
        totalChars: s.totalChars,
        matchedChars: s.matchedChars,
        missingCount: s.missingChars.length,
        sampleMissing: s.missingChars.slice(0, 15),
      })),
    },
    installedPkgFiles: pkgFiles,
  };

  const jsonPath = path.join(REPORT_DIR, 'herolab-codex-gap-report.json');
  fs.writeFileSync(jsonPath, JSON.stringify(reportJson, null, 2), 'utf8');

  // Markdown report
  const md: string[] = [];
  md.push('# Hero Lab vs. VTT Codex Gap Audit Report');
  md.push('');
  md.push(`Generated: \`${reportJson.generatedAt}\``);
  md.push('');
  md.push('## 1. Inventory Summary');
  md.push('');
  md.push('| Source | Count | Notes |');
  md.push('| --- | ---: | --- |');
  md.push(`| VTT Codex (\`data/pf1e.sqlite\`) | ${codex.totalRules.toLocaleString()} | 13 categories |`);
  md.push(`| Hero Lab \`.stock\` portfolios | ${stockFiles.length} | ${totalStockChars.toLocaleString()} total stock creatures/NPCs parsed |`);
  md.push(`| Hero Lab \`.pkg\` packages | ${pkgFiles.length} | Compiled binary packages (inventoried by filename/book) |`);
  md.push(`| Hero Lab \`.hlz\` archives | ${hlzFiles.length} | Core compiled archives |`);
  md.push(`| Hero Lab \`.user\` files | ${userFiles.length} | ${userThings.length} custom thing(s) parsed |`);
  md.push(`| Party \`.por\` files (\`G:\\My Drive\\wpm\`) | ${porFiles.length} | ${porCharacters.length} character XMLs (${porCharacters.filter((c) => c.hasPortrait).length} with portraits) |`);
  md.push('');

  md.push('## 2. Codex Structural Readiness (Wizard Readiness)');
  md.push('');
  md.push('Entries that exist in `pf1e.sqlite` as HTML but lack `structured_json` or parsed source citations needed by the Creation/Editor Wizards:');
  md.push('');
  md.push('| Category | Total Entries | Has `structured_json` | Unstructured Gap | Has Source Citation Hint |');
  md.push('| --- | ---: | ---: | ---: | ---: |');
  for (const c of codex.categoryStats) {
    const gap = c.total - c.structured;
    md.push(
      `| \`${c.category}\` | ${c.total.toLocaleString()} | ${c.structured.toLocaleString()} | ${gap.toLocaleString()} | ${c.withSourceHint.toLocaleString()} |`
    );
  }
  md.push('');

  md.push('## 3. Party `.por` Entities vs. Codex (`G:\\My Drive\\wpm`)');
  md.push('');
  md.push('| Entity Type | Unique in `.por` | Matched in Codex | Missing from Codex |');
  md.push('| --- | ---: | ---: | ---: |');
  for (const b of porBucketSummary) {
    md.push(
      `| ${b.bucket} | ${b.uniqueTotal} | ${b.matched} | **${b.missingCount}** |`
    );
  }
  md.push('');

  for (const b of porBucketSummary) {
    if (b.missing.length === 0) continue;
    md.push(`### Missing \`${b.bucket}\` (${b.missing.length})`);
    for (const item of b.missing) {
      md.push(`- **${item.name}** _(in ${item.files.join(', ')})_`);
    }
    md.push('');
  }

  md.push('## 4. Custom `.user` File Items vs. Codex');
  md.push('');
  if (userThings.length === 0) {
    md.push('_No `.user` things found._');
  } else {
    for (const ut of userThings) {
      md.push(
        `- **${ut.name}** (\`${ut.id}\`, compset \`${ut.compset}\`, file \`${ut.file}\`) — ${ut.inCodex ? 'Matched in Codex' : '**Missing from Codex**'}`
      );
    }
  }
  md.push('');

  md.push('## 5. Hero Lab `.stock` Portfolios vs. Codex Bestiary');
  md.push('');
  const pct =
    totalStockChars > 0
      ? ((totalStockMatched / totalStockChars) * 100).toFixed(1)
      : '0.0';
  md.push(
    `- Parsed **${stockSummaries.length}** `.concat(
      `\`.stock\` files containing **${totalStockChars.toLocaleString()}** creatures/NPCs.`
    )
  );
  md.push(
    `- Matched in Codex: **${totalStockMatched.toLocaleString()}** (${pct}%)`
  );
  md.push(
    `- Missing from Codex: **${(totalStockChars - totalStockMatched).toLocaleString()}** (**${uniqueStockMissing.size.toLocaleString()}** unique names — primarily named AP NPCs, 3PP bestiaries, and templated stock variants).`
  );
  md.push('');
  md.push('### Top 25 `.stock` Files by Unmatched Entries');
  md.push('');
  md.push('| `.stock` File | Total | Matched | Missing | Sample Missing |');
  md.push('| --- | ---: | ---: | ---: | --- |');
  for (const s of topGapStocks.slice(0, 25)) {
    const sample = s.missingChars.slice(0, 5).join(', ');
    md.push(
      `| ${s.file} | ${s.totalChars} | ${s.matchedChars} | ${s.missingChars.length} | ${sample} |`
    );
  }
  md.push('');

  md.push('## 6. Installed Hero Lab `.pkg` Source Packages (192 total)');
  md.push('');
  md.push(
    'These compiled `.pkg` packages indicate which Paizo & 3PP books are installed in Hero Lab and should be represented in the Codex `source_book` filter:'
  );
  md.push('');
  md.push('```text');
  md.push(pkgFiles.join('\n'));
  md.push('```');
  md.push('');

  const mdPath = path.join(REPORT_DIR, 'herolab-codex-gap-report.md');
  fs.writeFileSync(mdPath, md.join('\n'), 'utf8');

  console.log('Wrote Markdown report:', mdPath);
  console.log('Wrote JSON report:', jsonPath);
  console.log('--- QUICK SUMMARY ---');
  console.log(
    `Stock portfolios: ${totalStockMatched}/${totalStockChars} matched (${pct}%), ${uniqueStockMissing.size} unique missing`
  );
  for (const b of porBucketSummary) {
    console.log(
      `POR ${b.bucket}: ${b.matched}/${b.uniqueTotal} matched (${b.missingCount} missing)`
    );
  }
}

main();
