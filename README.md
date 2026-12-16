# Crypto Server Data Manager

A modular, responsive infrastructure dashboard built with vanilla JavaScript modules and Vite. This is a front-end demo with simulated telemetry; it does not connect to or control real server infrastructure.

## Run locally

```bash
npm install
npm run dev
```

Vite prints the local development URL. Build a static production bundle with `npm run build` and preview it with `npm run preview`.

## Project structure

```text
.
├── index.html                 # App document and module entry point
├── package.json               # Scripts and Vite development dependency
└── src/
    ├── main.js                # App bootstrap, routes, global shortcuts
    ├── styles.css             # Shared theme, layout, and responsive styles
    ├── components/
    │   ├── chart.js           # Reusable SVG chart renderers
    │   └── toast.js           # Toast notifications
    ├── data/
    │   └── mockData.js        # Demo nodes, coins, clusters, and sync jobs
    ├── features/
    │   ├── navigation.js      # Shared shell and sidebar navigation
    │   ├── overview.js        # Dashboard overview
    │   ├── operations.js      # Node telemetry, sync, analytics, storage
    │   └── workspace.js       # Topology, runbooks, cost, backup, settings
    └── lib/
        ├── dom.js             # DOM and formatting helpers
        └── storage.js         # Safe localStorage persistence helpers
```

## Included areas

Overview, node telemetry, sync queues, analytics, storage clusters, network topology, runbooks, cost and budget, backup and disaster recovery, and server settings. Workspace preferences and selected demo data are stored in browser local storage. Keyboard shortcuts `1`–`9` switch between the primary sections.
