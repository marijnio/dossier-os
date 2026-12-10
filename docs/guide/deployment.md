# Deployment & Authentication

DossierOS supports both **Docker** (with optional server-side password protection and live-mounted scenarios) and **static hosting** (including subpath deployments such as GitHub Pages).

## Docker Deployment (Recommended for Playtesting & Teams)

Every push and `v*` tag to `dossier-os` publishes a multi-arch (`linux/amd64`, `linux/arm64`) image to `ghcr.io/marijnio/dossier-os`.

Your scenario pack mounts into the container as a read-only volume so edits to `story.ink`, `docs/*.md`, or `media/*` take effect immediately on browser refresh:

```yaml
services:
  dossier-os:
    image: ghcr.io/marijnio/dossier-os:0.9.1
    ports:
      - "8080:80"
    # Optional: require a password before accessing scenarios
    # or a PIN for the /director LAN remote console
    # environment:
    #   - DOSSIER_PASSWORD=change-me
    #   - DOSSIER_DIRECTOR_PIN=1234
    #   - DOSSIER_SESSION_SECRET=replace-with-random-hex
    #   - DOSSIER_SESSION_TTL_HOURS=24
    volumes:
      - ./scenarios:/usr/share/nginx/html/scenarios:ro
    restart: unless-stopped
```

Start the container:

```bash
docker compose up -d
```

## Environment Variables

| Variable | Default | Scope | Description |
| :--- | :--- | :--- | :--- |
| `DOSSIER_SCENARIOS_DIR` | `public/scenarios` | Vite Dev / CLI | External `scenarios/` directory to serve and validate. |
| `DOSSIER_PASSWORD` | *(unset)* | Dev / Server / Docker | Enables the DossierOS login screen and protects `/scenarios/*` with `401`. |
| `DOSSIER_DIRECTOR_PIN` | *(unset)* | Dev / Server / Docker | Protects the `/director` [LAN Remote Director](/guide/remote-director) console and its APIs with a PIN gate when set. |
| `DOSSIER_SESSION_SECRET` | *(random per boot)* | Server / Docker | HMAC secret for signing session cookies across restarts/replicas. |
| `DOSSIER_SESSION_TTL_HOURS` | `24` | Server / Docker | Session cookie lifetime in hours. |
| `DOSSIER_COOKIE_SECURE` | `auto` | Server / Docker | Sets the `Secure` cookie flag (`auto`, `true`, or `false`). |
| `PORT` | `8080` (`80` in Docker) | Server | HTTP listening port for the Node static + auth server. |

## Static Hosting & Subpath Builds

To export a self-contained static bundle (`dist/`) from a standalone scenario repository:

```bash
npm run build
# or with a custom URL base path (e.g. GitHub Pages):
npx dossier-os build --base /my-project/
```
