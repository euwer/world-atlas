# World Atlas · Runeterra

Explore a fan interpretation of Runeterra with 369 place entries, a regional guide and 3D views of Piltover, the Sun Gates and Zaun. The streets, scale and terrain are artistic interpretations of the setting.

## Deploy from GitHub

Connect `euwer/world-atlas` to **one** Cloudflare project. Use the repository root, the `main` branch and Node.js 24. The build uses the checked-in dependency lock and needs no API keys.

| Setting | Cloudflare Pages | Cloudflare Workers |
| --- | --- | --- |
| Framework preset | None | Static assets |
| Build command | `npm run build` | `npm run build` |
| Build output | `dist` | `dist`, configured in `wrangler.jsonc` |
| Deploy command | Managed by Pages | `npx wrangler deploy` |

For Workers, use the project name `world-atlas` to match Wrangler. If the build environment defaults to an older Node release, set `NODE_VERSION=24`. Build from the repository root and serve at the root of the hostname. No database or Worker bindings are required.

By default, the site asks search engines to skip indexing. This does **not** make a deployment private. For public indexing set `SITE_URL` to your full HTTPS origin, then rebuild to generate canonical links and a sitemap. Review content permissions before a public launch.

## Run locally

```sh
npm ci
npm test
npm run build
npm start
```

Open [the map](http://127.0.0.1:3000/), [The Lanes](http://127.0.0.1:3000/places/zaun/?visit=1&view=the-lanes) or [the channel lighthouse](http://127.0.0.1:3000/places/piltover/?visit=1&view=channel-lighthouse). For local Cloudflare emulation, use `npm run dev`.

## Getting around

Scroll to zoom towards the pointer. Drag to pan and right-drag to rotate. In and near Zaun, use **WASD** to move, **Shift** to move faster and **R / F** to change height. Turn or tilt with the arrow keys, or move the mouse while walking. Movement is constrained by the modeled street surfaces and camera corridors.

## Project files

- `atlas/places/` holds the entries and source links. `atlas/world.json` defines the map, cameras, traffic and credits.
- `atlas/assets/` contains the project's 3D meshes, terrain data, materials and supplementary illustrations. The build creates reduced skyline meshes for progressive loading.
- `atlas/assets/guide/guide.json` references the external illustrations and portraits by HTTPS URL. The browser requests them when needed. The repository and build output omit those image files. Third-party sites receive those requests and may remove or change their images.
- `src/` and `scripts/` contain the viewer and build code. `dist/` is generated locally and in Cloudflare.

## Credits and rights

World Atlas is an unofficial fan project. Riot Games does not endorse or sponsor it. The setting and associated names, characters and creative works belong to Riot Games and their respective owners. Linked artwork and portraits belong to Riot Games, Fortiche and the credited artists. See the in-app field guide for credits and the individual entries for their sources.

The software is based on [Sunlit Atlas](https://github.com/euwer/sunlit-atlas) under [AGPL-3.0-only](LICENSE). The software license does not grant rights to the underlying fictional setting or third-party artwork. Libraries and fonts retain their licenses, included in the built `credits.txt`.
