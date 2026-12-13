# Fragrance DB

Search colognes and fragrances from inside Obsidian and save a note for each one. Search can run entirely from a JSON index in your vault. Full details (notes, seasons, purchase link) can come from the [Fragella API](https://api.fragella.com) when you add a key.

## Disclosures

- **Network.** With an API key, search and “check usage” call `https://api.fragella.com` only. The key is sent as the `x-api-key` header. Your search text is sent as the query. **Local only** mode does not use the network at all (including bottle images).
- **Images.** When **Load remote bottle images** is enabled (and search mode is not **Local only**), result rows load bottle images from public `https` URLs included in the data. Those hosts see your IP address. Images are requested with `no-referrer`. Non-`https`, credentialed, and private/localhost URLs are dropped.
- **Account.** A Fragella API key is optional. Fragella is an external third-party service ([fragella.com](https://fragella.com)) with its own free and paid quotas and terms. This plugin does not bill you and does not add a fee.
- **Credentials.** On Obsidian 1.11.4+, your Fragella API key is stored in Obsidian’s native Secret Storage (OS keychain/credential manager), not in `data.json`, and any legacy key saved in `data.json` is migrated automatically. On Obsidian 1.4.0–1.11.3, the key is stored locally in `<vault>/.obsidian/plugins/fragrance-db/data.json` (with the default config folder).
- **Vault files.** The plugin reads the template and index you configure, and writes notes plus the index file under paths you choose. It does not read or write outside the vault.
- **Telemetry.** None. There are no analytics, ads, or third-party trackers in the plugin.
- **Source.** This repository is the complete source. Releases contain the built `main.js`, `manifest.json`, and `styles.css`.

Never commit `data.json`, an index export, or any other personal data to version control.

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
| Local, then API | Search hits the vault index. If nothing matches, **Search Fragella** (or Enter) sends the query to Fragella. Creating a note from a row without full details (seasons, occasions, longevity or sillage) requests that fragrance from Fragella and fills in missing fields from the local row. |
| Local only | Never calls the API and never loads remote bottle thumbnails. Notes contain whatever the index stored. |
| API only | Every search calls Fragella. |

An existing note is never overwritten. If the file name already exists, the plugin opens it.

### Local index

Command palette: **Build local search index**.

Paste a JSON array (up to 8 MB), or point at a `.json` file already in the vault (up to 20 MB). Recognized fields include Fragella (`Name`, `Brand`, `Notes`), Kaggle Fragrantica (`Perfume`, `Brand`, `Top`/`Middle`/`Base`, `mainaccord1`–`5`, `Rating Value`), Kaggle Parfumo (`Name`, `Brand`, `Release Year`, `Concentration`, `Top Notes`/`Middle Notes`/`Base Notes`), and common snake_case dataset names (`perfume_name`, `brand_name`, `main_accords`). The index is saved compactly, capped at 100,000 rows, and loads after Obsidian finishes starting up.

Free starting points (downloaded as CSV—convert to a JSON array before importing; they are not bundled):

- [Kaggle Fragrantica](https://www.kaggle.com/datasets/olgagmiufana1/fragrantica-com-fragrance-dataset)
- [Kaggle Parfumo](https://www.kaggle.com/datasets/olgagmiufana1/parfumo-fragrance-dataset)

### Notes and templates

Without a template, the plugin writes YAML frontmatter, collection fields (`status`, `owned`, `tried`, `my_rating`), and a review stub. A sample template lives at [`templates/Fragrance Template.md`](templates/Fragrance%20Template.md). Copy it into your vault and set **Template file** to that path.

In frontmatter, put text tokens inside double quotes (`name: "{{name}}"`) and use list tokens without quotes (`accords: {{accords_list}}`). List tokens (`{{accords_list}}`, `{{top_notes_list}}`, `{{middle_notes_list}}`, `{{base_notes_list}}`, `{{all_notes_list}}`) produce real YAML lists, so you can filter your collection by accord or note in Bases or Dataview.

Frontmatter values are escaped for quotes and backslashes, and control/Unicode line-separator/bidi characters are stripped. Values in the note body are escaped so dataset text cannot create links, embeds, tags, or HTML. Image and purchase URLs are kept only when they are public `https` URLs (non-`https`, credentialed, and private/localhost addresses are dropped).

File names accept `{{brand}}`, `{{name}}`, and `{{year}}`. Characters that are illegal in file names are removed.

### API usage

**Check Fragella API usage** shows the plan, requests used, requests remaining, and the reset date. The same button is in settings. The key field is masked.

## Develop

Node.js 22 or newer.

```bash
npm ci          # install the locked dependencies
npm run dev     # rebuild main.js on change
npm run check   # typecheck and format checks
npm run lint    # eslint-plugin-obsidianmd recommended rules
npm run build   # production main.js
```

Copy `main.js`, `manifest.json`, and `styles.css` into your vault's `<config folder>/plugins/fragrance-db/` folder (the config folder is `.obsidian` by default) while developing. Use a copy of your vault, not the only copy.

## Publish a release

Obsidian installs community plugins from a GitHub release, not from `main`.

1. Set `version` in `manifest.json`. If `minAppVersion` changed, add that pair to `versions.json`. `npm version patch` (or `minor` / `major`) updates `package.json`, `manifest.json`, and `versions.json`.
2. Commit and push.
3. Tag the commit with the exact version and no `v` prefix: `git tag 1.0.1 && git push origin 1.0.1`.
4. The Release workflow builds the plugin and attaches `main.js`, `manifest.json`, and `styles.css`.

Submit the repository at [community.obsidian.md](https://community.obsidian.md). The directory reads `manifest.json` on the default branch and the release with the same tag. The manifest `id` is `fragrance-db` and must not change after the first release.

## License

[MIT](LICENSE)
