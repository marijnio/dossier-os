#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build, createServer, preview } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { compileAllScenarios } from '../scripts/compile-ink.mjs';
import { validateScenarios } from '../scripts/validate-scenarios.mjs';
import { dossierScenariosPlugin } from '../scripts/scenarios-plugin.mjs';
import { runVoiceCommand } from '../scripts/voice-tools.mjs';
import { runI18nCommand } from '../scripts/i18n-tools.mjs';
import { createAuthHandler } from '../server/auth.mjs';
import { createRemoteHandler } from '../server/remote.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ENGINE_ROOT = path.resolve(__dirname, '..');

function readEngineVersion() {
  try {
    const pkg = JSON.parse(
      fs.readFileSync(path.join(ENGINE_ROOT, 'package.json'), 'utf8')
    );
    return pkg.version || '0.1.0';
  } catch {
    return '0.1.0';
  }
}

function parseCliArgs(argv) {
  const flags = {};
  const positionals = [];

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') {
      flags.help = true;
    } else if (arg === '--version' || arg === '-v') {
      flags.version = true;
    } else if (arg.startsWith('--')) {
      const eqIdx = arg.indexOf('=');
      if (eqIdx !== -1) {
        flags[arg.slice(2, eqIdx)] = arg.slice(eqIdx + 1);
      } else {
        const key = arg.slice(2);
        const next = argv[i + 1];
        if (next && !next.startsWith('-')) {
          flags[key] = next;
          i += 1;
        } else {
          flags[key] = true;
        }
      }
    } else {
      positionals.push(arg);
    }
  }

  return { command: positionals[0], args: positionals.slice(1), flags };
}

function resolveConsumerScenariosDir(flagValue) {
  if (typeof flagValue === 'string' && flagValue.trim()) {
    return path.resolve(process.cwd(), flagValue);
  }
  if (process.env.DOSSIER_SCENARIOS_DIR) {
    return path.resolve(process.cwd(), process.env.DOSSIER_SCENARIOS_DIR);
  }
  return path.resolve(process.cwd(), 'scenarios');
}

function assertScenariosDirExists(scenariosDir) {
  if (!fs.existsSync(scenariosDir)) {
    console.error(`[dossier-os] Scenarios directory not found: ${scenariosDir}`);
    console.error(
      `[dossier-os] Run "dossier-os init" to scaffold a scenario repo or pass "--scenarios <path>".`
    );
    process.exit(1);
  }
}

function slugifyScenarioId(raw) {
  const cleaned = String(raw || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_]+/g, '_')
    .replace(/^_+|_+$/g, '');
  return cleaned || 'my_scenario';
}

function writeIfMissing(filePath, content, created, skipped) {
  if (fs.existsSync(filePath)) {
    skipped.push(filePath);
    return;
  }
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, content, 'utf8');
  created.push(filePath);
}

function writeTargetFile(filePath, content, { overwrite, created, updated, skipped }) {
  const existed = fs.existsSync(filePath);
  if (existed && !overwrite) {
    skipped.push(filePath);
    return;
  }
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, content, 'utf8');
  if (existed) {
    updated.push(filePath);
  } else {
    created.push(filePath);
  }
}

function buildScenarioConstraintsRule(engineVersion) {
  return `---
trigger: always_on
---

# DossierOS Scenario Repository Constraints (Engine v${engineVersion})

This repository contains **scenario content only** and runs on the external \`dossier-os\` engine (\`v${engineVersion}\`).

- **No UI or engine code here:** Never create React components, CSS, Vite config changes, or modify files inside \`node_modules/dossier-os/\`.
- **Author under \`scenarios/\` only:** Keep all narrative content inside \`scenarios/index.json\` and \`scenarios/<scenario_id>/\` (\`scenario.json\`, \`.ink\` scripts with optional \`INCLUDE\`, \`docs/*.md\`, \`media/*\`).
- **Follow the authoring skill:** Read \`.agent/skills/dossier-scenario-author/SKILL.md\` before authoring or editing scenarios, and use only the built-in desktop apps (\`Messages\`, \`Mail\`, \`File Explorer\`, \`Notes\`) and documented Ink \`# TAG\` directives.
- **Respect engine boundaries:** Never invent unsupported \`# TAG\` directives or fake unsupported UI mechanics. If a requested feature is not supported by DossierOS \`v${engineVersion}\`, clearly explain that it requires an engine update in the \`dossier-os\` repository first.
- **Always validate:** Run \`npm run validate\` after scenario edits to verify Ink compilation, \`scenario.json\` schemas, sender IDs, and asset paths.
`;
}

function syncAgentFiles(targetDir, { overwrite }) {
  const version = readEngineVersion();
  const created = [];
  const updated = [];
  const skipped = [];

  const skillSrc = path.join(
    ENGINE_ROOT,
    '.agent',
    'skills',
    'dossier-scenario-author',
    'SKILL.md'
  );
  if (fs.existsSync(skillSrc)) {
    writeTargetFile(
      path.join(targetDir, '.agent', 'skills', 'dossier-scenario-author', 'SKILL.md'),
      fs.readFileSync(skillSrc, 'utf8'),
      { overwrite, created, updated, skipped }
    );
  }

  writeTargetFile(
    path.join(targetDir, '.agent', 'rules', 'dossier-scenario-constraints.md'),
    buildScenarioConstraintsRule(version),
    { overwrite, created, updated, skipped }
  );

  return { version, created, updated, skipped };
}

function printHelp() {
  console.log(`dossier-os v${readEngineVersion()} — DossierOS Narrative Engine CLI

Usage:
  dossier-os <command> [options]

Commands:
  dev         Start local Vite dev server with live Ink compilation & hot reload
  build       Compile scenarios and build standalone static bundle
  preview     Preview the built static bundle locally
  compile     Compile .ink stories to .json in the scenarios directory
  validate    Validate index.json, scenario.json manifests, Ink scripts, and assets
  i18n        Extract, inspect, export, and import story.ink translations
  voice       Convert, import, script, and audit voice clips (import | script | check)
  init        Scaffold a new standalone scenario repository
  sync-skill  Refresh Antigravity authoring skill & constraints rule from installed engine

Options:
  --scenarios <dir>   Path to scenarios directory (default: ./scenarios or $DOSSIER_SCENARIOS_DIR)
  --out <dir>         Output directory for build/preview (default: ./dist)
  --port <number>     Server port (default: 5173 for dev, 4173 for preview)
  --host [addr]       Bind server host (pass --host for 0.0.0.0)
  --base <path>       Base public path for static build (default: /)

Init Options:
  dossier-os init [dir] [--id <scenario_id>] [--title "<Title>"] [--engine <pkg-ref>]
`);
}

async function runDev(flags) {
  const scenariosDir = resolveConsumerScenariosDir(flags.scenarios);
  assertScenariosDirExists(scenariosDir);

  const port = flags.port ? Number.parseInt(String(flags.port), 10) : 5173;
  const host = flags.host === true ? true : typeof flags.host === 'string' ? flags.host : undefined;

  const server = await createServer({
    configFile: false,
    root: ENGINE_ROOT,
    publicDir: false,
    cacheDir: path.resolve(process.cwd(), 'node_modules/.vite-dossier-os'),
    plugins: [
      react(),
      tailwindcss(),
      dossierScenariosPlugin({ scenariosDir, isExternal: true }),
    ],
    server: {
      port: Number.isNaN(port) ? 5173 : port,
      host,
      fs: {
        allow: [ENGINE_ROOT, scenariosDir, process.cwd()],
      },
    },
  });

  await server.listen();
  console.log(`[dossier-os] Serving external scenarios from: ${scenariosDir}`);
  server.printUrls();
}

async function runBuild(flags) {
  const scenariosDir = resolveConsumerScenariosDir(flags.scenarios);
  assertScenariosDirExists(scenariosDir);

  const outDir = path.resolve(
    process.cwd(),
    typeof flags.out === 'string' ? flags.out : 'dist'
  );
  const base = typeof flags.base === 'string' ? flags.base : '/';

  await build({
    configFile: false,
    root: ENGINE_ROOT,
    base,
    publicDir: false,
    cacheDir: path.resolve(process.cwd(), 'node_modules/.vite-dossier-os'),
    plugins: [
      react(),
      tailwindcss(),
      dossierScenariosPlugin({ scenariosDir, isExternal: true }),
    ],
    build: {
      target: 'es2022',
      outDir,
      emptyOutDir: true,
    },
  });

  console.log(`[dossier-os] Standalone bundle built at: ${outDir}`);
}

async function runPreview(flags) {
  const outDir = path.resolve(
    process.cwd(),
    typeof flags.out === 'string' ? flags.out : 'dist'
  );
  if (!fs.existsSync(outDir)) {
    console.error(`[dossier-os] Build directory not found: ${outDir}. Run "dossier-os build" first.`);
    process.exit(1);
  }

  const port = flags.port ? Number.parseInt(String(flags.port), 10) : 4173;
  const host = flags.host === true ? true : typeof flags.host === 'string' ? flags.host : undefined;

  const previewServer = await preview({
    configFile: false,
    root: ENGINE_ROOT,
    plugins: [
      {
        name: 'dossier-os-preview-middleware',
        configurePreviewServer(server) {
          const auth = createAuthHandler(process.env);
          const remote = createRemoteHandler(process.env, {
            isPlayerAuthenticated: auth.isAuthenticated,
          });
          server.middlewares.use((req, res, next) => {
            void auth.handleAuthMiddleware(req, res, next);
          });
          server.middlewares.use((req, res, next) => {
            void remote.handleRemoteMiddleware(req, res, next);
          });
        },
      },
    ],
    build: { outDir },
    preview: {
      port: Number.isNaN(port) ? 4173 : port,
      host,
    },
  });

  previewServer.printUrls();
}

function runCompile(flags) {
  const scenariosDir = resolveConsumerScenariosDir(flags.scenarios);
  assertScenariosDirExists(scenariosDir);

  const compiled = compileAllScenarios(scenariosDir);
  if (compiled.length === 0) {
    console.log(`[dossier-os] No .ink files found under ${scenariosDir}.`);
    return;
  }
  for (const item of compiled) {
    const relIn = path.relative(process.cwd(), item.inkPath);
    const relOut = path.relative(process.cwd(), item.outPath);
    console.log(`[dossier-os] compiled ${relIn} -> ${relOut}`);
    for (const warn of item.warnings) {
      console.warn(`[dossier-os] warning: ${warn}`);
    }
  }
}

function runValidate(flags) {
  const scenariosDir = resolveConsumerScenariosDir(flags.scenarios);
  const result = validateScenarios(scenariosDir);

  for (const warn of result.warnings) {
    console.warn(`[validate] warning: ${warn}`);
  }
  for (const err of result.errors) {
    console.error(`[validate] error: ${err}`);
  }

  console.log(
    `[validate] Checked ${result.scenariosChecked} scenario(s) in ${scenariosDir} — ${result.errors.length} error(s), ${result.warnings.length} warning(s).`
  );

  if (!result.ok) {
    process.exit(1);
  }
}

function runInit(args, flags) {
  const targetDir = path.resolve(process.cwd(), args[0] || '.');
  const defaultTitle =
    typeof flags.title === 'string' && flags.title.trim()
      ? flags.title.trim()
      : 'My Custom Scenario';
  const scenarioId = slugifyScenarioId(
    typeof flags.id === 'string' ? flags.id : 'my_scenario'
  );
  const engineRef =
    typeof flags.engine === 'string' && flags.engine.trim()
      ? flags.engine.trim()
      : 'github:marijnio/dossier-os#main';
  const projectName = slugifyScenarioId(path.basename(targetDir)).replace(/_/g, '-');

  const created = [];
  const skipped = [];

  writeIfMissing(
    path.join(targetDir, 'package.json'),
    `${JSON.stringify(
      {
        name: projectName || 'dossier-scenario-project',
        private: true,
        version: '0.1.0',
        type: 'module',
        scripts: {
          dev: 'dossier-os dev',
          validate: 'dossier-os validate',
          'compile:ink': 'dossier-os compile',
          i18n: 'dossier-os i18n',
          voice: 'dossier-os voice',
          build: 'dossier-os build',
          preview: 'dossier-os preview',
          'sync-skill': 'dossier-os sync-skill',
        },
        devDependencies: {
          'dossier-os': engineRef,
        },
      },
      null,
      2
    )}\n`,
    created,
    skipped
  );

  writeIfMissing(
    path.join(targetDir, 'docker-compose.yml'),
    `services:
  dossier-os:
    image: ghcr.io/marijnio/dossier-os:latest
    container_name: ${projectName || 'dossier-os-scenario'}
    ports:
      - "8080:80"
    # Optional: set DOSSIER_PASSWORD to require login before accessing scenarios
    # or DOSSIER_DIRECTOR_PIN to protect the /director LAN remote console
    # environment:
    #   - DOSSIER_PASSWORD=change-me
    #   - DOSSIER_DIRECTOR_PIN=1234
    #   - DOSSIER_SESSION_SECRET=replace-with-random-hex
    #   - DOSSIER_SESSION_TTL_HOURS=24
    volumes:
      - ./scenarios:/usr/share/nginx/html/scenarios:ro
    restart: unless-stopped
`,
    created,
    skipped
  );

  writeIfMissing(
    path.join(targetDir, '.gitignore'),
    `node_modules/
dist/
.DS_Store
*.log
scenarios/*/story.json
scenarios/*/locales/*/story.json
`,
    created,
    skipped
  );

  writeIfMissing(
    path.join(targetDir, 'scenarios', 'index.json'),
    `${JSON.stringify([{ id: scenarioId, title: defaultTitle }], null, 2)}\n`,
    created,
    skipped
  );

  writeIfMissing(
    path.join(targetDir, 'scenarios', scenarioId, 'scenario.json'),
    `${JSON.stringify(
      {
        id: scenarioId,
        title: defaultTitle,
        subtitle: 'Day 1 · Custom Shift',
        description: 'A custom narrative scenario powered by DossierOS.',
        startTime: '09:00',
        dayLabel: 'Monday · Day 1',
        storyFile: 'story.ink',
        theme: {
          osName: 'DossierOS',
          osVersion: 'v0.8',
          wallpaperColor: '#1b2d6b',
        },
        contacts: [
          {
            id: 'system_guide',
            name: 'System Guide',
            role: 'Workspace Assistant',
            email: 'guide@dossier-os.local',
            avatarColor: '#059669',
            avatarInitials: 'SG',
            pinned: true,
            status: 'online',
          },
        ],
        files: [
          {
            path: 'docs/welcome.md',
            name: 'Welcome.md',
            folder: 'Documents',
            kind: 'markdown',
            sizeLabel: '1.0 KB',
            unlockedByDefault: false,
          },
        ],
      },
      null,
      2
    )}\n`,
    created,
    skipped
  );

  writeIfMissing(
    path.join(targetDir, 'scenarios', scenarioId, 'story.ink'),
    `-> start

=== start ===
# CHANNEL: chat
# SENDER: system_guide
Welcome to ${defaultTitle}.
# ATTACHMENT: docs/welcome.md
I sent over a starter document — open Welcome.md to verify reactive file hooks work. # EVENT_HOOK: on_file_open:docs/welcome.md => after_welcome
-> DONE

=== after_welcome ===
# CHANNEL: chat
# SENDER: system_guide
# ADVANCE_TIME: 3
Nice — your external scenario repository is wired up and running cleanly.
+ [Continue exploring]
    -> outro

=== outro ===
# CHANNEL: chat
# SENDER: system_guide
Edit scenarios/${scenarioId}/story.ink to start building your story!
-> END
`,
    created,
    skipped
  );

  writeIfMissing(
    path.join(targetDir, 'scenarios', scenarioId, 'docs', 'welcome.md'),
    `# ${defaultTitle}

This scenario lives in its own repository and runs on the **DossierOS** engine.

- Edit \`scenarios/${scenarioId}/story.ink\` for dialogue and choices.
- Edit \`scenarios/${scenarioId}/scenario.json\` for contacts, files, clock, and optional \`theme\` overrides.
- Run \`npm run validate\` before deploying to verify Ink compilation and asset paths.
`,
    created,
    skipped
  );

  writeIfMissing(
    path.join(targetDir, 'README.md'),
    `# ${defaultTitle}

A standalone scenario repository powered by [DossierOS](https://github.com/marijnio/dossier-os).

## Local Authoring

\`\`\`bash
npm install
npm run dev
\`\`\`

- Edit scenarios under \`scenarios/${scenarioId}/\`.
- Validate manifests, Ink syntax, and asset paths:
  \`\`\`bash
  npm run validate
  \`\`\`
- Build a standalone static site (\`dist/\`) with only this repo's scenarios:
  \`\`\`bash
  npm run build
  \`\`\`

## Pinning the Engine Version

Update \`package.json\` and \`docker-compose.yml\` to pin a specific DossierOS release tag (e.g. \`v0.2.0\`):

- \`package.json\`: \`"dossier-os": "github:marijnio/dossier-os#v0.2.0"\`
- \`docker-compose.yml\`: \`image: ghcr.io/marijnio/dossier-os:0.2.0\`

After upgrading the \`dossier-os\` dependency, refresh Antigravity's authoring skill and workspace constraints rule:

\`\`\`bash
npm install
npm run sync-skill
\`\`\`

## Docker Deployment

1. Copy \`docker-compose.yml\` and \`scenarios/\` onto your Docker host (or deploy directly from this repository).
2. Start the container with \`docker compose up -d\`.
3. Open \`http://<host>:8080\`. Edits in \`scenarios/\` take effect on browser refresh.
`,
    created,
    skipped
  );

  const synced = syncAgentFiles(targetDir, { overwrite: false });
  created.push(...synced.created);
  skipped.push(...synced.skipped);

  console.log(`[dossier-os] Initialized scenario project in ${targetDir}`);
  console.log(`  Created ${created.length} file(s)${skipped.length ? `, skipped ${skipped.length} existing file(s)` : ''}.`);
  console.log('\nNext steps:');
  if (targetDir !== process.cwd()) {
    console.log(`  cd ${path.relative(process.cwd(), targetDir) || '.'}`);
  }
  console.log('  npm install');
  console.log('  npm run dev');
}

function runSyncSkill(args) {
  const targetDir = path.resolve(process.cwd(), args[0] || '.');
  const { version, created, updated } = syncAgentFiles(targetDir, {
    overwrite: true,
  });

  console.log(
    `[dossier-os] Synced Antigravity skill and constraints rule for engine v${version} in ${targetDir}:`
  );
  for (const file of [...created, ...updated]) {
    console.log(`  - ${path.relative(targetDir, file)}`);
  }
}

function resolveDefaultScenariosDir() {
  if (process.env.DOSSIER_SCENARIOS_DIR) {
    return path.resolve(process.cwd(), process.env.DOSSIER_SCENARIOS_DIR);
  }
  const consumerDir = path.resolve(process.cwd(), 'scenarios');
  if (fs.existsSync(consumerDir)) {
    return consumerDir;
  }
  const enginePublicDir = path.resolve(process.cwd(), 'public', 'scenarios');
  if (fs.existsSync(enginePublicDir)) {
    return enginePublicDir;
  }
  return consumerDir;
}

async function main() {
  const rawArgv = process.argv.slice(2);
  if (rawArgv[0] === 'voice') {
    runVoiceCommand(rawArgv.slice(1), {
      defaultScenariosDir: resolveDefaultScenariosDir(),
    });
    return;
  }
  if (rawArgv[0] === 'i18n') {
    runI18nCommand(rawArgv.slice(1), {
      defaultScenariosDir: resolveDefaultScenariosDir(),
    });
    return;
  }

  const { command, args, flags } = parseCliArgs(rawArgv);

  if (flags.version && !command) {
    console.log(`dossier-os v${readEngineVersion()}`);
    return;
  }

  if (!command || flags.help) {
    printHelp();
    return;
  }

  switch (command) {
    case 'dev':
      await runDev(flags);
      break;
    case 'build':
      await runBuild(flags);
      break;
    case 'preview':
      await runPreview(flags);
      break;
    case 'compile':
      runCompile(flags);
      break;
    case 'validate':
      runValidate(flags);
      break;
    case 'init':
      runInit(args, flags);
      break;
    case 'sync-skill':
      runSyncSkill(args);
      break;
    default:
      console.error(`[dossier-os] Unknown command: "${command}"`);
      printHelp();
      process.exit(1);
  }
}

main().catch((err) => {
  console.error('[dossier-os] Error:', err instanceof Error ? err.message : err);
  process.exit(1);
});
