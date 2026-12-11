import { Compiler, CompilerOptions, JsonFileHandler, Story } from 'inkjs/full';
import type {
  AssetScope,
  Contact,
  FileCatalogEntry,
  PlayerPromptConfig,
  ScenarioIndexEntry,
  ScenarioLocale,
  ScenarioLocaleOverlay,
  ScenarioManifest,
  ScenarioTheme,
  ScenarioTimeFormats,
} from '../types/scenario';
import { normalizeScenarioLocale } from './locales';
import type { StoryStringCatalog } from './storyStrings';
import { normalizeScenarioPath } from './tagParser';

export class AuthRequiredError extends Error {
  constructor(message = 'Authentication required') {
    super(message);
    this.name = 'AuthRequiredError';
  }
}

export interface ScenarioVariantSummary {
  locale: ScenarioLocale;
  title: string;
  subtitle: string;
  description: string;
  playerPrompt?: PlayerPromptConfig;
  theme?: ScenarioTheme;
  isMultilingualOverlay: boolean;
}

export interface ScenarioSummary {
  id: string;
  defaultLocale: ScenarioLocale;
  availableLocales: ScenarioLocale[];
  variants: Record<ScenarioLocale, ScenarioVariantSummary>;
}

export interface LoadedScenarioBundle {
  manifest: ScenarioManifest;
  story: Story;
  compiledFrom: 'ink' | 'json';
  compilerWarnings: string[];
  strings: StoryStringCatalog;
}

function getScenariosBaseUrl(): string {
  const base = import.meta.env.BASE_URL || '/';
  const normalized = base.endsWith('/') ? base : `${base}/`;
  return `${normalized}scenarios`;
}

function stripSharedPrefix(rawPath: string): { isShared: boolean; cleanPath: string } {
  const trimmed = rawPath.trim();
  if (trimmed.startsWith('@shared/')) {
    return {
      isShared: true,
      cleanPath: normalizeScenarioPath(trimmed.slice('@shared/'.length)),
    };
  }
  return {
    isShared: false,
    cleanPath: normalizeScenarioPath(trimmed),
  };
}

export function resolveScenarioAssetUrl(
  scenarioId: string,
  relativePath: string,
  opts?: { locale?: ScenarioLocale; assetScope?: AssetScope }
): string {
  const scenariosBase = getScenariosBaseUrl();
  const { isShared, cleanPath } = stripSharedPrefix(relativePath);
  if (!isShared && opts?.assetScope === 'locale' && opts.locale) {
    const loc = normalizeScenarioLocale(opts.locale);
    return `${scenariosBase}/${encodeURIComponent(scenarioId)}/locales/${encodeURIComponent(loc)}/${cleanPath}`;
  }
  return `${scenariosBase}/${encodeURIComponent(scenarioId)}/${cleanPath}`;
}

export function resolveManifestAssetUrl(
  scenarioId: string,
  relativePath: string,
  manifest?: ScenarioManifest | null,
  explicitScope?: AssetScope
): string {
  const { isShared, cleanPath } = stripSharedPrefix(relativePath);
  if (isShared) {
    return resolveScenarioAssetUrl(scenarioId, cleanPath, { assetScope: 'root' });
  }

  const catalogMatch = manifest?.files.find(
    (f) => normalizeScenarioPath(f.path) === cleanPath
  );
  const scope: AssetScope =
    explicitScope ??
    catalogMatch?.assetScope ??
    (manifest?.isMultilingualOverlay ? 'locale' : 'root');

  return resolveScenarioAssetUrl(scenarioId, cleanPath, {
    locale: manifest?.resolvedLocale ?? manifest?.locale,
    assetScope: scope,
  });
}

export function resolveScenarioVariant(
  summary: ScenarioSummary,
  preferredLocale?: string | null
): ScenarioVariantSummary {
  const locales = summary.availableLocales;
  if (preferredLocale) {
    const norm = normalizeScenarioLocale(preferredLocale);
    if (summary.variants[norm]) {
      return summary.variants[norm];
    }
    const primary = norm.split('-')[0];
    const prefixMatch = locales.find(
      (loc) => loc === primary || loc.split('-')[0] === primary
    );
    if (prefixMatch && summary.variants[prefixMatch]) {
      return summary.variants[prefixMatch];
    }
  }

  if (summary.variants[summary.defaultLocale]) {
    return summary.variants[summary.defaultLocale];
  }
  const first = locales[0];
  return summary.variants[first];
}

function resolveTargetLocaleFromManifest(
  base: ScenarioManifest,
  requestedLocale?: string | null
): { defaultLocale: ScenarioLocale; locales: ScenarioLocale[]; targetLocale: ScenarioLocale } {
  const rawLocales = Array.isArray(base.locales) ? base.locales : [];
  const uniqueLocales = Array.from(
    new Set(rawLocales.map((l) => normalizeScenarioLocale(l)).filter(Boolean))
  );
  const rawDefault = base.defaultLocale
    ? normalizeScenarioLocale(base.defaultLocale)
    : uniqueLocales[0] ?? normalizeScenarioLocale(base.locale);
  const defaultLocale = uniqueLocales.includes(rawDefault)
    ? rawDefault
    : uniqueLocales[0] ?? rawDefault;

  if (uniqueLocales.length === 0) {
    return {
      defaultLocale,
      locales: [defaultLocale],
      targetLocale: defaultLocale,
    };
  }

  if (requestedLocale) {
    const norm = normalizeScenarioLocale(requestedLocale);
    if (uniqueLocales.includes(norm)) {
      return { defaultLocale, locales: uniqueLocales, targetLocale: norm };
    }
    const primary = norm.split('-')[0];
    const prefixMatch = uniqueLocales.find(
      (loc) => loc === primary || loc.split('-')[0] === primary
    );
    if (prefixMatch) {
      return { defaultLocale, locales: uniqueLocales, targetLocale: prefixMatch };
    }
  }

  return { defaultLocale, locales: uniqueLocales, targetLocale: defaultLocale };
}

export function mergeScenarioManifest(
  base: ScenarioManifest,
  overlay: ScenarioLocaleOverlay | null,
  targetLocale: ScenarioLocale
): ScenarioManifest {
  const normalizedTarget = normalizeScenarioLocale(targetLocale);

  if (!overlay) {
    const files: FileCatalogEntry[] = (base.files ?? []).map((f) => ({
      ...f,
      path: normalizeScenarioPath(f.path),
      assetScope: 'root',
    }));
    const theme: ScenarioTheme | undefined = base.theme
      ? { ...base.theme, wallpaperAssetScope: 'root' }
      : undefined;

    return {
      ...base,
      locale: normalizedTarget,
      defaultLocale: normalizedTarget,
      locales: [normalizedTarget],
      resolvedLocale: normalizedTarget,
      isMultilingualOverlay: false,
      storyScope: 'root',
      theme,
      files,
    };
  }

  const pickStr = (ov?: string, fallback?: string) =>
    typeof ov === 'string' && ov.trim().length > 0 ? ov : fallback ?? '';

  const rawOverlayStory =
    typeof overlay.storyFile === 'string' && overlay.storyFile.trim()
      ? overlay.storyFile.trim()
      : '';
  const storyScope: AssetScope = rawOverlayStory
    ? rawOverlayStory.startsWith('@shared/')
      ? 'root'
      : 'locale'
    : 'root';
  const resolvedStoryFile = rawOverlayStory
    ? stripSharedPrefix(rawOverlayStory).cleanPath
    : stripSharedPrefix(base.storyFile || 'story.ink').cleanPath;
  const resolvedStringsFile =
    typeof overlay.stringsFile === 'string' && overlay.stringsFile.trim()
      ? normalizeScenarioPath(overlay.stringsFile)
      : undefined;

  const theme: ScenarioTheme | undefined =
    base.theme || overlay.theme
      ? {
          ...base.theme,
          ...overlay.theme,
          wallpaperAssetScope: overlay.theme?.wallpaperImage ? 'locale' : 'root',
        }
      : undefined;

  const playerPrompt: PlayerPromptConfig | undefined =
    base.playerPrompt || overlay.playerPrompt
      ? {
          ...base.playerPrompt,
          ...overlay.playerPrompt,
        }
      : undefined;

  const timeFormats: ScenarioTimeFormats | undefined =
    base.timeFormats || overlay.timeFormats
      ? {
          ...base.timeFormats,
          ...overlay.timeFormats,
        }
      : undefined;

  const mergedContacts: Contact[] = (base.contacts ?? []).map((c) => ({ ...c }));
  for (const ov of overlay.contacts ?? []) {
    const existingIdx = mergedContacts.findIndex((c) => c.id === ov.id);
    if (existingIdx !== -1) {
      mergedContacts[existingIdx] = {
        ...mergedContacts[existingIdx],
        ...ov,
      };
    } else {
      mergedContacts.push({
        id: ov.id,
        name: ov.name || ov.id,
        role: ov.role || '',
        email: ov.email || `${ov.id}@dossier-os.local`,
        avatarColor: ov.avatarColor || '#0284c7',
        avatarInitials:
          ov.avatarInitials ||
          (ov.name || ov.id)
            .split(/\s+/)
            .map((p) => p[0] ?? '')
            .join('')
            .slice(0, 2)
            .toUpperCase(),
        pinned: ov.pinned,
        status: ov.status,
        hiddenByDefault: ov.hiddenByDefault,
      });
    }
  }

  const mergedFiles: FileCatalogEntry[] = (base.files ?? []).map((f) => ({
    ...f,
    path: normalizeScenarioPath(f.path),
    assetScope: 'root',
  }));

  for (const ov of overlay.files ?? []) {
    const { isShared, cleanPath } = stripSharedPrefix(ov.path);
    const existingIdx = mergedFiles.findIndex(
      (f) => normalizeScenarioPath(f.path) === cleanPath
    );
    if (existingIdx !== -1) {
      const existing = mergedFiles[existingIdx];
      mergedFiles[existingIdx] = {
        ...existing,
        ...ov,
        path: cleanPath,
        assetScope: isShared ? 'root' : ov.localAsset ? 'locale' : 'root',
      };
    } else {
      mergedFiles.push({
        ...(ov as FileCatalogEntry),
        path: cleanPath,
        assetScope: isShared ? 'root' : 'locale',
      });
    }
  }

  const uniqueLocales = Array.from(
    new Set(
      (Array.isArray(base.locales) && base.locales.length > 0
        ? base.locales
        : [normalizedTarget]
      ).map((l) => normalizeScenarioLocale(l))
    )
  );
  const rawDefault = base.defaultLocale
    ? normalizeScenarioLocale(base.defaultLocale)
    : uniqueLocales[0] ?? normalizedTarget;
  const defaultLocale = uniqueLocales.includes(rawDefault)
    ? rawDefault
    : uniqueLocales[0] ?? normalizedTarget;

  return {
    ...base,
    title: pickStr(overlay.title, base.title),
    subtitle: pickStr(overlay.subtitle, base.subtitle),
    description: pickStr(overlay.description, base.description),
    startTime: pickStr(overlay.startTime, base.startTime),
    startDate: pickStr(overlay.startDate, base.startDate) || undefined,
    liveClock: overlay.liveClock ?? base.liveClock,
    timeFormats,
    dayLabel: pickStr(overlay.dayLabel, base.dayLabel),
    storyFile: resolvedStoryFile,
    storyScope,
    stringsFile: resolvedStringsFile,
    locale: normalizedTarget,
    defaultLocale,
    locales: uniqueLocales,
    resolvedLocale: normalizedTarget,
    isMultilingualOverlay: true,
    theme,
    playerPrompt,
    showChatWaitingHints: overlay.showChatWaitingHints ?? base.showChatWaitingHints,
    contacts: mergedContacts,
    files: mergedFiles,
    initialNotes: overlay.initialNotes ?? base.initialNotes,
  };
}

function toVariantSummary(manifest: ScenarioManifest): ScenarioVariantSummary {
  const locale = normalizeScenarioLocale(manifest.resolvedLocale ?? manifest.locale);
  return {
    locale,
    title: manifest.title,
    subtitle: manifest.subtitle || '',
    description: manifest.description || '',
    playerPrompt: manifest.playerPrompt,
    theme: manifest.theme,
    isMultilingualOverlay: Boolean(manifest.isMultilingualOverlay),
  };
}

export async function fetchScenarioIndex(): Promise<ScenarioSummary[]> {
  const scenariosBase = getScenariosBaseUrl();
  const indexRes = await fetch(`${scenariosBase}/index.json`, { cache: 'no-store' });
  if (indexRes.status === 401) {
    throw new AuthRequiredError();
  }
  if (!indexRes.ok) {
    throw new Error(`Failed to fetch scenarios index (${indexRes.status})`);
  }

  const entries = (await indexRes.json()) as ScenarioIndexEntry[];
  const summaries = await Promise.all(
    entries.map(async (entry): Promise<ScenarioSummary> => {
      try {
        const manifestRes = await fetch(
          `${scenariosBase}/${encodeURIComponent(entry.id)}/scenario.json`,
          { cache: 'no-store' }
        );
        if (manifestRes.status === 401) {
          throw new AuthRequiredError();
        }
        if (!manifestRes.ok) {
          const fallbackLoc = 'en';
          return {
            id: entry.id,
            defaultLocale: fallbackLoc,
            availableLocales: [fallbackLoc],
            variants: {
              [fallbackLoc]: {
                locale: fallbackLoc,
                title: entry.title ?? entry.id,
                subtitle: 'Scenario pack',
                description: '',
                isMultilingualOverlay: false,
              },
            },
          };
        }

        const base = (await manifestRes.json()) as ScenarioManifest;
        const scenarioId = base.id || entry.id;

        if (Array.isArray(base.locales) && base.locales.length > 0) {
          const { defaultLocale, locales } = resolveTargetLocaleFromManifest(base);
          const variantEntries = await Promise.all(
            locales.map(async (loc): Promise<[ScenarioLocale, ScenarioVariantSummary]> => {
              try {
                const overlayRes = await fetch(
                  `${scenariosBase}/${encodeURIComponent(entry.id)}/locales/${encodeURIComponent(loc)}/scenario.json`,
                  { cache: 'no-store' }
                );
                if (overlayRes.status === 401) {
                  throw new AuthRequiredError();
                }
                if (!overlayRes.ok) {
                  const merged = mergeScenarioManifest(base, {}, loc);
                  return [loc, toVariantSummary(merged)];
                }
                const overlay = (await overlayRes.json()) as ScenarioLocaleOverlay;
                const merged = mergeScenarioManifest(
                  {
                    ...base,
                    id: scenarioId,
                    title: base.title || entry.title || entry.id,
                  },
                  overlay,
                  loc
                );
                return [loc, toVariantSummary(merged)];
              } catch (err) {
                if (err instanceof AuthRequiredError) {
                  throw err;
                }
                const merged = mergeScenarioManifest(
                  {
                    ...base,
                    id: scenarioId,
                    title: base.title || entry.title || entry.id,
                  },
                  {},
                  loc
                );
                return [loc, toVariantSummary(merged)];
              }
            })
          );

          return {
            id: scenarioId,
            defaultLocale,
            availableLocales: locales,
            variants: Object.fromEntries(variantEntries),
          };
        }

        const singleLocale = normalizeScenarioLocale(base.locale);
        const normalizedManifest = mergeScenarioManifest(
          {
            ...base,
            id: scenarioId,
            title: base.title || entry.title || entry.id,
          },
          null,
          singleLocale
        );
        return {
          id: scenarioId,
          defaultLocale: singleLocale,
          availableLocales: [singleLocale],
          variants: {
            [singleLocale]: toVariantSummary(normalizedManifest),
          },
        };
      } catch (err) {
        if (err instanceof AuthRequiredError) {
          throw err;
        }
        const fallbackLoc = 'en';
        return {
          id: entry.id,
          defaultLocale: fallbackLoc,
          availableLocales: [fallbackLoc],
          variants: {
            [fallbackLoc]: {
              locale: fallbackLoc,
              title: entry.title ?? entry.id,
              subtitle: 'Scenario pack',
              description: '',
              isMultilingualOverlay: false,
            },
          },
        };
      }
    })
  );

  return summaries;
}

function resolvePosixRelative(fromFile: string, includeTarget: string): string {
  const cleanTarget = includeTarget.trim().replace(/\\/g, '/');
  const fromDirParts = normalizeScenarioPath(fromFile).split('/').slice(0, -1);
  const targetParts = cleanTarget.replace(/^\/+/, '').split('/');
  const stack = cleanTarget.startsWith('/') ? [] : [...fromDirParts];

  for (const part of targetParts) {
    if (!part || part === '.') continue;
    if (part === '..') {
      stack.pop();
    } else {
      stack.push(part);
    }
  }
  return stack.join('/');
}

function extractInkIncludes(source: string): string[] {
  const includes: string[] = [];
  for (const line of source.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('//')) continue;
    const match = /^INCLUDE\s+(.+)$/i.exec(trimmed);
    if (match?.[1]) {
      const target = match[1].replace(/\s*\/\/.*$/, '').trim();
      if (target) includes.push(target);
    }
  }
  return includes;
}

async function fetchInkTree(
  scenarioId: string,
  entryFile: string
): Promise<{
  entryKey: string;
  entrySource: string;
  fileMap: Record<string, string>;
} | null> {
  const entryKey = normalizeScenarioPath(entryFile);
  const entryRes = await fetch(resolveScenarioAssetUrl(scenarioId, entryKey), {
    cache: 'no-store',
  });
  if (entryRes.status === 401) {
    throw new AuthRequiredError();
  }
  if (!entryRes.ok) {
    return null;
  }

  const fileMap: Record<string, string> = {};
  const visited = new Set<string>();

  async function visit(fileKey: string, initialText?: string): Promise<void> {
    if (visited.has(fileKey)) return;
    visited.add(fileKey);

    let source = initialText;
    if (source === undefined) {
      const res = await fetch(resolveScenarioAssetUrl(scenarioId, fileKey), {
        cache: 'no-store',
      });
      if (res.status === 401) {
        throw new AuthRequiredError();
      }
      if (!res.ok) {
        throw new Error(
          `Failed to load included Ink file "${fileKey}" (${res.status}) for scenario "${scenarioId}"`
        );
      }
      source = await res.text();
    }

    fileMap[fileKey] = source;

    for (const includeTarget of extractInkIncludes(source)) {
      const resolvedInclude = resolvePosixRelative(fileKey, includeTarget);
      if (resolvedInclude) {
        await visit(resolvedInclude);
      }
    }
  }

  const entrySource = await entryRes.text();
  await visit(entryKey, entrySource);

  return { entryKey, entrySource, fileMap };
}

function compileInkSourceInBrowser(
  source: string,
  filename: string,
  fileMap: Record<string, string>
): { story: Story; warnings: string[] } {
  const errors: string[] = [];
  const warnings: string[] = [];

  const options = new CompilerOptions(
    filename,
    [],
    false,
    (message, errorType) => {
      if (errorType === 2) {
        errors.push(message);
      } else {
        warnings.push(message);
      }
    },
    new JsonFileHandler(fileMap)
  );

  const compiler = new Compiler(source, options);
  let story: Story | null = null;
  let compileException: unknown = null;
  try {
    story = compiler.Compile();
  } catch (err) {
    compileException = err;
  }

  const allErrors = [...errors, ...(compiler.errors ?? [])];
  const allWarnings = [...warnings, ...(compiler.warnings ?? [])];

  if (!story || allErrors.length > 0) {
    const fallback =
      compileException instanceof Error
        ? compileException.message
        : `Failed to compile ${filename}`;
    throw new Error(allErrors.join('\n') || fallback);
  }

  return { story, warnings: allWarnings };
}

async function fetchStoryStrings(
  scenarioId: string,
  locale: ScenarioLocale,
  stringsRelPath: string
): Promise<StoryStringCatalog> {
  const url = resolveScenarioAssetUrl(scenarioId, stringsRelPath, {
    locale,
    assetScope: 'locale',
  });
  const res = await fetch(url, { cache: 'no-store' });
  if (res.status === 401) {
    throw new AuthRequiredError();
  }
  if (!res.ok) {
    return {};
  }
  const raw = (await res.json()) as unknown;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return {};
  }
  const catalog: StoryStringCatalog = {};
  for (const [key, val] of Object.entries(raw as Record<string, unknown>)) {
    if (typeof val === 'string') {
      catalog[key] = val;
    }
  }
  return catalog;
}

async function loadStoryAtPath(
  scenarioId: string,
  storyFileRel: string
): Promise<{
  story: Story;
  compiledFrom: 'ink' | 'json';
  compilerWarnings: string[];
} | null> {
  if (storyFileRel.toLowerCase().endsWith('.ink')) {
    const tree = await fetchInkTree(scenarioId, storyFileRel);
    if (tree) {
      const { story, warnings } = compileInkSourceInBrowser(
        tree.entrySource,
        tree.entryKey,
        tree.fileMap
      );
      return {
        story,
        compiledFrom: 'ink',
        compilerWarnings: warnings,
      };
    }
  }

  const jsonRelative = storyFileRel.replace(/\.ink$/i, '.json');
  const jsonUrl = resolveScenarioAssetUrl(scenarioId, jsonRelative);
  const jsonRes = await fetch(jsonUrl, { cache: 'no-store' });
  if (jsonRes.status === 401) {
    throw new AuthRequiredError();
  }
  if (!jsonRes.ok) {
    return null;
  }

  const jsonText = await jsonRes.text();
  const story = new Story(jsonText);
  return {
    story,
    compiledFrom: 'json',
    compilerWarnings: [],
  };
}

export async function loadScenarioBundle(
  scenarioId: string,
  requestedLocale?: ScenarioLocale
): Promise<LoadedScenarioBundle> {
  const scenariosBase = getScenariosBaseUrl();
  const manifestUrl = `${scenariosBase}/${encodeURIComponent(scenarioId)}/scenario.json`;
  const manifestRes = await fetch(manifestUrl, { cache: 'no-store' });
  if (manifestRes.status === 401) {
    throw new AuthRequiredError();
  }
  if (!manifestRes.ok) {
    throw new Error(`Scenario "${scenarioId}" manifest not found (${manifestRes.status})`);
  }

  const base = (await manifestRes.json()) as ScenarioManifest;
  const isMultilingual = Array.isArray(base.locales) && base.locales.length > 0;

  let manifest: ScenarioManifest;
  let strings: StoryStringCatalog = {};
  let loadedStory: {
    story: Story;
    compiledFrom: 'ink' | 'json';
    compilerWarnings: string[];
  } | null = null;

  if (isMultilingual) {
    const { defaultLocale, targetLocale } = resolveTargetLocaleFromManifest(
      base,
      requestedLocale
    );
    const overlayUrl = `${scenariosBase}/${encodeURIComponent(scenarioId)}/locales/${encodeURIComponent(targetLocale)}/scenario.json`;
    const overlayRes = await fetch(overlayUrl, { cache: 'no-store' });
    if (overlayRes.status === 401) {
      throw new AuthRequiredError();
    }
    if (!overlayRes.ok) {
      throw new Error(
        `Scenario "${scenarioId}" locale manifest "${targetLocale}" not found (${overlayRes.status})`
      );
    }
    const overlay = (await overlayRes.json()) as ScenarioLocaleOverlay;
    manifest = mergeScenarioManifest(base, overlay, targetLocale);

    const rootStoryRel = normalizeScenarioPath(manifest.storyFile || 'story.ink');
    const localeStoryRel = `locales/${targetLocale}/${rootStoryRel}`;

    if (manifest.storyScope === 'locale') {
      loadedStory = await loadStoryAtPath(scenarioId, localeStoryRel);
      if (!loadedStory) {
        throw new Error(
          `Neither ${localeStoryRel} nor ${localeStoryRel.replace(/\.ink$/i, '.json')} could be loaded for scenario "${scenarioId}"`
        );
      }
    } else {
      loadedStory = await loadStoryAtPath(scenarioId, rootStoryRel);
      if (!loadedStory) {
        loadedStory = await loadStoryAtPath(scenarioId, localeStoryRel);
        if (loadedStory) {
          manifest = { ...manifest, storyScope: 'locale' };
        }
      }
      if (!loadedStory) {
        throw new Error(
          `Neither ${rootStoryRel} nor ${localeStoryRel} could be loaded for scenario "${scenarioId}"`
        );
      }
    }

    if (typeof overlay.stringsFile === 'string' && overlay.stringsFile.trim()) {
      strings = await fetchStoryStrings(
        scenarioId,
        targetLocale,
        normalizeScenarioPath(overlay.stringsFile)
      );
    } else if (
      manifest.storyScope === 'root' &&
      targetLocale !== defaultLocale &&
      overlay.stringsFile !== false
    ) {
      strings = await fetchStoryStrings(scenarioId, targetLocale, 'strings.json');
    }
  } else {
    const singleLocale = normalizeScenarioLocale(base.locale);
    manifest = mergeScenarioManifest(base, null, singleLocale);
    const storyFile = normalizeScenarioPath(manifest.storyFile || 'story.ink');
    loadedStory = await loadStoryAtPath(scenarioId, storyFile);
    if (!loadedStory) {
      const jsonRelative = storyFile.replace(/\.ink$/i, '.json');
      throw new Error(
        `Neither ${storyFile} nor ${jsonRelative} could be loaded for scenario "${scenarioId}"`
      );
    }
  }

  return {
    manifest,
    story: loadedStory.story,
    compiledFrom: loadedStory.compiledFrom,
    compilerWarnings: loadedStory.compilerWarnings,
    strings,
  };
}
