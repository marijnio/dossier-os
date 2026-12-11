import { useEffect, useState } from 'react';
import ReactMarkdown, { type Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { Loader2, AlertCircle } from 'lucide-react';
import { resolveManifestAssetUrl } from '../../engine/scenarioLoader';
import { selectTranslations } from '../../engine/i18n';
import { normalizeScenarioPath } from '../../engine/tagParser';
import { interpolateTemplate } from '../../engine/templateVars';
import { useOsStore } from '../../store/useOsStore';

const REMARK_PLUGINS = [remarkGfm];

const MARKDOWN_COMPONENTS: Components = {
  table: ({ node: _node, children, ...props }) => (
    <div className="dossier-markdown-table-wrap">
      <table {...props}>{children}</table>
    </div>
  ),
};

interface MarkdownViewerProps {
  path: string;
}

export function MarkdownViewer({ path }: MarkdownViewerProps) {
  const scenarioId = useOsStore((s) => s.scenarioId);
  const scenarioLocale = useOsStore((s) => s.scenarioLocale);
  const manifest = useOsStore((s) => s.manifest);
  const clockEpochMs = useOsStore((s) => s.clockEpochMs);
  const files = useOsStore((s) => s.files);
  const templateVars = useOsStore((s) => s.templateVars);
  const t = useOsStore(selectTranslations);
  const url = resolveManifestAssetUrl(scenarioId, path, manifest);
  const normalizedPath = normalizeScenarioPath(
    path.trim().startsWith('@shared/')
      ? path.trim().slice('@shared/'.length)
      : path
  );
  const matchedFile = files.find((f) => f.id === normalizedPath);

  const [content, setContent] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);

    fetch(url, { cache: 'no-store' })
      .then(async (res) => {
        if (!res.ok) {
          throw new Error(`Could not load ${path} (${res.status})`);
        }
        return res.text();
      })
      .then((text) => {
        if (!cancelled) {
          setContent(text);
          setLoading(false);
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : String(err));
          setLoading(false);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [url, path]);

  if (loading) {
    return (
      <div className="flex h-40 items-center justify-center gap-2 text-xs text-slate-500">
        <Loader2 className="h-4 w-4 animate-spin text-[#0067c0]" />
        {t.shared.loadingDocument}
      </div>
    );
  }

  if (error) {
    return (
      <div className="flex items-center gap-2 rounded border border-rose-300 bg-rose-50 p-3 text-xs text-rose-700">
        <AlertCircle className="h-4 w-4 shrink-0 text-rose-600" />
        {error}
      </div>
    );
  }

  return (
    <div className="dossier-markdown">
      <ReactMarkdown
        remarkPlugins={REMARK_PLUGINS}
        components={MARKDOWN_COMPONENTS}
      >
        {interpolateTemplate(content ?? '', templateVars, {
          now: matchedFile?.unlockedAtMs ?? clockEpochMs,
          locale: scenarioLocale,
          formats: manifest?.timeFormats,
        })}
      </ReactMarkdown>
    </div>
  );
}
