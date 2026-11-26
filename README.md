# Fragrance DB

Search colognes and fragrances from inside Obsidian and save a note for each one. Search can run entirely from a JSON index in your vault. Full details (notes, seasons, purchase link) can come from the [Fragella API](https://api.fragella.com) when you add a key.

## Disclosures

- **Network.** With an API key, search and “check usage” call `https://api.fragella.com` only. The key is sent as the `x-api-key` header. Your search text is sent as the query. Local search does not use the network.
- **Images.** Result rows load bottle images from the `https` URLs included in the data. Those hosts see your IP address. Images are requested with `no-referrer`. `http` and other URL schemes are dropped.
- **Account.** A Fragella API key is optional. Fragella has its own free and paid quotas. This plugin does not bill you and does not add a fee.
- **Vault files.** The plugin reads the template and index you configure, and writes notes plus the index file under paths you choose. It does not read or write outside the vault.
- **Telemetry.** None. There are no analytics, ads, or third-party trackers in the plugin.
- **Source.** This repository is the complete source. Releases contain the built `main.js`, `manifest.json`, and `styles.css`.

The API key is stored in the plugin’s local `data.json` (`.obsidian/plugins/fragrance-db/data.json`). Do not commit that file, an index export, or any other personal data.

## Install

The plugin id is `fragrance-db`. The vault folder must use that id.

### From the community directory

After the plugin is accepted:

1. Settings → Community plugins → Browse.
2. Search for **Fragrance DB** and install it.
3. Enable it.

### From a GitHub release

1. Download `main.js`, `manifest.json`, and `styles.css` from the release whose tag matches `manifest.json` (for example `1.0.0`, with no `v` prefix).
2. Create `<vault>/.obsidian/plugins/fragrance-db/`.
3. Put those three files in that folder.
4. Reload Obsidian and enable Fragrance DB.

Community plugins load `main.js` from a release. It is not committed to this repository.

## Use

- Command palette: **Search fragrance**.
- Or the search ribbon icon.

| Search mode | What happens |
| --- | --- |
| Local, then API | Search hits the vault index. Creating a note from a lean row requests that fragrance from Fragella when a key is set. |
| Local only | Never calls the API. Notes contain whatever the index stored. |
| API only | Every search calls Fragella. |

An existing note is never overwritten. If the file name already exists, the plugin opens it.

### Local index

Command palette: **Build local search index**.

Paste a JSON array, or point at a `.json` file already in the vault. Recognized fields include Fragella (`Name`, `Brand`, `Notes`) and common dataset names (`perfume_name`, `brand_name`, `main_accords`). The index is capped at 20 MB and 100,000 rows.

Free starting points (you download these yourself; they are not bundled):

- [Kaggle Fragrantica](https://www.kaggle.com/datasets/olgagmiufana1/fragrantica-com-fragrance-dataset)
- [Kaggle Parfumo](https://www.kaggle.com/datasets/olgagmiufana1/parfumo-fragrance-dataset)

### Notes and templates

Without a template, the plugin writes YAML frontmatter and a review stub. A sample template lives at [`templates/Fragrance Template.md`](templates/Fragrance%20Template.md). Copy it into your vault and set **Template file** to that path.

Put tokens inside double quotes in frontmatter (`name: "{{name}}"`). Values are escaped for quotes and backslashes, and image / purchase URLs are kept only when they are `https`.

File names accept `{{brand}}`, `{{name}}`, and `{{year}}`. Characters that are illegal in file names are removed.

### API usage

**Check Fragella API usage** shows the plan, requests used, requests remaining, and the reset date. The same button is in settings. The key field is masked.

## Develop

Node.js 22 or newer.

```bash
npm install
npm run dev     # rebuild main.js on change
npm run check   # typecheck and format checks
npm run lint
npm run build   # production main.js
```

Copy `main.js`, `manifest.json`, and `styles.css` into a vault’s `.obsidian/plugins/fragrance-db/` folder while developing. Use a copy of your vault, not the only copy.

## Publish a release

Obsidian installs community plugins from a GitHub release, not from `main`.

1. Set `version` in `manifest.json`. If `minAppVersion` changed, add that pair to `versions.json`. `npm version patch` (or `minor` / `major`) updates `package.json`, `manifest.json`, and `versions.json`.
2. Commit and push.
3. Tag the commit with the exact version and no `v` prefix: `git tag 1.0.1 && git push origin 1.0.1`.
4. The Release workflow builds the plugin and attaches `main.js`, `manifest.json`, and `styles.css`.

Submit the repository at [community.obsidian.md](https://community.obsidian.md). The directory reads `manifest.json` on the default branch and the release with the same tag. The manifest `id` is `fragrance-db` and must not change after the first release.

## License

[MIT](LICENSE)
