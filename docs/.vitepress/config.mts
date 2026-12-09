import { defineConfig } from 'vitepress';

export default defineConfig({
  base: '/dossier-os/',
  title: 'DossierOS',
  description:
    'A browser-based narrative simulation engine disguised as an everyday workplace desktop environment.',
  cleanUrls: true,
  ignoreDeadLinks: [/^\/demo(\/.*)?$/],
  head: [
    ['link', { rel: 'icon', type: 'image/svg+xml', href: '/dossier-os/favicon.svg' }],
  ],
  themeConfig: {
    logo: '/dossie-tan.png',
    siteTitle: 'DossierOS',
    search: {
      provider: 'local',
    },
    nav: [
      { text: 'Guide', link: '/guide/getting-started', activeMatch: '/guide/' },
      { text: 'Reference', link: '/reference/ink-tags', activeMatch: '/reference/' },
      {
        text: 'Live Demo',
        link: '/demo/',
        target: '_blank',
      },
    ],
    sidebar: {
      '/guide/': [
        {
          text: 'Guide',
          items: [
            { text: 'Getting Started', link: '/guide/getting-started' },
            { text: 'Authoring Scenarios', link: '/guide/authoring-scenarios' },
            { text: 'Voice Notes & Google AI Studio', link: '/guide/voice-notes' },
            { text: 'Multilingual Packs', link: '/guide/multilingual' },
            { text: 'Remote Director (LAN)', link: '/guide/remote-director' },
            { text: 'Deployment & Auth', link: '/guide/deployment' },
          ],
        },
        {
          text: 'Reference',
          items: [
            { text: 'Ink # TAG Bridge', link: '/reference/ink-tags' },
            { text: 'scenario.json Schema', link: '/reference/scenario-schema' },
            { text: 'CLI Reference', link: '/reference/cli' },
          ],
        },
      ],
      '/reference/': [
        {
          text: 'Reference',
          items: [
            { text: 'Ink # TAG Bridge', link: '/reference/ink-tags' },
            { text: 'scenario.json Schema', link: '/reference/scenario-schema' },
            { text: 'CLI Reference', link: '/reference/cli' },
          ],
        },
        {
          text: 'Guide',
          items: [
            { text: 'Getting Started', link: '/guide/getting-started' },
            { text: 'Authoring Scenarios', link: '/guide/authoring-scenarios' },
            { text: 'Voice Notes & Google AI Studio', link: '/guide/voice-notes' },
            { text: 'Multilingual Packs', link: '/guide/multilingual' },
            { text: 'Remote Director (LAN)', link: '/guide/remote-director' },
            { text: 'Deployment & Auth', link: '/guide/deployment' },
          ],
        },
      ],
    },
    socialLinks: [
      { icon: 'github', link: 'https://github.com/marijnio/dossier-os' },
    ],
    editLink: {
      pattern: 'https://github.com/marijnio/dossier-os/edit/main/docs/:path',
      text: 'Edit this page on GitHub',
    },
    footer: {
      message: 'Released under the MIT License.',
      copyright: 'DossierOS Narrative Simulation Engine',
    },
  },
});
