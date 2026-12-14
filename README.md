# Fragrance DB

Search colognes and fragrances from inside Obsidian and save a note for each one. Search can run entirely offline from a local index in your vault (JSON, JSONL, or CSV), or query optional online providers (**Fragella**, **Scento**, **RapidAPI FragranceFinder**, and **Open Beauty Facts** for barcode & allergen lookups).

## Disclosures

- **Network.** **Local only** mode does not use the network at all (including bottle images). In **API only** or **Local, then API** modes, network requests go only to the provider you select (or Open Beauty Facts when you run **Lookup fragrance by barcode**):
  - **Fragella** (`https://api.fragella.com`) — optional API key sent as `x-api-key`. Receives your search query or similarity query. ([fragella.com](https://fragella.com))
  - **Scento** (`https://www.scento.com/api/perfume/v1`) — free, no key or account required. Receives your search query or perfume slug. ([Scento Terms of Service §22](https://www.scento.com/terms-of-service#perfume-api))
  - **RapidAPI — FragranceFinder / Perfume Dupes API** (`https://fragrancefinder-api.p.rapidapi.com`) — optional RapidAPI key sent as `X-RapidAPI-Key`. Receives your search or dupe query. ([RapidAPI listing](https://rapidapi.com/remote-skills-remote-skills-default/api/fragrancefinder-api))
  - **Open Beauty Facts** (`https://world.openbeautyfacts.org`) — free, no key required. Receives your search query or EAN/UPC barcode and a plugin `User-Agent` header. ([world.openbeautyfacts.org](https://world.openbeautyfacts.org))
- **Images.** When **Load remote bottle images** is enabled (and search mode is not **Local only**), result rows load bottle images from public `https` URLs included in the data. Those hosts see your IP address. Images are requested with `no-referrer`. Non-`https`, credentialed, and private/localhost URLs are dropped.
- **Accounts & Quotas.** All online providers are optional. Scento and Open Beauty Facts require no account or key. Fragella and RapidAPI have their own free and paid quotas and terms; this plugin does not bill you and does not add a fee.
- **Credentials.** On Obsidian 1.11.4+, your Fragella and RapidAPI keys are stored separately in Obsidian’s native Secret Storage (OS keychain/credential manager), not in `data.json`, and any legacy keys saved in `data.json` are migrated automatically. On Obsidian 1.4.0–1.11.3, keys are stored locally in `<vault>/.obsidian/plugins/fragrance-db/data.json` (with the default config folder).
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

- Command palette: **Search fragrance** (or the search ribbon icon).
- Command palette: **Find similar fragrances** — finds similar scents and dupes via Fragella, RapidAPI FragranceFinder, or Scento (pre-fills from the active fragrance note’s frontmatter when open).
- Command palette: **Lookup fragrance by barcode** — queries Open Beauty Facts by 8–14 digit EAN/UPC barcode for bottle info and allergens, merging notes/accords from your local index when matched.

| Search mode | What happens |
| --- | --- |
| Local, then API | Search hits the vault index. If nothing matches, the online search button (or Enter) queries your selected provider. Creating a note from a row without full details fetches details from that provider and fills missing fields from local data. |
| Local only | Never calls any API and never loads remote bottle thumbnails. Notes contain whatever the index stored. |
| API only | Every search calls your selected online provider. |

| Provider | Key required | Catalog & strengths |
| --- | --- | --- |
| **Fragella** | Yes (free + paid tiers) | 100k+ catalog, full note pyramids, accord percentages, seasons, occasions, longevity/sillage, similar scents, usage check. |
| **Scento** | No (free) | ~1,600 verified designer & niche perfumes, note pyramids, families, similar perfumes (`/neighbours`). |
| **RapidAPI — FragranceFinder** | Yes (RapidAPI key) | 84k+ catalog, note pyramids, scored dupes & budget alternatives (`/v1/dupes`). |
| **Open Beauty Facts** | No (free, open data) | EAN/UPC barcode lookups, bottle photos, EU cosmetic allergen lists (no scent note pyramids). |

An existing note is never overwritten. If the file name already exists, the plugin opens it.

### Local index

Command palette: **Build local search index**.

Paste JSON, JSONL, or CSV/pipe-delimited text (up to 8 MB), or point at a `.json`, `.jsonl`, or `.csv` file already in your vault (up to 20 MB). Recognized formats include Fragella JSON, Kaggle Fragrantica (`fra_cleaned.csv` or JSON), Kaggle Parfumo (`parfumo_data.csv` or JSON), **FragDB** (`fragrances.csv` pipe-delimited or JSONL), and common snake_case schemas. The index is saved compactly as JSON, capped at 100,000 rows, and loads after Obsidian finishes starting up.

Free starting points (you download these yourself; they are not bundled):

- [Kaggle Fragrantica](https://www.kaggle.com/datasets/olgagmiufana1/fragrantica-com-fragrance-dataset)
- [Kaggle Parfumo](https://www.kaggle.com/datasets/olgagmiufana1/parfumo-fragrance-dataset)
- [FragDB](https://github.com/FragDB/fragrance-database) (sample & schema)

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
